#!/usr/bin/env node
/**
 * AirSafe Schools - Bedrock Quota & Support Case Verifier (P3-21)
 *
 * Queries real AWS STS, Service Quotas (`L-CFA4FA0D`, `L-70423BF8`, `L-DC7FF66C`, `L-7C42E72A`), Quota Change History,
 * and AWS Support Cases without inventing case IDs, request IDs, or quota values.
 * Fails closed when AWS session/credentials are absent or expired.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TARGET_REGION = process.env.AWS_REGION || 'ap-southeast-2';
const NOVA_QUOTA_CODES = [
  { quotaCode: 'L-CFA4FA0D', name: 'On-demand model inference tokens per minute for Amazon Nova Micro' },
  { quotaCode: 'L-70423BF8', name: 'On-demand model inference tokens per minute for Amazon Nova Lite' },
  { quotaCode: 'L-DC7FF66C', name: 'Cross-region model inference tokens per minute for Amazon Nova Micro' },
  { quotaCode: 'L-7C42E72A', name: 'Cross-region model inference tokens per minute for Amazon Nova Lite' },
];

function runAwsCliJson(args, execFn = execFileSync) {
  try {
    const stdout = execFn('aws', [...args, '--output', 'json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, data: JSON.parse(stdout) };
  } catch (err) {
    const stderr = String(err?.stderr || err?.message || err).trim();
    return { ok: false, error: stderr };
  }
}

function summarizeQuotaVerification(inputs) {
  const { caller, quotas, history, supportCases, region } = inputs;
  if (!caller?.ok || !caller.data?.Account) {
    return {
      verified: false,
      status: 'AWS_SESSION_UNAVAILABLE',
      reason: caller?.error || 'AWS STS GetCallerIdentity failed',
      account_id: null,
      region,
      quotas: [],
      quota_increase_requests: [],
      support_cases: [],
      claim_quota_request_submitted: false,
    };
  }

  const quotaRows = (quotas || []).map((q) => ({
    quota_code: q.quotaCode,
    quota_name: q.result?.data?.Quota?.QuotaName || q.name,
    value: q.result?.ok ? q.result.data?.Quota?.Value ?? null : null,
    adjustable: q.result?.ok ? Boolean(q.result.data?.Quota?.Adjustable) : null,
    error: q.result?.ok ? null : q.result?.error || 'Query failed',
  }));

  const requestedHistory = history?.ok
    ? (history.data?.RequestedQuotas || []).filter((r) =>
        NOVA_QUOTA_CODES.some((n) => n.quotaCode === r.QuotaCode)
      )
    : [];

  const cases = supportCases?.ok ? supportCases.data?.cases || [] : [];
  const hasRealSubmittedEvidence = requestedHistory.length > 0 || cases.length > 0;

  return {
    verified: true,
    verified_at_utc: new Date().toISOString(),
    status: quotaRows.every((r) => (r.value ?? 0) === 0) ? 'QUOTA_ZERO' : 'QUOTA_AVAILABLE',
    account_id: caller.data.Account,
    arn: caller.data.Arn || null,
    region,
    quotas: quotaRows,
    quota_increase_requests: requestedHistory,
    quota_increase_history_error: history?.ok ? null : history?.error || null,
    support_cases: cases,
    support_cases_error: supportCases?.ok ? null : supportCases?.error || null,
    claim_quota_request_submitted: hasRealSubmittedEvidence,
    note: hasRealSubmittedEvidence
      ? 'Matched real AWS Service Quotas change history or Support case record.'
      : 'No Bedrock Nova quota increase request or AWS Support case found for this account/region.',
  };
}

function verifyBedrockQuota(options = {}) {
  const execFn = options.execFn || execFileSync;
  const region = options.region || TARGET_REGION;

  const caller = runAwsCliJson(['sts', 'get-caller-identity'], execFn);
  if (!caller.ok) {
    const out = summarizeQuotaVerification({ caller, region });
    return out;
  }

  const quotas = NOVA_QUOTA_CODES.map((q) => ({
    ...q,
    result: runAwsCliJson(
      [
        'service-quotas',
        'get-service-quota',
        '--service-code',
        'bedrock',
        '--quota-code',
        q.quotaCode,
        '--region',
        region,
      ],
      execFn
    ),
  }));

  const history = runAwsCliJson(
    [
      'service-quotas',
      'list-requested-service-quota-change-history',
      '--service-code',
      'bedrock',
      '--region',
      region,
    ],
    execFn
  );

  // AWS Support API is global and accessed via us-east-1
  const supportCases = runAwsCliJson(
    ['support', 'describe-cases', '--include-resolved-cases', '--region', 'us-east-1'],
    execFn
  );

  const summary = summarizeQuotaVerification({
    caller,
    quotas,
    history,
    supportCases,
    region,
  });

  if (options.outPath) {
    fs.writeFileSync(options.outPath, JSON.stringify(summary, null, 2), 'utf8');
  }
  return summary;
}

if (require.main === module) {
  const outPath = path.join(__dirname, '..', 'docs', 'bedrock-quota-audit-raw.json');
  const res = verifyBedrockQuota({ outPath: process.argv.includes('--write') ? outPath : null });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.verified ? 0 : 1);
}

module.exports = {
  NOVA_QUOTA_CODES,
  runAwsCliJson,
  summarizeQuotaVerification,
  verifyBedrockQuota,
};
