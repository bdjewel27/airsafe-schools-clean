# AirSafe Schools: MCP Server Compatibility Alias (Deprecated -> `services/mcp/`)

> **P3-08 Canonical Architecture:** `services/mcp/` (`airsafe-mcp-server`) is the single canonical Model Context Protocol (MCP) server deployed to AWS Lambda (`airsafe-mcp-${env}`) and invoked by Chat Lambdas (`airsafe-api-${env}` and `airsafe-chat-stream-${env}`).
>
> This root `mcp/` directory is kept solely as a thin backward-compatibility shim re-exporting `services/mcp/dist/index` with zero duplicated policy or handler logic. All MCP changes must be made in `services/mcp/src/index.ts`.

---

## 1. Architectural Role

The MCP Server grounds Amazon Bedrock Nova / Claude models strictly in real-time school environmental telemetry and the Model School Outdoor Activity Policy v1.2 without LLM hallucination.

```
Bedrock Agent / Claude â”€â”€[JSON-RPC 2.0]â”€â”€> AirSafe MCP Server â”€â”€> DynamoDB Readings Table
                                               â”‚
                                               â””â”€â”€> Policy v1.2 Engine
```

### Shared Tools Available:
1. `get_school_decision`: Retrieves real-time environmental decision (`SAFE`, `CAUTION`, `MODIFY`, `MOVE_INDOORS`), policy reasons, and metrics for the authenticated school.
2. `get_sensor_readings`: Fetches real-time PM2.5, AQI, temperature, humidity, and heat index for school locations (`FIELD`, `COURTYARD`, `CLASSROOM`).
3. `get_outdoor_policy`: Retrieves threshold tables and official citations from Model School Outdoor Activity Policy v1.2.

---

## 2. Security Hard Gates (Strictly Enforced)

- **Hard Gate 1 (Fail-Closed Secrets):** Server immediately throws a fatal exception if `MCP_JWT_SECRET` is missing.
- **Hard Gate 2 (Cryptographic Tenant Isolation):**
  - Tool schemas **never** expose `school_id` or `scoped_token` as LLM parameters to prevent cross-tenant extraction or prompt injection.
  - Scoping is strictly extracted from HMAC-SHA256 authenticated HTTP Authorization Bearer tokens.
  - Missing, invalid, or expired (>5 minutes) tokens fail closed immediately with HTTP 401/403.
  - Cross-tenant queries are blocked: arguments containing a different `school_id` are ignored in favor of the cryptographic token claim.

---

## 3. Running & Testing

```bash
# Build TypeScript
npm run build

# Run automated 16-point security & protocol verification suite
npm test
```
