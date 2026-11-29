import { PutCommand, GetCommand, QueryCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { getActivePolicyConfig } from '@airsafe/policy';
import {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  TABLE_NAME,
  DECISIONS_TABLE_NAME,
  region,
  docClient,
  getCorsHeaders,
  checkRateLimitDynamo,
  clearRateLimitKey,
  parseJsonBody,
} from '../shared/runtime';
import {
  StaffAccount,
  getSchoolMetadata,
  canonicalizeSchoolId,
  SEEDED_DEMO_ACCOUNTS,
  isSafeTestEnvironment,
  hashPassword,
  verifyPassword,
  createSignedJwt,
} from '../shared/auth';

/**
 * GET /health — Unauthenticated public status check.
 */
export function handleHealth(event: APIGatewayProxyEvent): APIGatewayProxyResult {
  return {
    statusCode: 200,
    headers: {
      ...getCorsHeaders(event),
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      status: 'ok',
      service: 'AirSafe-API',
      environment: process.env.ENVIRONMENT || 'dev',
      timestamp: new Date().toISOString(),
      version: '1.2.0',
    }),
  };
}

/**
 * GET /policies/current or /policy/current — Public Policy Viewer (F-15).
 */
export function handleGetCurrentPolicy(event: APIGatewayProxyEvent): APIGatewayProxyResult {
  const activePolicy = getActivePolicyConfig();
  return {
    statusCode: 200,
    headers: {
      ...getCorsHeaders(event),
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      version: activePolicy.version || 'v1.3',
      name: activePolicy.name || 'Model School Outdoor Activity Policy',
      effectiveDate: activePolicy.effectiveDate || '2026-11-01',
      authority: activePolicy.authority || 'AirSafe Schools Environmental Safety Protocol',
      policy_url: '/policies/current',
      active_decisions_link: '/schools/{schoolId}/decision',
      governed_decisions: [
        { decision: 'PROCEED', status: 'GREEN', nameBn: 'নিরাপদ', nameEn: 'Safe', rule_id: 'RULE-1' },
        { decision: 'PROCEED_WITH_PRECAUTIONS', status: 'YELLOW', nameBn: 'সতর্কতা', nameEn: 'Precautions', rule_id: 'RULE-1' },
        { decision: 'MODIFY', status: 'ORANGE', nameBn: 'সংশোধিত কার্যক্রম', nameEn: 'Modify Activity', rule_id: 'RULE-2' },
        { decision: 'MOVE_INDOORS', status: 'RED', nameBn: 'ভেতরে নেওয়া', nameEn: 'Move Indoors', rule_id: 'RULE-2' },
        { decision: 'UNKNOWN', status: 'UNKNOWN', nameBn: 'অজ্ঞাত / তথ্য পাওয়া যায়নি', nameEn: 'Fail-Closed Unknown', rule_id: 'RULE-4' },
      ],
      active_schools: [
        { school_id: 'school-dhaka-001', name_bn: 'ঢাকা মডেল স্কুল', name_en: 'Dhaka Model School', decision_url: '/schools/school-dhaka-001/decision' },
        { school_id: 'school-chattogram-001', name_bn: 'চট্টগ্রাম কলেজিয়েট স্কুল', name_en: 'Chattogram Collegiate School', decision_url: '/schools/school-chattogram-001/decision' },
        { school_id: 'school-rajshahi-001', name_bn: 'রাজশাহী মডেল স্কুল', name_en: 'Rajshahi Model School', decision_url: '/schools/school-rajshahi-001/decision' },
      ],
      rules: [
        { id: 'RULE-1', titleBn: 'তাপ ও বায়ু থ্রেশহোল্ড', titleEn: 'Heat & AQI Thresholds', description: 'Evaluates perceived Heat Index and AQI bands against activity intensity.' },
        { id: 'RULE-2', titleBn: 'কার্যক্রমের তীব্রতা মডিফায়ার', titleEn: 'Activity Intensity Modifiers', description: 'Vigorous activities (PE, running, football) face earlier caps and mandatory indoor relocation.' },
        { id: 'RULE-3', titleBn: 'শ্বাসকষ্ট ও সংবেদনশীল শিক্ষার্থীদের সতর্কতা', titleEn: 'Respiratory Vulnerability Step-Up', description: 'Students with asthma or respiratory conditions trigger an automatic 1-tier safety step-up.' },
        { id: 'RULE-4', titleBn: 'ডেটা ফ্রেশনেস ও পুরোনো ডেটা ফ্লোর (৯০ মিনিট)', titleEn: 'Data Freshness & 90-min Stale Floor', description: 'Readings older than 90 minutes or modeled predictions are capped at Proceed with Precautions.' },
        { id: 'RULE-5', titleBn: 'সতর্কবার্তা ট্রিগার ও নীরব সময় (২১:০০-০৬:০০)', titleEn: 'Alert Triggers & Quiet Hours', description: 'Heads-up FCM alerts dispatched on status deterioration; quiet hours enforced 9 PM to 6 AM.' },
        { id: 'RULE-6', titleBn: 'কোঅর্ডিনেটর ওভাররাইড নিয়ম (অডিট ও জবাবদিহিতা)', titleEn: 'Coordinator Override Governance', description: 'Authorized coordinators can record overrides with mandatory written rationale and immutable audit trail persistence (S4 / ADR-014).' },
      ],
      aqiBands: activePolicy.aqiBands,
      heatBands: activePolicy.heatBands,
    }),
  };
}

