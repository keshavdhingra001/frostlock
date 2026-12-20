import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecrAssets from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecsPatterns from 'aws-cdk-lib/aws-ecs-patterns';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';

export interface HostingConstructProps {
  /** Repo root containing the Dockerfile (control plane + built React UI). */
  repoRoot?: string;
  /** 'arm64' (Graviton, cheapest) or 'x86_64'. Pick the arch of the machine running `cdk deploy` to avoid emulated builds. */
  cpuArchitecture?: 'arm64' | 'x86_64';
  /** Put CloudFront (HTTPS + WSS) in front of the ALB. Needed for browser mic (Transcribe) which requires a secure origin. */
  cloudFront?: boolean;
  /** Extra environment variables for the container. */
  environment: Record<string, string>;
  retainData?: boolean;
}

export function resolveRepoRoot(): string {
  const candidates = [
    path.resolve(__dirname, '..', '..', '..'), // infra/lib/constructs
    path.resolve(__dirname, '..', '..', '..', '..'), // infra/dist/lib/constructs
    path.resolve(process.cwd(), '..'),
    process.cwd(),
  ];
  const found = candidates.find(
    (p) => fs.existsSync(path.join(p, 'Dockerfile')) && fs.existsSync(path.join(p, 'control-plane', 'package.json')),
  );
  if (!found) throw new Error(`Unable to locate repo root Dockerfile from ${__dirname}`);
  return found;
}

/**
 * Hosts the FROSTLOCK control plane (Node HTTP + WebSocket server + React UI) on
 * Amazon ECS Fargate behind an Application Load Balancer, optionally fronted by CloudFront for HTTPS/WSS.
 * Cost-tuned for a hackathon: 1 task, 0.5 vCPU / 1 GiB, public subnets, no NAT gateway.
 */
export class FrostlockHostingConstruct extends Construct {
  readonly service: ecsPatterns.ApplicationLoadBalancedFargateService;
  readonly taskRole: iam.Role;
  readonly distribution?: cloudfront.Distribution;
  readonly url: string;

  constructor(scope: Construct, id: string, props: HostingConstructProps) {
    super(scope, id);
    const repoRoot = props.repoRoot ?? resolveRepoRoot();
    const arm = (props.cpuArchitecture ?? 'arm64') === 'arm64';

    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [{ name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 }],
    });

    const cluster = new ecs.Cluster(this, 'Cluster', { vpc, containerInsightsV2: ecs.ContainerInsights.DISABLED });

    this.taskRole = new iam.Role(this, 'TaskRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      description: 'FROSTLOCK control plane task role: Bedrock Nova, Polly, Transcribe, Verified Permissions, ledger tables',
    });

    const logGroup = new logs.LogGroup(this, 'ControlPlaneLogs', {
      logGroupName: '/frostlock/control-plane',
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: props.retainData === false ? cdk.RemovalPolicy.DESTROY : cdk.RemovalPolicy.RETAIN,
    });

    const image = ecs.ContainerImage.fromAsset(repoRoot, {
      file: 'Dockerfile',
      platform: arm ? ecrAssets.Platform.LINUX_ARM64 : ecrAssets.Platform.LINUX_AMD64,
      ignoreMode: cdk.IgnoreMode.DOCKER,
      exclude: ['.git', '**/node_modules', '**/dist', 'infra', 'proxy', '.frostlock-data', '**/cdk.out', '**/.venv'],
    });

    this.service = new ecsPatterns.ApplicationLoadBalancedFargateService(this, 'ControlPlane', {
      cluster,
      serviceName: 'frostlock-control-plane',
      desiredCount: 1,
      cpu: 512,
      memoryLimitMiB: 1024,
      publicLoadBalancer: true,
      assignPublicIp: true, // public subnets + no NAT gateway = cheapest egress to Bedrock/Polly/AVP
      taskSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      runtimePlatform: {
        cpuArchitecture: arm ? ecs.CpuArchitecture.ARM64 : ecs.CpuArchitecture.X86_64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
      circuitBreaker: { rollback: true },
      minHealthyPercent: 0,
      maxHealthyPercent: 200,
      healthCheckGracePeriod: cdk.Duration.seconds(60),
      idleTimeout: cdk.Duration.seconds(900), // long-lived WebSocket telemetry streams
      taskImageOptions: {
        image,
        containerName: 'frostlock',
        containerPort: 4310,
        taskRole: this.taskRole,
        logDriver: ecs.LogDrivers.awsLogs({ streamPrefix: 'frostlock', logGroup }),
        environment: {
          NODE_ENV: 'production',
          HOST: '0.0.0.0',
          PORT: '4310',
          PROXY_PORT: '4311',
          ...props.environment,
        },
      },
    });

    this.service.targetGroup.configureHealthCheck({
      path: '/api/health',
      healthyHttpCodes: '200',
      interval: cdk.Duration.seconds(15),
      healthyThresholdCount: 2,
      unhealthyThresholdCount: 3,
    });
    this.service.targetGroup.setAttribute('deregistration_delay.timeout_seconds', '10');
    // Single task: stickiness is harmless and keeps any future 2nd task's WebSockets pinned.
    this.service.targetGroup.enableCookieStickiness(cdk.Duration.hours(1));

    if (props.cloudFront !== false) {
      this.distribution = new cloudfront.Distribution(this, 'Cdn', {
        comment: 'FROSTLOCK control plane (HTTPS + WSS in front of the ALB)',
        priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
        defaultBehavior: {
          origin: new origins.LoadBalancerV2Origin(this.service.loadBalancer, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
            readTimeout: cdk.Duration.seconds(60),
            keepaliveTimeout: cdk.Duration.seconds(60),
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
        },
      });
      this.url = `https://${this.distribution.distributionDomainName}`;
    } else {
      this.url = `http://${this.service.loadBalancer.loadBalancerDnsName}`;
    }

    // ALB only needs HTTP:80 from the internet (or from CloudFront).
    this.service.loadBalancer.connections.allowFromAnyIpv4(ec2.Port.tcp(80), 'HTTP from internet / CloudFront');
  }
}
