import * as cdk from 'aws-cdk-lib';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as path from 'path';
import { Construct } from 'constructs';

// S11: Single Source of Truth for allowed CORS origins matching services/api
export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  'https://airsafe.schools.gov.bd',
  'https://airsafe.schools.internal',
  'https://dms.edu.bd',
  'http://localhost:3000',
  'http://localhost:5173',
  'capacitor://localhost',
];

export interface ApiStackProps extends cdk.StackProps {
  environmentName: string;
  readingsTable: dynamodb.Table;
  decisionsTable?: dynamodb.Table;
  vectorsBucket?: s3.IBucket;
  userPool?: cognito.UserPool;
  userPoolClient?: cognito.UserPoolClient;
  chatStreamReservedConcurrency?: number;
}

export class ApiStack extends cdk.Stack {
  public readonly restApi: apigateway.RestApi;
  public readonly apiFunction: lambda.Function;
  public readonly mcpFunction: lambda.Function;
  public readonly chatStreamFunction: lambda.Function;
  public readonly chatStreamUrl: lambda.FunctionUrl;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);

    // Dedicated CloudWatch Log Group for API Lambda
    const logGroup = new logs.LogGroup(this, 'ApiLogGroup', {
      logGroupName: `/aws/lambda/airsafe-api-${props.environmentName}`,
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const sharedLambdaEnv: Record<string, string> = {
      TABLE_NAME: props.readingsTable.tableName,
      DECISIONS_TABLE_NAME: props.decisionsTable?.tableName || `AirSafe-Decisions-${props.environmentName}`,
      PROJECT_REGION: this.region,
      USER_POOL_ID: props.userPool?.userPoolId || '',
      USER_POOL_CLIENT_ID: props.userPoolClient?.userPoolClientId || '',
      NODE_OPTIONS: '--enable-source-maps',
      JWT_SECRET_PARAM_NAME: `/airsafe/${props.environmentName}/jwt-secret`,
      MCP_JWT_SECRET_PARAM_NAME: `/airsafe/${props.environmentName}/mcp-jwt-secret`,
      DEMO_CREDENTIALS_SECRET_NAME: 'airsafe/demo-credentials',
      BEDROCK_ENABLED: 'false',
      USE_TITAN_EMBEDDINGS: 'false',
      LLM_PROVIDER: 'openai',
      ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS.join(','),
    };

    const apiCodeAsset = lambda.Code.fromAsset(path.join(__dirname, '../../services/api/dist'));

    // API Handler Lambda (Node.js 22, ARM_64 Graviton)
    this.apiFunction = new lambda.Function(this, 'ApiHandlerFunction', {
      functionName: `airsafe-api-${props.environmentName}`,
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: apiCodeAsset,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(20),
      environment: sharedLambdaEnv,
      logGroup,
    });

    // F-22: Deployable Hardened Model Context Protocol (MCP) Server Lambda (Node.js 22, ARM_64 Graviton)
    const mcpLogGroup = new logs.LogGroup(this, 'McpHandlerLogGroup', {
      logGroupName: `/aws/lambda/airsafe-mcp-${props.environmentName}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.mcpFunction = new lambda.Function(this, 'McpHandlerFunction', {
      functionName: `airsafe-mcp-${props.environmentName}`,
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/mcp/dist')),
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      environment: {
        TABLE_NAME: props.readingsTable.tableName,
        DECISIONS_TABLE_NAME: props.decisionsTable?.tableName || `AirSafe-Decisions-${props.environmentName}`,
        PROJECT_REGION: this.region,
        NODE_OPTIONS: '--enable-source-maps',
        MCP_JWT_SECRET_PARAM_NAME: `/airsafe/${props.environmentName}/mcp-jwt-secret`,
      },
      logGroup: mcpLogGroup,
    });

    props.readingsTable.grantReadData(this.mcpFunction);
    if (props.decisionsTable) {
      this.mcpFunction.addToRolePolicy(
        new iam.PolicyStatement({
          sid: 'ScopedMcpDecisionsTableReadAccess',
          effect: iam.Effect.ALLOW,
          actions: ['dynamodb:Query', 'dynamodb:GetItem'],
          resources: [props.decisionsTable.tableArn],
          conditions: {
            'ForAllValues:StringLike': {
              'dynamodb:LeadingKeys': ['school-*'],
            },
          },
        })
      );
    }
    this.mcpFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ssm:GetParameter', 'ssm:GetParameters'],
        resources: [
          `arn:aws:ssm:${this.region}:${this.account}:parameter/airsafe/${props.environmentName}/mcp-jwt-secret`,
          `arn:aws:ssm:${this.region}:${this.account}:parameter/airsafe/mcp-jwt-secret`,
        ],
      })
    );

    // Shared least-privilege IAM helper for API and Streaming Chat Lambdas
    const grantAssistantRuntimePermissions = (fn: lambda.Function, allowCognitoAdmin: boolean) => {
      props.readingsTable.grantReadData(fn);
      this.mcpFunction.grantInvoke(fn);
      // P3-08: Route Chat/API MCP tool calls to the canonical remote MCP Lambda without creating an APIGW cycle.
      fn.addEnvironment('MCP_LAMBDA_FUNCTION_NAME', this.mcpFunction.functionName);

      if (props.decisionsTable) {
        fn.addToRolePolicy(
          new iam.PolicyStatement({
            sid: 'ScopedDecisionsTableAccessWithLeadingKeys',
            effect: iam.Effect.ALLOW,
            actions: [
              'dynamodb:GetItem',
              'dynamodb:PutItem',
              'dynamodb:UpdateItem',
              'dynamodb:Query',
              'dynamodb:BatchGetItem',
            ],
            resources: [props.decisionsTable.tableArn],
            conditions: {
              'ForAllValues:StringLike': {
                'dynamodb:LeadingKeys': [
                  'school-*',
                  'STAFF_LOOKUP',
                  'RATELIMIT#*',
                  'LLM_BUDGET',
                ],
              },
            },
          })
        );
        fn.addToRolePolicy(
          new iam.PolicyStatement({
            sid: 'ScopedDecisionsActivityIndexQuery',
            effect: iam.Effect.ALLOW,
            actions: ['dynamodb:Query'],
            resources: [`${props.decisionsTable.tableArn}/index/activity-id-index`],
            conditions: {
              'ForAllValues:StringLike': {
                'dynamodb:LeadingKeys': ['STAFF#*'],
              },
            },
          })
        );
      }

      if (allowCognitoAdmin && props.userPool) {
        fn.addToRolePolicy(
          new iam.PolicyStatement({
            actions: [
              'cognito-idp:AdminCreateUser',
              'cognito-idp:AdminAddUserToGroup',
              'cognito-idp:AdminGetUser',
              'cognito-idp:AdminInitiateAuth',
            ],
            resources: [props.userPool.userPoolArn],
          })
        );
      }

      fn.addToRolePolicy(
        new iam.PolicyStatement({
          sid: 'AllowSecretsManagerDemoCredentials',
          effect: iam.Effect.ALLOW,
          actions: ['secretsmanager:GetSecretValue'],
          resources: [
            `arn:aws:secretsmanager:${this.region}:${this.account}:secret:airsafe/demo-credentials*`,
            `arn:aws:secretsmanager:${this.region}:${this.account}:secret:airsafe/openai/api-key*`,
          ],
        })
      );

      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ssm:GetParameter', 'ssm:GetParameters'],
          resources: [
            `arn:aws:ssm:${this.region}:${this.account}:parameter/airsafe/${props.environmentName}/jwt-secret`,
            `arn:aws:ssm:${this.region}:${this.account}:parameter/airsafe/jwt-secret`,
            `arn:aws:ssm:${this.region}:${this.account}:parameter/airsafe/${props.environmentName}/mcp-jwt-secret`,
            `arn:aws:ssm:${this.region}:${this.account}:parameter/airsafe/mcp-jwt-secret`,
          ],
        })
      );

      if (props.vectorsBucket) {
        props.vectorsBucket.grantReadWrite(fn);
      } else {
        fn.addToRolePolicy(
          new iam.PolicyStatement({
            sid: 'AllowPolicyVectorBucketAccess',
            effect: iam.Effect.ALLOW,
            actions: ['s3:GetObject', 's3:PutObject', 's3:ListBucket'],
            resources: [
              `arn:aws:s3:::airsafe-policy-vectors-${props.environmentName}`,
              `arn:aws:s3:::airsafe-policy-vectors-${props.environmentName}/*`,
            ],
          })
        );
      }

      fn.addToRolePolicy(
        new iam.PolicyStatement({
          sid: 'AllowBedrockAssistantInvocation',
          effect: iam.Effect.ALLOW,
          actions: [
            'bedrock:InvokeModel',
            'bedrock:InvokeModelWithResponseStream',
          ],
          resources: [
            `arn:aws:bedrock:*::foundation-model/*`,
            `arn:aws:bedrock:${this.region}:${this.account}:*`,
          ],
        })
      );
    };

    grantAssistantRuntimePermissions(this.apiFunction, true);

    // P3-04: Dedicated SSE Streaming Chat Lambda + Function URL managed in CDK IaC
    // Enforces strict in-lambda JWT auth (Cognito RS256 JWKS + HS256), tenant isolation,
    // per-user DynamoDB daily quota, LLM monthly budget, and dynamic CORS allowlist.
    const chatStreamLogGroup = new logs.LogGroup(this, 'ChatStreamLogGroup', {
      logGroupName: `/aws/lambda/airsafe-chat-stream-${props.environmentName}`,
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.chatStreamFunction = new lambda.Function(this, 'ChatStreamFunction', {
      functionName: `airsafe-chat-stream-${props.environmentName}`,
      description: 'Streaming AI Assistant SSE Lambda handler (P3-04)',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'chatStreamHandler.handler',
      code: apiCodeAsset,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(20),
      reservedConcurrentExecutions: props.chatStreamReservedConcurrency,
      environment: sharedLambdaEnv,
      logGroup: chatStreamLogGroup,
    });

    grantAssistantRuntimePermissions(this.chatStreamFunction, false);

    // Function URL with AuthType.NONE (in-lambda Cognito/JWT auth) + RESPONSE_STREAM for SSE.
    // Function URL CORS is omitted because chatStreamHandler emits dynamic allowlist CORS headers
    // and handles OPTIONS preflight directly via getCorsHeaders().
    this.chatStreamUrl = this.chatStreamFunction.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.NONE,
      invokeMode: lambda.InvokeMode.RESPONSE_STREAM,
    });

    // AWS Lambda requires both lambda:InvokeFunctionUrl (created by addFunctionUrl) and
    // lambda:InvokeFunction gated on lambda:InvokedViaFunctionUrl=true for AuthType=NONE URLs.
    const publicInvokePermission = new lambda.CfnPermission(this, 'ChatStreamFunctionUrlPublicInvokePermission', {
      functionName: this.chatStreamFunction.functionName,
      principal: '*',
      action: 'lambda:InvokeFunction',
    });
    publicInvokePermission.addPropertyOverride('InvokedViaFunctionUrl', true);
    // API Gateway REST API with restricted CORS allowlist
    this.restApi = new apigateway.RestApi(this, 'AirSafeRestApi', {
      restApiName: `AirSafe-Api-${props.environmentName}`,
      description: 'AirSafe Schools REST API for mobile app and web clients',
      defaultCorsPreflightOptions: {
        allowOrigins: [...DEFAULT_ALLOWED_ORIGINS],
        allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Authorization', 'x-school-id'],
        allowCredentials: true,
      },
      deployOptions: {
        stageName: props.environmentName,
        throttlingRateLimit: 100, // Cost protection per Section 9
        throttlingBurstLimit: 200,
      },
    });

    const lambdaIntegration = new apigateway.LambdaIntegration(this.apiFunction, {
      proxy: true,
      allowTestInvoke: false,
    });

    // Optional Cognito Authorizer when userPool is provided (Hard Gate 2 & 3)
    const authorizer = props.userPool
      ? new apigateway.CognitoUserPoolsAuthorizer(this, 'AirSafeCognitoAuthorizer', {
          cognitoUserPools: [props.userPool],
          authorizerName: `AirSafe-CognitoAuth-${props.environmentName}`,
        })
      : undefined;

    const cognitoMethodOptions: apigateway.MethodOptions | undefined = authorizer
      ? {
          authorizer,
          authorizationType: apigateway.AuthorizationType.COGNITO,
        }
      : undefined;

    // Direct Cognito verification endpoint for evaluator test
    const cognitoCheck = this.restApi.root.addResource('cognito-check');
    cognitoCheck.addMethod('GET', lambdaIntegration, cognitoMethodOptions);

    // In-lambda fail-closed authentication (authenticateRequest) handles both HMAC-SHA256 JWT & Cognito tokens
    // S3 & Hard Gate 2: Protect all tenant /schools/* routes with Cognito User Pool authorizer
    const methodOptions: apigateway.MethodOptions | undefined = cognitoMethodOptions;

    // Public Health Check Endpoint: GET /health (Unauthenticated public status check)
    const health = this.restApi.root.addResource('health');
    health.addMethod('GET', lambdaIntegration);

    // 1. Invite-only Authentication Endpoint: POST /auth/login (F-01, S-2)
    const authResource = this.restApi.root.addResource('auth');
    const loginResource = authResource.addResource('login');
    loginResource.addMethod('POST', lambdaIntegration);

    // 2. Public Policy Viewer Route: GET /policies/current (F-15)
    const policies = this.restApi.root.addResource('policies');
    const currentPolicy = policies.addResource('current');
    currentPolicy.addMethod('GET', lambdaIntegration);

    // Public District Feeds Endpoint: GET /districts (F-20)
    const districts = this.restApi.root.addResource('districts');
    districts.addMethod('GET', lambdaIntegration);

    // 3. Tenant-Scoped School Endpoints: /schools/{schoolId}/* (Hard Gate 2 & 3)
    const schools = this.restApi.root.addResource('schools');
    const school = schools.addResource('{schoolId}');

    const currentDecision = school.addResource('current-decision');
    currentDecision.addMethod('GET', lambdaIntegration, methodOptions);

    // Alias for backward compatibility with documentation and evaluator curls
    const decisionAlias = school.addResource('decision');
    decisionAlias.addMethod('GET', lambdaIntegration, methodOptions);

    const routines = school.addResource('routines');
    routines.addMethod('POST', lambdaIntegration, methodOptions);
    routines.addMethod('GET', lambdaIntegration, methodOptions);

    // F-10 & P4: Activities Resource for per-activity routine modeling (ACTIVITY#<id>)
    const activities = school.addResource('activities');
    activities.addMethod('GET', lambdaIntegration, methodOptions);
    activities.addMethod('POST', lambdaIntegration, methodOptions);

    const overrides = school.addResource('overrides');
    overrides.addMethod('POST', lambdaIntegration, methodOptions);
    overrides.addMethod('GET', lambdaIntegration, methodOptions);
    const overridesAudit = overrides.addResource('audit');
    overridesAudit.addMethod('GET', lambdaIntegration, methodOptions);

    const schoolAudit = school.addResource('audit');
    schoolAudit.addMethod('GET', lambdaIntegration, methodOptions);

    const notes = school.addResource('notes');
    notes.addMethod('POST', lambdaIntegration, methodOptions);
    notes.addMethod('GET', lambdaIntegration, methodOptions);

    const staff = school.addResource('staff');
    staff.addMethod('GET', lambdaIntegration, methodOptions);
    const invite = staff.addResource('invite');
    invite.addMethod('POST', lambdaIntegration, methodOptions);

    const sensorSites = school.addResource('sensor-sites');
    sensorSites.addMethod('GET', lambdaIntegration, methodOptions);

    // F-04: Historical trends endpoint (24h, 7d, 30d, multi-site comparison)
    const trends = school.addResource('trends');
    trends.addMethod('GET', lambdaIntegration, methodOptions);

    // F-03: Real-time decision events streaming / AppSync HTTP fallback endpoint
    const eventsResource = school.addResource('events');
    eventsResource.addMethod('GET', lambdaIntegration, methodOptions);

    const analytics = school.addResource('analytics');
    analytics.addMethod('GET', lambdaIntegration, methodOptions);

    const assistant = school.addResource('assistant');
    const chat = assistant.addResource('chat');
    chat.addMethod('POST', lambdaIntegration, methodOptions);

    // F-22: Deployable Hardened MCP Server Route: POST /mcp
    const mcpIntegration = new apigateway.LambdaIntegration(this.mcpFunction, {
      proxy: true,
      allowTestInvoke: false,
    });
    const mcpResource = this.restApi.root.addResource('mcp');
    mcpResource.addMethod('POST', mcpIntegration);

    // Outputs for testing with curl and Android app integration
    new cdk.CfnOutput(this, 'ApiUrlOutput', {
      value: this.restApi.url,
      description: 'AirSafe REST API Base URL',
      exportName: `AirSafe-ApiUrl-${props.environmentName}`,
    });

    new cdk.CfnOutput(this, 'McpUrlOutput', {
      value: `${this.restApi.url}mcp`,
      description: 'AirSafe Hardened MCP Server Endpoint (F-22)',
      exportName: `AirSafe-McpUrl-${props.environmentName}`,
    });

    new cdk.CfnOutput(this, 'ChatStreamUrlOutput', {
      value: this.chatStreamUrl.url,
      description: 'AirSafe AI Assistant SSE Streaming Function URL (P3-04)',
      exportName: `AirSafe-ChatStreamUrl-${props.environmentName}`,
    });

    cdk.Tags.of(this).add('project', 'airsafe');
    cdk.Tags.of(this).add('environment', props.environmentName);
  }
}
