import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';

export interface APIGatewayProxyEvent {
  httpMethod: string;
  path?: string;
  resource?: string;
  headers?: Record<string, string | undefined>;
  pathParameters?: Record<string, string | undefined> | null;
  queryStringParameters?: Record<string, string | undefined> | null;
  body?: string | null;
  requestContext?: {
    authorizer?: {
      claims?: Record<string, unknown>;
    };
    http?: {
      method?: string;
      path?: string;
    };
  };
  [key: string]: unknown;
}

export interface APIGatewayProxyResult {
  statusCode: number;
  headers?: Record<string, string>;
  body: string;
}

export const region = process.env.PROJECT_REGION || process.env.AWS_REGION || 'ap-southeast-2';
const ddbClient = new DynamoDBClient({ region });
export const docClient = DynamoDBDocumentClient.from(ddbClient);
export const ssmClient = new SSMClient({ region });

export const TABLE_NAME = process.env.TABLE_NAME || 'AirSafe-Readings-dev';
export const DECISIONS_TABLE_NAME = process.env.DECISIONS_TABLE_NAME || 'AirSafe-Decisions-dev';
const JWT_PARAM_NAME = process.env.JWT_SECRET_PARAM_NAME || '/airsafe/dev/jwt-secret';
const MCP_PARAM_NAME = process.env.MCP_JWT_SECRET_PARAM_NAME || '/airsafe/dev/mcp-jwt-secret';

const SECRET_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedJwtSecret: string | null = null;
let cachedMcpJwtSecret: string | null = null;
let secretsLoadedAtMs = 0;

export async function fetchSecretFromSsm(paramName: string): Promise<string | null> {
  try {
    const res = await ssmClient.send(new GetParameterCommand({ Name: paramName, WithDecryption: true }));
    return res.Parameter?.Value?.trim() || null;
  } catch (err) {
    console.warn(`[SSM WARN] Could not retrieve SSM parameter ${paramName}:`, err);
    return null;
  }
}

export async function ensureSecretsLoaded(): Promise<void> {
  const isLambdaRuntime = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  const cacheExpired = !secretsLoadedAtMs || Date.now() - secretsLoadedAtMs >= SECRET_CACHE_TTL_MS;
  if (!cachedJwtSecret || (isLambdaRuntime && cacheExpired)) {
    if (!isLambdaRuntime && process.env.API_JWT_SECRET && process.env.API_JWT_SECRET.trim() !== '') {
      cachedJwtSecret = process.env.API_JWT_SECRET.trim();
    } else {
      const ssmJwt = await fetchSecretFromSsm(JWT_PARAM_NAME);
      if (ssmJwt) cachedJwtSecret = ssmJwt;
      else if (!isLambdaRuntime && process.env.API_JWT_SECRET?.trim()) cachedJwtSecret = process.env.API_JWT_SECRET.trim();
    }
  }
  if (!cachedMcpJwtSecret || (isLambdaRuntime && cacheExpired)) {
    // P2-05: In AWS Lambda runtime, always read MCP_JWT_SECRET from SSM Parameter Store (never Lambda env vars)
    if (isLambdaRuntime) {
      const ssmMcp = await fetchSecretFromSsm(MCP_PARAM_NAME);
      if (ssmMcp) cachedMcpJwtSecret = ssmMcp;
    } else if (process.env.MCP_JWT_SECRET && process.env.MCP_JWT_SECRET.trim() !== '') {
      cachedMcpJwtSecret = process.env.MCP_JWT_SECRET.trim();
    } else {
      cachedMcpJwtSecret = await fetchSecretFromSsm(MCP_PARAM_NAME);
    }
  }
  if (cachedJwtSecret || cachedMcpJwtSecret) secretsLoadedAtMs = Date.now();
}

export function resetSecretsCache(): void {
  cachedJwtSecret = null;
  cachedMcpJwtSecret = null;
  secretsLoadedAtMs = 0;
}

export function getJwtSecret(): string {
  const isLambdaRuntime = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  const envFallback =
    !isLambdaRuntime && process.env.API_JWT_SECRET && process.env.API_JWT_SECRET.trim() !== ''
      ? process.env.API_JWT_SECRET.trim()
      : null;
  const secret = cachedJwtSecret || envFallback;
  if (!secret) {
    throw new Error('SECURITY FATAL: API_JWT_SECRET is missing from both SSM and environment. Fail-closed (Hard Gate 1).');
  }
  return secret;
}