export const DISTRICTS_LOOKUP_PK = 'DISTRICTS#LATEST';

function decodeDistrictCursor(rawCursor?: string): { school_id: string; timestamp: string } | null {
  if (!rawCursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8'));
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      parsed.school_id === DISTRICTS_LOOKUP_PK &&
      typeof parsed.timestamp === 'string' &&
      parsed.timestamp.startsWith('DISTRICT#')
    ) {
      return { school_id: parsed.school_id, timestamp: parsed.timestamp };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * GET /districts or /districts/public — 64 District Headquarters Public Feed (F-20, P3-06).
 * Queries the dedicated `DISTRICTS#LATEST` lookup partition with cursor pagination (zero Scan).
 */
export async function handleGetDistricts(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  try {
    const q = event.queryStringParameters || {};
    const rawLimit = q.limit;
    let limit = 64;
    if (rawLimit !== undefined && rawLimit !== '') {
      const parsedLimit = Number(rawLimit);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
        return {
          statusCode: 400,
          headers: getCorsHeaders(event),
          body: JSON.stringify({ error: 'Invalid query parameter: limit must be an integer between 1 and 100.' }),
        };
      }
      limit = parsedLimit;
    }

    const rawCursor = q.nextToken || q.next_token || q.cursor;
    let exclusiveStartKey: { school_id: string; timestamp: string } | undefined;
    if (rawCursor !== undefined && rawCursor !== '') {
      const decoded = decodeDistrictCursor(String(rawCursor).trim());
      if (!decoded) {
        return {
          statusCode: 400,
          headers: getCorsHeaders(event),
          body: JSON.stringify({ error: 'Invalid pagination cursor.' }),
        };
      }
      exclusiveStartKey = decoded;
    }

    const queryRes: any = await docClient.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'school_id = :pk',
        ExpressionAttributeValues: {
          ':pk': DISTRICTS_LOOKUP_PK,
        },
        Limit: limit,
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      })
    );

    const items = (queryRes?.Items || []).map((item: any) =>
      item?.original_school_id
        ? { ...item, school_id: item.original_school_id }
        : item
    );

    const nextToken = queryRes?.LastEvaluatedKey
      ? Buffer.from(JSON.stringify(queryRes.LastEvaluatedKey), 'utf8').toString('base64url')
      : null;

    return {
      statusCode: 200,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        totalDistricts: items.length,
        districts: items,
        limit,
        hasMore: Boolean(nextToken),
        nextToken,
        next_token: nextToken,
      }),
    };
  } catch (_distErr) {
    return {
      statusCode: 500,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Failed to retrieve district public feeds' }),
    };
  }
}

export const STAFF_ACTIVITY_INDEX_NAME = 'activity-id-index';

function toStaffAccount(item: any): StaffAccount {
  const canonicalSchoolId = canonicalizeSchoolId(item.school_id);
  const meta = getSchoolMetadata(canonicalSchoolId);
  return {
    email: item.email,
    passwordHash: item.password_hash || item.passwordHash,
    role: item.role,
    schoolId: canonicalSchoolId,
    nameBn: item.name_bn || (item.role === 'COORDINATOR' ? 'স্কুল কোঅর্ডিনেটর' : 'সহকারী শিক্ষক'),
    nameEn: item.name_en || (item.role === 'COORDINATOR' ? 'School Coordinator' : 'Assistant Teacher'),
    schoolNameBn: item.school_name_bn || meta.nameBn,
    schoolNameEn: item.school_name_en || meta.nameEn,
  };
}

async function healStaffLookup(email: string, schoolId: string): Promise<void> {
  await docClient
    .send(
      new PutCommand({
        TableName: DECISIONS_TABLE_NAME,
        Item: {
          school_id: 'STAFF_LOOKUP',
          activity_id: `EMAIL#${email}`,
          target_school_id: schoolId,
        },
      })
    )
    .catch(() => {});
}

/**
 * POST /auth/login — Invite-only Authentication Endpoint (F-01, S-2, Hard Gate 3, P2-06, P3-07).
 */
