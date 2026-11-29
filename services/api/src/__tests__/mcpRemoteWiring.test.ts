import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { McpClient } from '../mcpClient';
import * as canonicalMcp from '../../../mcp/dist/index';
import * as rootShim from '../../../../mcp/dist/index';

function mintTestMcpToken(schoolId: string, secret: string, overrides?: Record<string, any>): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: 'airsafe-chat',
      aud: 'airsafe-mcp',
      iat: now,
      exp: now + 300,
      school_id: schoolId,
      role: 'TEACHER',
      ...overrides,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

describe('P3-08 — Remote MCP Client & Canonical Server End-to-End Integration', () => {
  const testSecret = 'p308_unit_test_mcp_secret_32bytes!!';

  test('routes tools/list and tools/call to remote MCP Lambda (InvokeCommand) end-to-end with canonical handler', async () => {
    const prevSecret = process.env.MCP_JWT_SECRET;
    process.env.MCP_JWT_SECRET = testSecret;
    try {
      canonicalMcp.resetMcpSecretCache();

      const invocations: Array<{ functionName: string; method: string; tool?: string }> = [];
      const mockLambdaInvoker = {
        send: async (cmd: any) => {
          const fnName = cmd?.input?.FunctionName;
          const payloadStr = Buffer.from(cmd?.input?.Payload || '').toString('utf8');
          const event = JSON.parse(payloadStr);
          const body = JSON.parse(event.body || '{}');
          invocations.push({ functionName: fnName, method: body.method, tool: body?.params?.name });
          const lambdaRes = await canonicalMcp.handler(event);
          return { Payload: Buffer.from(JSON.stringify(lambdaRes), 'utf8') };
        },
      };

      const token = mintTestMcpToken('school-dhaka-001', testSecret);
      const client = new McpClient({
        scopedToken: token,
        mcpLambdaFunctionName: 'airsafe-mcp-dev',
        lambdaClient: mockLambdaInvoker,
      });

      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(
        expect.arrayContaining(['get_school_decision', 'get_sensor_readings', 'get_outdoor_policy'])
      );

      // Verify legacy tool alias normalizes to canonical remote tool name
      const policy = await client.callTool('get_school_guidelines', { section: 'AQI_THRESHOLDS' });
      expect(policy.policy_version).toBe('v1.2');
      expect(invocations).toEqual([
        { functionName: 'airsafe-mcp-dev', method: 'tools/list', tool: undefined },
        { functionName: 'airsafe-mcp-dev', method: 'tools/call', tool: 'get_outdoor_policy' },
      ]);
      expect(client.getToolCallCount()).toBe(1);
    } finally {
      if (prevSecret === undefined) delete process.env.MCP_JWT_SECRET;
      else process.env.MCP_JWT_SECRET = prevSecret;
    }
  });

  test('fails closed when remote MCP Lambda rejects an unauthorized/forged token', async () => {
    const prevSecret = process.env.MCP_JWT_SECRET;
    process.env.MCP_JWT_SECRET = testSecret;
    try {
      canonicalMcp.resetMcpSecretCache();

      const mockLambdaInvoker = {
        send: async (cmd: any) => {
          const event = JSON.parse(Buffer.from(cmd?.input?.Payload || '').toString('utf8'));
          const lambdaRes = await canonicalMcp.handler(event);
          return { Payload: Buffer.from(JSON.stringify(lambdaRes), 'utf8') };
        },
      };

      const forgedToken = mintTestMcpToken('school-dhaka-001', 'wrong_secret_for_signature_test!');
      const client = new McpClient({
        scopedToken: forgedToken,
        mcpLambdaFunctionName: 'airsafe-mcp-dev',
        lambdaClient: mockLambdaInvoker,
      });

      await expect(client.callTool('get_outdoor_policy', { section: 'ALL' })).rejects.toThrow(/Unauthorized|signature/i);
    } finally {
      if (prevSecret === undefined) delete process.env.MCP_JWT_SECRET;
      else process.env.MCP_JWT_SECRET = prevSecret;
    }
  });

  test('root mcp/ shim re-exports the exact canonical services/mcp/dist exports without duplicate logic', () => {
    expect(rootShim.AirSafeMcpServer).toBe(canonicalMcp.AirSafeMcpServer);
    expect(rootShim.handler).toBe(canonicalMcp.handler);
    expect(rootShim.MCP_TOOLS).toBe(canonicalMcp.MCP_TOOLS);

    // P3-19: Single Source of Truth checks for policy JSONs and MCP server code
    const repoRoot = path.resolve(__dirname, '../../../..');
    expect(fs.existsSync(path.join(repoRoot, 'shared/policy/src/policy/v1.2.json'))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, 'shared/policy/src/policy/v1.3.json'))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, 'services/api/src/policy'))).toBe(false);
    expect(fs.existsSync(path.join(repoRoot, 'services/mcp/src/policy'))).toBe(false);
    expect(fs.existsSync(path.join(repoRoot, 'services/poller/src/policy'))).toBe(false);
    expect(fs.existsSync(path.join(repoRoot, 'mcp/src/policy'))).toBe(false);
    expect(fs.existsSync(path.join(repoRoot, 'mcp/src/tools.ts'))).toBe(false);
  });
});
