import * as crypto from 'crypto';
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  DECISIONS_TABLE_NAME,
  region,
  docClient,
  getCorsHeaders,
  parseJsonBody,
} from '../shared/runtime';
import { AuthContext, hashPassword } from '../shared/auth';

/**
 * POST /schools/{schoolId}/staff/invite (F-12 — Coordinator Only).
 */
export async function handleInviteStaff(
  event: APIGatewayProxyEvent,
  auth: AuthContext
): Promise<APIGatewayProxyResult> {
  if (auth.role !== 'COORDINATOR' && auth.role !== 'PLATFORM_ADMIN') {
    return {
      statusCode: 403,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Forbidden: Only coordinators can invite staff (Hard Gate 3 / F-12)' }),
    };
  }
  const parsedInvite = parseJsonBody(event);
  if (!parsedInvite.ok) return parsedInvite.response;
  const body = parsedInvite.data;
  const inviteEmail = String(body.email || '').trim().toLowerCase();
  const schoolId = auth.schoolId;
  const inviteRole = 'TEACHER';

  const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
  if (!inviteEmail || !emailRegex.test(inviteEmail)) {
    return {
      statusCode: 400,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Valid school email is required' }),
    };
  }

  const userPoolId = process.env.USER_POOL_ID;
  if (userPoolId) {
    try {
      const { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminAddUserToGroupCommand } = await import(
        '@aws-sdk/client-cognito-identity-provider'
      );
      const cognitoClient = new CognitoIdentityProviderClient({ region });
      await cognitoClient.send(
        new AdminCreateUserCommand({
          UserPoolId: userPoolId,
          Username: inviteEmail,
          UserAttributes: [
            { Name: 'email', Value: inviteEmail },
            { Name: 'email_verified', Value: 'true' },
            { Name: 'custom:school_id', Value: schoolId },
          ],
          DesiredDeliveryMediums: ['EMAIL'],
        })
      );
      await cognitoClient.send(
        new AdminAddUserToGroupCommand({
          UserPoolId: userPoolId,
          Username: inviteEmail,
          GroupName: 'teacher',
        })
      );
    } catch (cognitoErr: any) {
      console.error('Cognito AdminCreateUser error:', cognitoErr);
    }
  }

  const initialPassword = `AirSafe#${crypto.randomBytes(6).toString('base64url')}!`;
  const staffItem = {
    school_id: schoolId,
    activity_id: `STAFF#${inviteEmail}`,
    email: inviteEmail,
    role: inviteRole,
    password_hash: hashPassword(initialPassword),
    invited_by: auth.email,
    invited_at: new Date().toISOString(),
  };
  await docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: staffItem }));
  await docClient.send(
    new PutCommand({
      TableName: DECISIONS_TABLE_NAME,
      Item: {
        school_id: 'STAFF_LOOKUP',
        activity_id: `EMAIL#${inviteEmail}`,
        target_school_id: schoolId,
      },
    })
  );
  const sanitizedStaff = {
    school_id: staffItem.school_id,
    email: staffItem.email,
    role: staffItem.role,
    invited_by: staffItem.invited_by,
    invited_at: staffItem.invited_at,
  };
  return {
    statusCode: 200,
    headers: getCorsHeaders(event),
    body: JSON.stringify({
      status: 'INVITED',
      staff: sanitizedStaff,
      instructions: 'Invitation sent via email with temporary credentials from Cognito (Policy S-2).',
    }),
  };
}

/**
 * GET /schools/{schoolId}/staff — Retrieve school staff list.
 */
export async function handleGetStaff(
  event: APIGatewayProxyEvent,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  try {
    const staffRes = await docClient.send(
      new QueryCommand({
        TableName: DECISIONS_TABLE_NAME,
        KeyConditionExpression: 'school_id = :sid AND begins_with(activity_id, :prefix)',
        ExpressionAttributeValues: {
          ':sid': schoolId,
          ':prefix': 'STAFF#',
        },
      })
    );
    const staff = (staffRes.Items || []).map((item: any) => ({
      email: item.email,
      roleBn: item.role === 'COORDINATOR' ? 'কোঅর্ডিনেটর' : 'শিক্ষক',
      roleEn: item.role === 'COORDINATOR' ? 'Coordinator' : 'Teacher',
    }));
    return {
      statusCode: 200,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ staff }),
    };
  } catch {
    return {
      statusCode: 200,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ staff: [] }),
    };
  }
}