export async function handleLogin(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const parsedLogin = parseJsonBody(event);
  if (!parsedLogin.ok) return parsedLogin.response;
  try {
    const body = parsedLogin.data;
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    if (!email || !emailRegex.test(email) || !password || password.length < 8 || password.length > 128) {
      return {
        statusCode: 400,
        headers: getCorsHeaders(event),
        body: JSON.stringify({
          error: 'Validation error: A valid email address and password (8-128 chars) are required.',
        }),
      };
    }

    const isEvalBypass = isSafeTestEnvironment() && process.env.AIRSAFE_EVAL_MODE === 'true';
    const loginLimit = 5;
    const rateLimitKey = `login:${email}`;
    const isAllowed = isEvalBypass ? true : await checkRateLimitDynamo(rateLimitKey, loginLimit);
    if (!isAllowed) {
      return {
        statusCode: 429,
        headers: getCorsHeaders(event),
        body: JSON.stringify({
          error: 'Too Many Requests: Login rate limit exceeded. Please wait 15 minutes before retrying.',
        }),
      };
    }

    let staff: StaffAccount | null = null;
    try {
      // Step 1: O(1) fast-path via dedicated STAFF_LOOKUP partition + point GetCommand
      const lookupRes = await docClient
        .send(
          new GetCommand({
            TableName: DECISIONS_TABLE_NAME,
            Key: { school_id: 'STAFF_LOOKUP', activity_id: `EMAIL#${email}` },
          })
        )
        .catch(() => ({ Item: undefined }));

      const targetSchoolId: string | undefined = lookupRes.Item?.target_school_id;

      if (targetSchoolId) {
        const staffGet = await docClient
          .send(
            new GetCommand({
              TableName: DECISIONS_TABLE_NAME,
              Key: { school_id: targetSchoolId, activity_id: `STAFF#${email}` },
            })
          )
          .catch(() => ({ Item: undefined }));

        if (staffGet.Item) {
          staff = toStaffAccount(staffGet.Item);
        }
      }

      // Step 2 (P3-07): Query inverted GSI `activity-id-index` by STAFF#<email> instead of Full Table Scan
      if (!staff) {
        const gsiRes: any = await docClient
          .send(
            new QueryCommand({
              TableName: DECISIONS_TABLE_NAME,
              IndexName: STAFF_ACTIVITY_INDEX_NAME,
              KeyConditionExpression: 'activity_id = :actId',
              ExpressionAttributeValues: {
                ':actId': `STAFF#${email}`,
              },
              Limit: 1,
            })
          )
          .catch(() => ({ Items: [] }));

        if (gsiRes?.Items && gsiRes.Items.length > 0) {
          staff = toStaffAccount(gsiRes.Items[0]);
          void healStaffLookup(email, staff.schoolId);
        }
      }

      // Step 3: Bounded pilot-school GetCommand lookup for offline mocks where GSI is not stubbed (zero Scan)
      if (!staff) {
        const KNOWN_PILOT_SCHOOLS = [
          'school-dhaka-001',
          'school-dhaka-002',
          'school-chattogram-001',
          'school-chittagong-002',
          'school-rajshahi-001',
          'school-raj-003',
          'school-khulna-001',
        ];

        const directLookups = await Promise.all(
          KNOWN_PILOT_SCHOOLS.map((sid) =>
            docClient
              .send(
                new GetCommand({
                  TableName: DECISIONS_TABLE_NAME,
                  Key: { school_id: sid, activity_id: `STAFF#${email}` },
                })
              )
              .catch(() => ({ Item: undefined }))
          )
        );

        const matched = directLookups.find((r) => r.Item);
        if (matched?.Item) {
          staff = toStaffAccount(matched.Item);
          void healStaffLookup(email, staff.schoolId);
        }
      }

      if (!staff && isSafeTestEnvironment() && SEEDED_DEMO_ACCOUNTS[email] && process.env.AIRSAFE_TEST_PASSWORD) {
        const seeded = SEEDED_DEMO_ACCOUNTS[email];
        staff = {
          email: seeded.email,
          passwordHash: hashPassword(process.env.AIRSAFE_TEST_PASSWORD),
          role: seeded.role,
          schoolId: seeded.schoolId,
          nameBn: seeded.nameBn,
          nameEn: seeded.nameEn,
          schoolNameBn: seeded.schoolNameBn,
          schoolNameEn: seeded.schoolNameEn,
        };
      }
    } catch (dbErr) {
      console.error('Error fetching staff from DynamoDB:', dbErr);
    }

    if (!staff) {
      return {
        statusCode: 401,
        headers: getCorsHeaders(event),
        body: JSON.stringify({
          error: 'Invalid credentials or uninvited account. Self sign-up is disabled per Policy S-2.',
        }),
      };
    }

    let token: string | undefined;
    const userPoolId = process.env.USER_POOL_ID;
    const userPoolClientId = process.env.USER_POOL_CLIENT_ID;

    if (userPoolId && userPoolClientId) {
      try {
        const { CognitoIdentityProviderClient, AdminInitiateAuthCommand } = await import(
          '@aws-sdk/client-cognito-identity-provider'
        );
        const cognitoClient = new CognitoIdentityProviderClient({ region });
        const authRes = await cognitoClient.send(
          new AdminInitiateAuthCommand({
            UserPoolId: userPoolId,
            ClientId: userPoolClientId,
            AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
            AuthParameters: {
              USERNAME: email,
              PASSWORD: password,
            },
          })
        );
        if (authRes.AuthenticationResult?.IdToken) {
          token = authRes.AuthenticationResult.IdToken;
        } else {
          return {
            statusCode: 401,
            headers: getCorsHeaders(event),
            body: JSON.stringify({
              error: 'Authentication failed: No valid token returned by Cognito User Pool (Policy S-2 / F-01).',
            }),
          };
        }
      } catch (cognitoAuthErr: any) {
        console.error('[Cognito Auth Error]: AdminInitiateAuth rejected credentials:', cognitoAuthErr?.message);
        return {
          statusCode: 401,
          headers: getCorsHeaders(event),
          body: JSON.stringify({
            error: 'Invalid credentials. Authentication failed via Cognito User Pool (Policy S-2 / F-01).',
          }),
        };
      }
    } else {
      const isPasswordValid = Boolean(password && verifyPassword(password, staff.passwordHash));
      if (!isPasswordValid) {
        return {
          statusCode: 401,
          headers: getCorsHeaders(event),
          body: JSON.stringify({
            error: 'Invalid credentials or uninvited account. Self sign-up is disabled per Policy S-2.',
          }),
        };
      }

      token = createSignedJwt({
        email: staff.email,
        school_id: staff.schoolId,
        role: staff.role,
        name_bn: staff.nameBn,
        name_en: staff.nameEn,
        school_name_bn: staff.schoolNameBn,
        school_name_en: staff.schoolNameEn,
      });
    }

    clearRateLimitKey(rateLimitKey);
    await docClient
      .send(
        new DeleteCommand({
          TableName: DECISIONS_TABLE_NAME,
          Key: { school_id: 'RATELIMIT#LOGIN', activity_id: rateLimitKey },
        })
      )
      .catch(async () => {
        await docClient
          .send(
            new PutCommand({
              TableName: DECISIONS_TABLE_NAME,
              Item: {
                school_id: 'RATELIMIT#LOGIN',
                activity_id: rateLimitKey,
                count: 0,
                ttl: Math.floor((Date.now() + 60_000) / 1000),
              },
            })
          )
          .catch(() => {});
      });

    return {
      statusCode: 200,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        token,
        user: {
          email: staff.email,
          role: staff.role,
          school_id: staff.schoolId,
          name_bn: staff.nameBn,
          name_en: staff.nameEn,
          school_name_bn: staff.schoolNameBn,
          school_name_en: staff.schoolNameEn,
        },
      }),
    };
  } catch {
    return {
      statusCode: 400,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Malformed login request body' }),
    };
  }
}

