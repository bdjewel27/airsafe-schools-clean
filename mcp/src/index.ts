/**
 * @deprecated P3-08: Consolidated into the canonical remote MCP server at `services/mcp/src/index.ts`.
 *
 * This compatibility shim preserves imports from `mcp/` (`airsafe-mcp-shared`) without duplicating
 * MCP authentication, rate limiting, tool schemas, or Policy v1.2 logic. Do not edit tool logic
 * here — update `services/mcp/src/index.ts` and `@airsafe/policy` instead.
 */

import type { McpTool, McpToolSchema, RequestContext } from '../../services/mcp/dist/index';
export {
  MCP_SERVER_INFO,
  MCP_TOOLS,
  SHARED_TOOL_DEFINITIONS,
  HttpError,
  AirSafeMcpServer,
  setMcpSsmClientOverride,
  resetMcpSecretCache,
  handler,
} from '../../services/mcp/dist/index';
export type { McpTool, McpToolSchema, RequestContext };
