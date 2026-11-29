import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { StorageStack } from '../lib/storage-stack';
import { AuthStack } from '../lib/auth-stack';
import { IngestionStack } from '../lib/ingestion-stack';
import { ApiStack } from '../lib/api-stack';

function synthAllStacks(options: {
  environmentName: string;
  account: string;
  region: string;
  chatStreamReservedConcurrency?: number;
}) {
  const app = new cdk.App();
  const env: cdk.Environment = { account: options.account, region: options.region };
  const suffix = options.environmentName.charAt(0).toUpperCase() + options.environmentName.slice(1);

  const storageStack = new StorageStack(app, `AirSafe-Storage-${suffix}`, {
    env,
    environmentName: options.environmentName,
  });

  const authStack = new AuthStack(app, `AirSafe-Auth-${suffix}`, {
    env,
    environmentName: options.environmentName,
  });

  const ingestionStack = new IngestionStack(app, `AirSafe-Ingestion-${suffix}`, {
    env,
    environmentName: options.environmentName,
    readingsTable: storageStack.readingsTable,
  });

  const apiStack = new ApiStack(app, `AirSafe-Api-${suffix}`, {
    env,
    environmentName: options.environmentName,
    readingsTable: storageStack.readingsTable,
    decisionsTable: storageStack.decisionsTable,
    vectorsBucket: storageStack.vectorsBucket,
    userPool: authStack.userPool,
    userPoolClient: authStack.userPoolClient,
    chatStreamReservedConcurrency: options.chatStreamReservedConcurrency,
  });

  return { storageStack, authStack, ingestionStack, apiStack };
}

