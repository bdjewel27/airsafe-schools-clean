// Preserve full public module facade for Lambda entrypoint, chatStreamHandler, and tests
export {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  docClient,
  ssmClient,
  fetchSecretFromSsm,
  ensureSecretsLoaded,
  resetSecretsCache,
  getJwtSecret,
  getMcpJwtSecret,
  ALLOWED_ORIGIN_LIST,
  ALLOWED_ORIGINS,
  getCorsHeaders,
  CORS_HEADERS,
  checkRateLimit,
  checkRateLimitDynamo,
  resetRateLimits,
} from './shared/runtime';
export {
  AuthContext,
  StaffAccount,
  SCHOOL_METADATA,
  SEEDED_DEMO_ACCOUNTS,
  isSafeTestEnvironment,
  isReviewerOrTestAccount,
  hashPassword,
  verifyPassword,
  mintMcpTokenForChat,
  createSignedJwt,
  authenticateRequest,
} from './shared/auth';
export {
  evaluatePolicy,
  calculateAqiFromPm25,
  isPeOrSportsActivity,
  resolveEffectiveIntensity,
  resolveAqiReadingQuality,
} from '@airsafe/policy';
export {
  PolicyDecision,
  ActivityIntensity,
  ActivitySchema,
  RoutineSchema,
  OverrideSchema,
  isOverrideActive,
  getWorstCaseConditionsForActivity,
  evaluatePolicyFloor,
  evaluateDecisionForActivity,
  getEvaluatedActivitiesForSchool,
} from './services/decisionService';
export { PUBLIC_ROUTES, TENANT_ROUTES } from './routes/apiRoutes';
export { handleApiRequest, normalizeSchoolIdAlias } from './controllers/apiController';

import { APIGatewayProxyEvent, APIGatewayProxyResult } from './shared/runtime';
import { handleApiRequest } from './controllers/apiController';

/**
 * AWS Lambda entrypoint delegating HTTP routing & orchestration to [handleApiRequest].
 */
export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  return handleApiRequest(event);
};
