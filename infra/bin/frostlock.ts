import * as cdk from 'aws-cdk-lib';
import { FrostlockStack } from '../lib/frostlock-stack';

const app = new cdk.App();

new FrostlockStack(app, 'FrostlockProdStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'us-west-2',
  },
  description: 'FROSTLOCK Cryptographic Holiday Code-Freeze & Ephemeral Break-Glass Plane',
});