describe('P3-04 — Chat Lambda Infrastructure as Code & Fresh Environment Synth', () => {
  test('ApiStack defines ChatStreamFunction, RESPONSE_STREAM Function URL, dual invoke permissions, IAM grants & ChatStreamUrlOutput', () => {
    const { apiStack } = synthAllStacks({
      environmentName: 'dev',
      account: '570088430516',
      region: 'ap-southeast-2',
    });
    const template = Template.fromStack(apiStack);

    // 1. Chat Stream Lambda configuration matching live function
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'airsafe-chat-stream-dev',
      Handler: 'chatStreamHandler.handler',
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 256,
      Timeout: 20,
      Environment: {
        Variables: Match.objectLike({
          JWT_SECRET_PARAM_NAME: '/airsafe/dev/jwt-secret',
          MCP_JWT_SECRET_PARAM_NAME: '/airsafe/dev/mcp-jwt-secret',
          DEMO_CREDENTIALS_SECRET_NAME: 'airsafe/demo-credentials',
          BEDROCK_ENABLED: 'false',
          USE_TITAN_EMBEDDINGS: 'false',
          LLM_PROVIDER: 'openai',
        }),
      },
    });

    // 2. Log Group for Chat Stream Lambda
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/aws/lambda/airsafe-chat-stream-dev',
      RetentionInDays: 14,
    });

    // 3. Function URL with AuthType NONE + RESPONSE_STREAM
    template.hasResourceProperties('AWS::Lambda::Url', {
      AuthType: 'NONE',
      InvokeMode: 'RESPONSE_STREAM',
    });

    // 4. Both public Function URL permissions (InvokeFunctionUrl + InvokedViaFunctionUrl InvokeFunction)
    template.hasResourceProperties('AWS::Lambda::Permission', {
      Action: 'lambda:InvokeFunctionUrl',
      FunctionUrlAuthType: 'NONE',
      Principal: '*',
    });
    template.hasResourceProperties('AWS::Lambda::Permission', {
      Action: 'lambda:InvokeFunction',
      InvokedViaFunctionUrl: true,
      Principal: '*',
    });

    // 5. Rate Limit & Quota Configuration preserved on API Gateway Stage + Decisions LeadingKeys IAM
    template.hasResourceProperties('AWS::ApiGateway::Stage', {
      StageName: 'dev',
      MethodSettings: Match.arrayWith([
        Match.objectLike({
          ThrottlingRateLimit: 100,
          ThrottlingBurstLimit: 200,
        }),
      ]),
    });

    const policies = template.findResources('AWS::IAM::Policy');
    const chatPolicyEntry = Object.entries(policies).find(([logicalId]) =>
      logicalId.startsWith('ChatStreamFunctionServiceRoleDefaultPolicy')
    );
    expect(chatPolicyEntry).toBeDefined();
    const statements: any[] = chatPolicyEntry![1].Properties.PolicyDocument.Statement;
    const serialized = JSON.stringify(statements);
    expect(serialized).toContain('ScopedDecisionsTableAccessWithLeadingKeys');
    expect(serialized).toContain('RATELIMIT#*');
    expect(serialized).toContain('LLM_BUDGET');
    expect(serialized).toContain('secretsmanager:GetSecretValue');
    expect(serialized).toContain('ssm:GetParameter');
    expect(serialized).toContain('bedrock:InvokeModelWithResponseStream');
    expect(serialized).toContain('s3:GetObject');
    // Least privilege: chat stream verifies Cognito JWT via JWKS and must not hold Cognito Admin mutations
    expect(serialized).not.toContain('cognito-idp:AdminCreateUser');

    // 6. Exported ChatStreamUrlOutput
    template.hasOutput('ChatStreamUrlOutput', {
      Export: { Name: 'AirSafe-ChatStreamUrl-dev' },
    });

    // 7. P3-07: Least-privilege GSI query permission for activity-id-index
    expect(serialized).toContain('ScopedDecisionsActivityIndexQuery');
    expect(serialized).toContain('activity-id-index');
    expect(serialized).toContain('STAFF#*');
  });

  test('P3-07: StorageStack defines district-feed-index on Readings and activity-id-index on Decisions', () => {
    const { storageStack } = synthAllStacks({
      environmentName: 'dev',
      account: '570088430516',
      region: 'ap-southeast-2',
    });
    const storageTpl = Template.fromStack(storageStack);

    storageTpl.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'AirSafe-Readings-dev',
      GlobalSecondaryIndexes: Match.arrayWith([
        Match.objectLike({
          IndexName: 'district-feed-index',
          KeySchema: [
            { AttributeName: 'district_feed_pk', KeyType: 'HASH' },
            { AttributeName: 'timestamp', KeyType: 'RANGE' },
          ],
        }),
      ]),
    });

    storageTpl.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'AirSafe-Decisions-dev',
      GlobalSecondaryIndexes: Match.arrayWith([
        Match.objectLike({
          IndexName: 'activity-id-index',
          KeySchema: [
            { AttributeName: 'activity_id', KeyType: 'HASH' },
            { AttributeName: 'school_id', KeyType: 'RANGE' },
          ],
        }),
      ]),
    });
  });

  test('Fresh Environment deploys all 4 stacks cleanly with zero hardcoded dev/account/region leakage and honors optional reserved concurrency', () => {
    const stacks = synthAllStacks({
      environmentName: 'staging',
      account: '123456789012',
      region: 'us-east-1',
      chatStreamReservedConcurrency: 5,
    });

    const storageTpl = Template.fromStack(stacks.storageStack);
    const authTpl = Template.fromStack(stacks.authStack);
    const ingestionTpl = Template.fromStack(stacks.ingestionStack);
    const apiTpl = Template.fromStack(stacks.apiStack);

    for (const [name, tpl] of [
      ['Storage', storageTpl],
      ['Auth', authTpl],
      ['Ingestion', ingestionTpl],
      ['Api', apiTpl],
    ] as const) {
      const json = JSON.stringify(tpl.toJSON());
      expect({ name, hasOldAccount: json.includes('570088430516') }).toEqual({ name, hasOldAccount: false });
      expect({ name, hasOldRegion: json.includes('ap-southeast-2') }).toEqual({ name, hasOldRegion: false });
      expect({ name, hasDevSuffix: json.includes('-dev') }).toEqual({ name, hasDevSuffix: false });
    }

    storageTpl.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: 'airsafe-policy-vectors-staging-123456789012',
    });
    apiTpl.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'airsafe-chat-stream-staging',
      ReservedConcurrentExecutions: 5,
    });
    apiTpl.hasOutput('ChatStreamUrlOutput', {
      Export: { Name: 'AirSafe-ChatStreamUrl-staging' },
    });
  });

  test('P3-08 — Both API and Chat Stream Lambdas configure MCP_LAMBDA_FUNCTION_NAME and invoke permissions on McpHandlerFunction', () => {
    const { apiStack } = synthAllStacks({
      environmentName: 'dev',
      account: '570088430516',
      region: 'ap-southeast-2',
    });
    const template = Template.fromStack(apiStack);

    for (const fnName of ['airsafe-api-dev', 'airsafe-chat-stream-dev']) {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: fnName,
        Environment: {
          Variables: Match.objectLike({
            MCP_LAMBDA_FUNCTION_NAME: Match.anyValue(),
          }),
        },
      });
    }

    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'airsafe-mcp-dev',
      Environment: {
        Variables: Match.objectLike({
          DECISIONS_TABLE_NAME: Match.anyValue(),
          MCP_JWT_SECRET_PARAM_NAME: '/airsafe/dev/mcp-jwt-secret',
        }),
      },
    });
  });

  test('P3-09 — IngestionStack schedules HourlyPollerRule at rate(1 hour) with 90-minute freshness alarm', () => {
    const { ingestionStack } = synthAllStacks({
      environmentName: 'dev',
      account: '570088430516',
      region: 'ap-southeast-2',
    });
    const template = Template.fromStack(ingestionStack);

    template.hasResourceProperties('AWS::Events::Rule', {
      Name: 'airsafe-hourly-poller-dev',
      ScheduleExpression: 'rate(1 hour)',
      State: 'ENABLED',
    });

    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'airsafe-sensor-freshness-alarm-dev',
      Period: 5400,
      Threshold: 1,
    });
  });
});
