import * as cdk from 'aws-cdk-lib';
import { FrostlockStack } from '../lib/frostlock-stack';

const app = new cdk.App();

const ctx = (key: string): string | undefined => {
  const v = app.node.tryGetContext(key);
  return v === undefined || v === null ? undefined : String(v);
};
const bool = (key: string, dflt: boolean): boolean => {
  const v = ctx(key);
  return v === undefined ? dflt : !['false', '0', 'no', 'off'].includes(v.toLowerCase());
};
const arch = ctx('cpuArchitecture');

new FrostlockStack(app, ctx('stackName') ?? 'FrostlockProdStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    // Amazon Nova on Bedrock is most widely available in us-east-1; override with AWS_REGION / CDK_DEFAULT_REGION.
    region: process.env.CDK_DEFAULT_REGION ?? process.env.AWS_REGION ?? 'us-east-1',
  },
  description: 'FROSTLOCK Cryptographic Holiday Code-Freeze & Ephemeral Break-Glass Plane',
  retainData: bool('retainData', true),
  hosting: bool('hosting', true),
  cloudFront: bool('cloudFront', true),
  cpuArchitecture: arch === 'x86_64' || arch === 'amd64' ? 'x86_64' : 'arm64',
  bedrockModelId: ctx('bedrockModelId'),
});