export function getMcpJwtSecret(): string {
  const isLambdaRuntime = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  const envFallback =
    !isLambdaRuntime && process.env.MCP_JWT_SECRET && process.env.MCP_JWT_SECRET.trim() !== ''
      ? process.env.MCP_JWT_SECRET.trim()
      : null;
  const secret = cachedMcpJwtSecret || envFallback;
  if (!secret) {
    throw new Error('SECURITY FATAL: MCP_JWT_SECRET is missing from both SSM and environment. Fail-closed (Hard Gate 1 & 2).');
  }
  return secret;
}

// S11: Single Source of Truth for allowed origins across API Gateway and Lambda
export const ALLOWED_ORIGIN_LIST: readonly string[] = [
  'https://airsafe.schools.gov.bd',
  'https://airsafe.schools.internal',
  'https://dms.edu.bd',
  'http://localhost:3000',
  'http://localhost:5173',
  'capacitor://localhost',
];

export const ALLOWED_ORIGINS = new Set<string>(
  process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim())
    : ALLOWED_ORIGIN_LIST
);

export function getCorsHeaders(event?: APIGatewayProxyEvent): Record<string, string> {
  const reqOrigin = event?.headers?.origin || event?.headers?.Origin || '';
  const origin = ALLOWED_ORIGINS.has(reqOrigin) ? reqOrigin : 'https://airsafe.schools.gov.bd';
  return {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-school-id',
    Vary: 'Origin',
  };
}

// S11: Unified CORS headers export for backward compatibility
export const CORS_HEADERS = getCorsHeaders();

// Rate limiting state for login (Hard Gate 3 & Section 08/09)
const loginAttempts = new Map<string, { count: number; firstAttempt: number }>();

export function checkRateLimit(key: string, limit: number = 5, windowMs: number = 15 * 60 * 1000): boolean {
  const now = Date.now();
  const record = loginAttempts.get(key);
  if (!record || now - record.firstAttempt > windowMs) {
    loginAttempts.set(key, { count: 1, firstAttempt: now });
    return true;
  }
  if (record.count >= limit) {
    return false;
  }
  record.count++;
  return true;
}

/**
 * DynamoDB-backed distributed rate limiter with TTL support (Section 08 & 09)
 */
export async function checkRateLimitDynamo(key: string, limit: number = 5, windowMs: number = 15 * 60 * 1000): Promise<boolean> {
  const memoryAllowed = checkRateLimit(key, limit, windowMs);
  if (!memoryAllowed) {
    return false;
  }

  try {
    const now = Date.now();
    const ttlSeconds = Math.floor((now + windowMs) / 1000);
    const getRes = await docClient
      .send(
        new GetCommand({
          TableName: DECISIONS_TABLE_NAME,
          Key: { school_id: 'RATELIMIT#LOGIN', activity_id: key },
        })
      )
      .catch(() => ({ Item: undefined }));

    const currentCount = (getRes.Item?.count || 0) + 1;
    if (currentCount > limit) {
      return false;
    }

    await docClient
      .send(
        new PutCommand({
          TableName: DECISIONS_TABLE_NAME,
          Item: {
            school_id: 'RATELIMIT#LOGIN',
            activity_id: key,
            count: currentCount,
            ttl: ttlSeconds,
          },
        })
      )
      .catch(() => {});
  } catch (_err) {
    // Best-effort DynamoDB fallback to in-memory guard
  }

  return true;
}

export function clearRateLimitKey(key: string): void {
  loginAttempts.delete(key);
}

export function resetRateLimits(): void {
  loginAttempts.clear();
}

export function parseJsonBody(
  event: APIGatewayProxyEvent
): { ok: true; data: Record<string, unknown> } | { ok: false; response: APIGatewayProxyResult } {
  try {
    const parsed = JSON.parse(event.body || '{}');
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: {
          statusCode: 400,
          headers: getCorsHeaders(event),
          body: JSON.stringify({ error: 'Invalid JSON request body' }),
        },
      };
    }
    return { ok: true, data: parsed };
  } catch {
    return {
      ok: false,
      response: {
        statusCode: 400,
        headers: getCorsHeaders(event),
        body: JSON.stringify({ error: 'Malformed JSON request body' }),
      },
    };
  }
}
