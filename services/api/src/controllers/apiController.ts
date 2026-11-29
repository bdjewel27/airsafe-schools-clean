import {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  ensureSecretsLoaded,
  getCorsHeaders,
} from '../shared/runtime';
import { AuthContext, authenticateRequest } from '../shared/auth';
import {
  matchPublicRoute,
  matchTenantRoute,
  resolveFallbackTenantHandler,
} from '../routes/apiRoutes';

export function normalizeSchoolIdAlias(schoolId?: string): string | undefined {
  if (schoolId === 'sch-dms-001') {
    return 'school-dhaka-001';
  }
  return schoolId;
}

/**
 * Top-level API HTTP Controller handling CORS, auth/tenant isolation, route dispatch, and error serialization.
 */
export async function handleApiRequest(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: getCorsHeaders(event), body: '' };
  }

  const path = event.path || event.resource || '';
  const method = event.httpMethod;

  const publicRoute = matchPublicRoute(path, method);
  if (publicRoute) {
    if (publicRoute.requiresSecrets) {
      await ensureSecretsLoaded();
    }
    return publicRoute.handle(event);
  }

  await ensureSecretsLoaded();

  let auth: AuthContext;
  try {
    auth = authenticateRequest(event);
  } catch (err: unknown) {
    const authErr = err as { statusCode?: number; message?: string };
    return {
      statusCode: authErr?.statusCode || 401,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: authErr?.message || 'Unauthorized' }),
    };
  }

  const requestedSchoolId = normalizeSchoolIdAlias(
    event.pathParameters?.schoolId || event.queryStringParameters?.schoolId
  );
  if (requestedSchoolId && requestedSchoolId !== auth.schoolId && auth.role !== 'PLATFORM_ADMIN') {
    return {
      statusCode: 403,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        error: `Forbidden: Cross-tenant access denied. Token is scoped to ${auth.schoolId}, cannot access ${requestedSchoolId} (Hard Gate 2 / S-3).`,
      }),
    };
  }

  const schoolId = auth.schoolId;

  try {
    const matched = matchTenantRoute(path, method);
    if (matched) {
      return await matched.handle(event, path, auth, schoolId);
    }
    return await resolveFallbackTenantHandler(event, path, auth, schoolId);
  } catch (error: unknown) {
    console.error('API Handler Error:', error);
    return {
      statusCode: 500,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Internal server error processing school request' }),
    };
  }
}
