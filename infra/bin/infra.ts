#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { StorageStack } from '../lib/storage-stack';
import { AuthStack } from '../lib/auth-stack';
import { IngestionStack } from '../lib/ingestion-stack';
import { ApiStack } from '../lib/api-stack';

const app = new cdk.App();

const rawEnv = String(app.node.tryGetContext('env') || process.env.AIRSAFE_ENV || 'dev').trim().toLowerCase();
const environmentName = rawEnv || 'dev';
const stackSuffix = environmentName.charAt(0).toUpperCase() + environmentName.slice(1);

// Bind explicitly from context/env for fresh-environment portability, defaulting to Project Account & Sydney Region
const env: cdk.Environment = {
  account: String(app.node.tryGetContext('account') || process.env.CDK_DEFAULT_ACCOUNT || '570088430516'),
  region: String(app.node.tryGetContext('region') || process.env.CDK_DEFAULT_REGION || 'ap-southeast-2'),
};

const rawChatConcurrency = app.node.tryGetContext('chatStreamReservedConcurrency');
const parsedChatConcurrency =
  rawChatConcurrency !== undefined && rawChatConcurrency !== '' ? Number(rawChatConcurrency) : undefined;
const chatStreamReservedConcurrency =
  typeof parsedChatConcurrency === 'number' && Number.isInteger(parsedChatConcurrency) && parsedChatConcurrency > 0
    ? parsedChatConcurrency
    : undefined;

// 1. Storage Stack (DynamoDB On-Demand)
const storageStack = new StorageStack(app, `AirSafe-Storage-${stackSuffix}`, {
  env,
  environmentName,
  description: 'AirSafe Schools DynamoDB Tables (On-Demand / Free-tier)',
});

// 2. Auth Stack (Cognito User Pool, Groups)
const authStack = new AuthStack(app, `AirSafe-Auth-${stackSuffix}`, {
  env,
  environmentName,
  description: 'AirSafe Schools Cognito Auth (Invite-only)',
});

// 3. Ingestion Stack (Poller Lambda + Scheduler)
const ingestionStack = new IngestionStack(app, `AirSafe-Ingestion-${stackSuffix}`, {
  env,
  environmentName,
  readingsTable: storageStack.readingsTable,
  description: 'AirSafe Schools Sensor Poller & Scheduler',
});

// 4. API Stack (REST API Gateway + Streaming Chat Lambda URL + Cognito Authorizer)
const apiStack = new ApiStack(app, `AirSafe-Api-${stackSuffix}`, {
  env,
  environmentName,
  readingsTable: storageStack.readingsTable,
  decisionsTable: storageStack.decisionsTable,
  vectorsBucket: storageStack.vectorsBucket,
  userPool: authStack.userPool,
  userPoolClient: authStack.userPoolClient,
  chatStreamReservedConcurrency,
  description: 'AirSafe Schools REST API Gateway & Handlers',
});

// Dependencies
ingestionStack.addDependency(storageStack);
apiStack.addDependency(storageStack);
apiStack.addDependency(authStack);

app.synth();
