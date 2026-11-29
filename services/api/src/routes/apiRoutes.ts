import { APIGatewayProxyEvent, APIGatewayProxyResult } from '../shared/runtime';
import { AuthContext } from '../shared/auth';
import {
  handleHealth,
  handleGetCurrentPolicy,
  handleGetDistricts,
  handleLogin,
  handleRegisterPushToken,
} from '../handlers/publicHandlers';
import { handleUpsertRoutinesOrActivities, handleGetRoutinesOrActivities } from '../handlers/routineHandlers';
import { handleCreateOverride, handleGetOverridesAudit, handleGetOverrides } from '../handlers/overrideHandlers';
import { handleGetNotes, handleCreateNote } from '../handlers/notesHandlers';
import { handleInviteStaff, handleGetStaff } from '../handlers/staffHandlers';
import { handleGetSensorSites, handleGetAnalytics, handleGetTrends } from '../handlers/telemetryHandlers';
import { handleAssistantChat } from '../handlers/assistantHandlers';
import { handleGetCurrentDecision } from '../handlers/decisionHandlers';

export type PublicRouteEntry = {
  requiresSecrets?: boolean;
  matches: (path: string, method: string) => boolean;
  handle: (event: APIGatewayProxyEvent) => Promise<APIGatewayProxyResult> | APIGatewayProxyResult;
};

export type TenantRouteEntry = {
  matches: (path: string, method: string) => boolean;
  handle: (
    event: APIGatewayProxyEvent,
    path: string,
    auth: AuthContext,
    schoolId: string
  ) => Promise<APIGatewayProxyResult>;
};

export const PUBLIC_ROUTES: PublicRouteEntry[] = [
  {
    requiresSecrets: false,
    matches: (p, m) => (p.endsWith('/health') || p === '/health') && m === 'GET',
    handle: (e) => handleHealth(e),
  },
  {
    requiresSecrets: true,
    matches: (p, m) => (p.endsWith('/policies/current') || p.endsWith('/policy/current')) && m === 'GET',
    handle: (e) => handleGetCurrentPolicy(e),
  },
  {
    requiresSecrets: true,
    matches: (p, m) => (p.endsWith('/districts') || p.endsWith('/districts/public')) && m === 'GET',
    handle: (e) => handleGetDistricts(e),
  },
  {
    requiresSecrets: true,
    matches: (p, m) => p.endsWith('/auth/login') && m === 'POST',
    handle: (e) => handleLogin(e),
  },
];

export const TENANT_ROUTES: TenantRouteEntry[] = [
  {
    matches: (p, m) => (p.endsWith('/routines') || p.endsWith('/activities')) && m === 'POST',
    handle: (e, _p, a, sid) => handleUpsertRoutinesOrActivities(e, a, sid),
  },
  {
    matches: (p, m) => (p.endsWith('/routines') || p.endsWith('/activities')) && m === 'GET',
    handle: (e, _p, _a, sid) => handleGetRoutinesOrActivities(e, sid),
  },
  {
    matches: (p, m) => p.endsWith('/overrides') && m === 'POST',
    handle: (e, _p, a, sid) => handleCreateOverride(e, a, sid),
  },
  {
    matches: (p, m) => (p.endsWith('/overrides/audit') || p.endsWith('/audit')) && m === 'GET',
    handle: (e, _p, _a, sid) => handleGetOverridesAudit(e, sid),
  },
  {
    matches: (p, m) => p.endsWith('/overrides') && m === 'GET',
    handle: (e, _p, _a, sid) => handleGetOverrides(e, sid),
  },
  {
    matches: (p, m) => p.endsWith('/notes') && m === 'GET',
    handle: (e, _p, _a, sid) => handleGetNotes(e, sid),
  },
  {
    matches: (p, m) => p.endsWith('/notes') && m === 'POST',
    handle: (e, _p, a, sid) => handleCreateNote(e, a, sid),
  },
  {
    matches: (p, m) => p.endsWith('/staff/invite') && m === 'POST',
    handle: (e, _p, a) => handleInviteStaff(e, a),
  },
  {
    matches: (p, m) => p.endsWith('/staff') && m === 'GET',
    handle: (e, _p, _a, sid) => handleGetStaff(e, sid),
  },
  {
    matches: (p, m) => p.endsWith('/sensor-sites') && m === 'GET',
    handle: (e, _p, _a, sid) => handleGetSensorSites(e, sid),
  },
  {
    matches: (p, m) => p.endsWith('/analytics') && m === 'GET',
    handle: (e, _p, _a, sid) => handleGetAnalytics(e, sid),
  },
  {
    matches: (p, m) => p.endsWith('/trends') && m === 'GET',
    handle: (e, _p, _a, sid) => handleGetTrends(e, sid),
  },
  {
    matches: (p, m) => p.endsWith('/assistant/chat') && m === 'POST',
    handle: (e, _p, a, sid) => handleAssistantChat(e, a, sid),
  },
  {
    matches: (p, m) => p.endsWith('/notifications/token') && m === 'POST',
    handle: (e, _p, a, sid) => handleRegisterPushToken(e, sid, a.email),
  },
];

export function matchPublicRoute(path: string, method: string): PublicRouteEntry | undefined {
  return PUBLIC_ROUTES.find((route) => route.matches(path, method));
}

export function matchTenantRoute(path: string, method: string): TenantRouteEntry | undefined {
  return TENANT_ROUTES.find((route) => route.matches(path, method));
}

export function resolveFallbackTenantHandler(
  event: APIGatewayProxyEvent,
  path: string,
  auth: AuthContext,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  return handleGetCurrentDecision(event, path, auth, schoolId);
}