/**
 * POST /schools/{schoolId}/notifications/token (P2-22 — Register/Refresh FCM Device Token).
 */
export async function handleRegisterPushToken(
  event: APIGatewayProxyEvent,
  schoolId: string,
  userEmail: string
): Promise<APIGatewayProxyResult> {
  let body: any;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return {
      statusCode: 400,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Invalid JSON request body for push token registration' }),
    };
  }

  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  const platform = typeof body?.platform === 'string' && body.platform.trim() ? body.platform.trim() : 'android';
  const deviceId = typeof body?.device_id === 'string' && body.device_id.trim() ? body.device_id.trim() : 'primary';

  if (token.length < 10) {
    return {
      statusCode: 400,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Validation failed: Valid FCM token (>= 10 characters) is required' }),
    };
  }

  const nowIso = new Date().toISOString();
  try {
    await docClient.send(
      new PutCommand({
        TableName: DECISIONS_TABLE_NAME,
        Item: {
          school_id: schoolId,
          activity_id: `PUSH_TOKEN#${userEmail.toLowerCase()}#${deviceId}`,
          token,
          platform,
          user_email: userEmail.toLowerCase(),
          updated_at: nowIso,
        },
      })
    );
    return {
      statusCode: 200,
      headers: getCorsHeaders(event),
      body: JSON.stringify({
        status: 'REGISTERED',
        school_id: schoolId,
        device_id: deviceId,
        platform,
        updated_at: nowIso,
      }),
    };
  } catch (err: any) {
    console.error('[FCM Token Error] Failed to store push token:', err);
    return {
      statusCode: 503,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Service Unavailable: Could not persist push notification token' }),
    };
  }
}
