process.env.API_JWT_SECRET = 'test-suite-secure-jwt-secret-for-jest-only-32bytes';
process.env.MCP_JWT_SECRET = 'test-suite-secure-mcp-secret-for-jest-only-32bytes';
import * as fs from 'fs';
import * as path from 'path';
import {
  handler,
  createSignedJwt,
  docClient,
  APIGatewayProxyEvent,
} from '../index';
import { handleHealth, handleGetCurrentPolicy, handleGetDistricts, handleLogin } from '../handlers/publicHandlers';
import { handleUpsertRoutinesOrActivities, handleGetRoutinesOrActivities } from '../handlers/routineHandlers';
import { handleCreateOverride, handleGetOverridesAudit, handleGetOverrides } from '../handlers/overrideHandlers';
import { handleGetNotes, handleCreateNote } from '../handlers/notesHandlers';
import { handleInviteStaff, handleGetStaff } from '../handlers/staffHandlers';
import { handleGetSensorSites, handleGetAnalytics, handleGetTrends } from '../handlers/telemetryHandlers';
import { handleAssistantChat } from '../handlers/assistantHandlers';
import { handleGetCurrentDecision } from '../handlers/decisionHandlers';

describe('P3-05 — API Lambda Modular Routing Architecture & Contract Compatibility', () => {
  const teacherToken = createSignedJwt({
    email: 'fatema.teacher@dms.edu.bd',
    school_id: 'school-dhaka-001',
    role: 'TEACHER',
  });

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  test('index.ts is a thin router facade (< 250 lines) delegating to dedicated handler & service modules', () => {
    const indexSrc = fs.readFileSync(path.resolve(__dirname, '../index.ts'), 'utf8');
    const lineCount = indexSrc.split(/\r?\n/).length;
    expect(lineCount).toBeLessThan(250);

    expect(typeof handler).toBe('function');
    expect(typeof handleHealth).toBe('function');
    expect(typeof handleGetCurrentPolicy).toBe('function');
    expect(typeof handleGetDistricts).toBe('function');
    expect(typeof handleLogin).toBe('function');
    expect(typeof handleUpsertRoutinesOrActivities).toBe('function');
    expect(typeof handleGetRoutinesOrActivities).toBe('function');
    expect(typeof handleCreateOverride).toBe('function');
    expect(typeof handleGetOverridesAudit).toBe('function');
    expect(typeof handleGetOverrides).toBe('function');
    expect(typeof handleGetNotes).toBe('function');
    expect(typeof handleCreateNote).toBe('function');
    expect(typeof handleInviteStaff).toBe('function');
    expect(typeof handleGetStaff).toBe('function');
    expect(typeof handleGetSensorSites).toBe('function');
    expect(typeof handleGetAnalytics).toBe('function');
    expect(typeof handleGetTrends).toBe('function');
    expect(typeof handleAssistantChat).toBe('function');
    expect(typeof handleGetCurrentDecision).toBe('function');

    // P3-14: Route, Controller, Service & Repository separation verification
    expect(fs.existsSync(path.resolve(__dirname, '../routes/apiRoutes.ts'))).toBe(true);
    expect(fs.existsSync(path.resolve(__dirname, '../controllers/apiController.ts'))).toBe(true);
    expect(fs.existsSync(path.resolve(__dirname, '../repositories/quotaRepository.ts'))).toBe(true);
    expect(fs.existsSync(path.resolve(__dirname, '../services/assistantCacheService.ts'))).toBe(true);
    expect(fs.existsSync(path.resolve(__dirname, '../services/chatGuardrailService.ts'))).toBe(true);
    expect(fs.existsSync(path.resolve(__dirname, '../services/chatFormattingService.ts'))).toBe(true);
  });

  test('Modular router preserves public endpoints, fail-closed auth, and school tenant routes consistently', async () => {
    const healthEvent: APIGatewayProxyEvent = {
      httpMethod: 'GET',
      path: '/health',
      resource: '/health',
      headers: {},
    };
    const healthRes = await handler(healthEvent);
    expect(healthRes.statusCode).toBe(200);
    expect(JSON.parse(healthRes.body)).toMatchObject({ status: 'ok', service: 'AirSafe-API', version: '1.2.0' });

    const unauthEvent: APIGatewayProxyEvent = {
      httpMethod: 'GET',
      path: '/schools/school-dhaka-001/staff',
      headers: {},
      pathParameters: { schoolId: 'school-dhaka-001' },
    };
    const unauthRes = await handler(unauthEvent);
    expect(unauthRes.statusCode).toBe(401);

    jest.spyOn(docClient, 'send').mockResolvedValueOnce({
      Items: [{ email: 'fatema.teacher@dms.edu.bd', role: 'TEACHER' }],
    } as never);

    const staffEvent: APIGatewayProxyEvent = {
      httpMethod: 'GET',
      path: '/schools/school-dhaka-001/staff',
      headers: { Authorization: `Bearer ${teacherToken}` },
      pathParameters: { schoolId: 'school-dhaka-001' },
    };
    const staffRes = await handler(staffEvent);
    expect(staffRes.statusCode).toBe(200);
    expect(JSON.parse(staffRes.body)).toEqual({
      staff: [{ email: 'fatema.teacher@dms.edu.bd', roleBn: 'শিক্ষক', roleEn: 'Teacher' }],
    });
  });
});
