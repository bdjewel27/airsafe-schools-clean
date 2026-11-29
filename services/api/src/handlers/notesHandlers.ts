import { GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { invalidateAssistantCacheForSchool } from '../bedrock';
import {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  DECISIONS_TABLE_NAME,
  docClient,
  getCorsHeaders,
  parseJsonBody,
} from '../shared/runtime';
import { AuthContext } from '../shared/auth';

/**
 * GET /schools/{schoolId}/notes (F-08 — Teacher Context Notes & Sensitive Group Status).
 */
export async function handleGetNotes(
  event: APIGatewayProxyEvent,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  let notesList: any[] = [];
  let activeNote: any = null;

  try {
    const queryRes = await docClient.send(
      new QueryCommand({
        TableName: DECISIONS_TABLE_NAME,
        KeyConditionExpression: 'school_id = :sid AND begins_with(activity_id, :prefix)',
        ExpressionAttributeValues: {
          ':sid': schoolId,
          ':prefix': 'NOTE#',
        },
        ScanIndexForward: false,
      })
    );
    const allItems = queryRes.Items || [];
    const historical = allItems.filter((i: any) => i.activity_id !== 'NOTE#latest');
    activeNote = allItems.find((i: any) => i.activity_id === 'NOTE#latest') || historical[0] || null;
    notesList = historical.length > 0 ? historical : activeNote ? [activeNote] : [];
  } catch (_err) {
    try {
      const noteRes = await docClient.send(
        new GetCommand({
          TableName: DECISIONS_TABLE_NAME,
          Key: { school_id: schoolId, activity_id: 'NOTE#latest' },
        })
      );
      activeNote = noteRes.Item || null;
      notesList = activeNote ? [activeNote] : [];
    } catch (_getErr) {
      activeNote = null;
      notesList = [];
    }
  }

  const formattedNotes = notesList.map((item: any) => ({
    id: item.activity_id,
    activity_id: item.target_activity_id || 'current',
    activityId: item.target_activity_id || 'current',
    activityName: item.target_activity_name || null,
    note: item.note,
    hasRespiratory: Boolean(item.has_respiratory_condition),
    has_respiratory_condition: Boolean(item.has_respiratory_condition),
    author_email: item.author_email,
    timestamp: item.timestamp,
  }));

  const hasResp = formattedNotes.some((n: any) => n.hasRespiratory) || Boolean(activeNote?.has_respiratory_condition);

  return {
    statusCode: 200,
    headers: getCorsHeaders(event),
    body: JSON.stringify({
      schoolId,
      notes: formattedNotes,
      activeNote,
      hasRespiratoryCondition: hasResp,
    }),
  };
}

/**
 * POST /schools/{schoolId}/notes (F-08 — Teacher Activity Notes & Sensitive Group Step-Up).
 */
export async function handleCreateNote(
  event: APIGatewayProxyEvent,
  auth: AuthContext,
  schoolId: string
): Promise<APIGatewayProxyResult> {
  const parsedNotes = parseJsonBody(event);
  if (!parsedNotes.ok) return parsedNotes.response;
  const body = parsedNotes.data;
  const note = String(body.note || '').trim();
  if (!note) {
    return {
      statusCode: 400,
      headers: getCorsHeaders(event),
      body: JSON.stringify({ error: 'Activity note cannot be empty' }),
    };
  }
  const targetActivityId = String(body.activity_id || body.activityId || body.target_activity_id || 'current').trim();
  const targetActivityName = body.activity_name || body.activityName || body.target_activity_name || null;

  const hasRespiratory =
    Boolean(body.has_respiratory_condition) ||
    Boolean(body.hasRespiratoryCondition) ||
    /asthma|respiratory|breathing|cough|wheez|শ্বাসকষ্ট|হাঁপানি|কাশি|আজমা|অ্যাজমা/i.test(note);
  const nowIso = new Date().toISOString();
  const noteItem = {
    school_id: schoolId,
    activity_id: 'NOTE#latest',
    target_activity_id: targetActivityId,
    target_activity_name: targetActivityName,
    note,
    has_respiratory_condition: hasRespiratory,
    author_email: auth.email,
    timestamp: nowIso,
  };
  const noteHistoryItem = {
    school_id: schoolId,
    activity_id: `NOTE#${nowIso}`,
    target_activity_id: targetActivityId,
    target_activity_name: targetActivityName,
    note,
    has_respiratory_condition: hasRespiratory,
    author_email: auth.email,
    timestamp: nowIso,
  };
  await Promise.all([
    docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: noteItem })),
    docClient.send(new PutCommand({ TableName: DECISIONS_TABLE_NAME, Item: noteHistoryItem })),
  ]);
  invalidateAssistantCacheForSchool(schoolId);
  return {
    statusCode: 200,
    headers: getCorsHeaders(event),
    body: JSON.stringify({
      status: 'SAVED',
      note: noteItem,
      activity_id: targetActivityId,
      has_respiratory_condition: hasRespiratory,
      safety_tier_stepped_up: hasRespiratory,
      messageBn: hasRespiratory
        ? 'নোট সংরক্ষিত হয়েছে (শ্বাসকষ্ট সনাক্তকরণ: নিরাপত্তা সীমা ১ ধাপ বাড়ানো হয়েছে)'
        : 'নোট সফলভাবে সংরক্ষিত হয়েছে',
      messageEn: hasRespiratory ? 'Note saved (respiratory condition detected: safety tier stepped up by 1)' : 'Note successfully saved',
    }),
  };
}
