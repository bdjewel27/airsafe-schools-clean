import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';

export interface UserQuotaResult {
  allowed: boolean;
  currentCount: number;
  limit: number;
  role: string;
  retryAfterSeconds: number;
  resetEpoch: number;
}

export function getUserDailyQuotaLimit(role: string): number {
  const normalized = (role || '').toUpperCase();
  if (normalized === 'COORDINATOR' || normalized === 'PLATFORM_ADMIN' || normalized === 'ADMIN') {
    return 100;
  }
  return 30;
}

/**
 * Atomic per-user daily quota counter stored in DynamoDB Decisions table with 48h TTL.
 */
export async function checkAndIncrementUserDailyQuota(params: {
  docClient?: DynamoDBDocumentClient;
  tableName?: string;
  schoolId: string;
  userEmail: string;
  userRole: string;
  dateStr?: string;
}): Promise<UserQuotaResult> {
  const { docClient, tableName = 'AirSafe-Decisions-dev', schoolId, userEmail, userRole } = params;
  const limit = getUserDailyQuotaLimit(userRole);

  const now = new Date();
  const dateStr = params.dateStr || now.toISOString().slice(0, 10);
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  const retryAfterSeconds = Math.max(1, Math.ceil((midnight.getTime() - now.getTime()) / 1000));
  const resetEpoch = Math.floor(midnight.getTime() / 1000);
  const ttlEpoch = Math.floor(now.getTime() / 1000) + 86400 * 2;

  const userKey = (userEmail || 'unknown-user').toLowerCase().trim();
  const quotaActivityId = `QUOTA#${userKey}#${dateStr}`;

  let currentCount = 1;

  if (docClient && typeof docClient.send === 'function') {
    try {
      const updateCmd = new UpdateCommand({
        TableName: tableName,
        Key: {
          school_id: schoolId,
          activity_id: quotaActivityId,
        },
        UpdateExpression: 'ADD #cnt :inc SET #role = :role, #email = :email, #ttl = :ttl, #updated = :now',
        ExpressionAttributeNames: {
          '#cnt': 'request_count',
          '#role': 'user_role',
          '#email': 'user_email',
          '#ttl': 'ttl',
          '#updated': 'updated_at',
        },
        ExpressionAttributeValues: {
          ':inc': 1,
          ':role': userRole,
          ':email': userEmail,
          ':ttl': ttlEpoch,
          ':now': now.toISOString(),
        },
        ReturnValues: 'ALL_NEW',
      });

      const res = await docClient.send(updateCmd);
      if (res && res.Attributes && typeof res.Attributes.request_count === 'number') {
        currentCount = res.Attributes.request_count;
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(`[Quota Warning] Failed to increment DynamoDB quota counter: ${errMsg}. Failing open to count=1.`);
      currentCount = 1;
    }
  }

  const allowed = currentCount <= limit;
  return {
    allowed,
    currentCount,
    limit,
    role: userRole,
    retryAfterSeconds,
    resetEpoch,
  };
}
