import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as kms from 'aws-cdk-lib/aws-kms';
import { Construct } from 'constructs';

export interface LedgerConstructProps {
  kmsKey: kms.IKey;
  /**
   * Production default (true): tables are RETAINed with DeletionProtection so `cdk destroy` can never erase
   * the audit trail. Hackathon/demo deploys pass `-c retainData=false` so teardown is a single `cdk destroy`.
   */
  retainData?: boolean;
}

export class FrostlockLedgerConstruct extends Construct {
  readonly leasesTable: dynamodb.Table;
  readonly auditLedgerTable: dynamodb.Table;
  readonly topologyTable: dynamodb.Table;
  readonly handoffsTable: dynamodb.Table;

  constructor(scope: Construct, id: string, props: LedgerConstructProps) {
    super(scope, id);
    const retain = props.retainData !== false;
    const removalPolicy = retain ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY;

    // Ephemeral Break-Glass Lease Registry (conditional atomic transitions + archive TTL)
    this.leasesTable = new dynamodb.Table(this, 'LeasesTable', {
      partitionKey: { name: 'leaseId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: props.kmsKey,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      timeToLiveAttribute: 'archiveTtl',
      deletionProtection: retain,
      removalPolicy,
    });
    this.leasesTable.addGlobalSecondaryIndex({
      indexName: 'by-service-status',
      partitionKey: { name: 'targetServiceId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'statusExpiresAt', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // Append-Only SHA-256 Hash-Chained Audit Ledger (never overwritten, PITR + KMS + Retain)
    this.auditLedgerTable = new dynamodb.Table(this, 'AuditLedgerTable', {
      partitionKey: { name: 'ledgerPartition', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'seq', type: dynamodb.AttributeType.NUMBER },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: props.kmsKey,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: retain,
      removalPolicy,
    });

    // Live Service Dependency & Freeze-Window Twin Graph
    this.topologyTable = new dynamodb.Table(this, 'TopologyTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: props.kmsKey,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy,
    });

    // Owner Vacation Handoffs & Holiday DND Preferences
    this.handoffsTable = new dynamodb.Table(this, 'HandoffsTable', {
      partitionKey: { name: 'ownerId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'windowId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: props.kmsKey,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy,
    });
  }
}
