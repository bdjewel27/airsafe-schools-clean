import * as crypto from 'crypto';
import { APIGatewayProxyEvent, getJwtSecret, getMcpJwtSecret } from './runtime';

export interface AuthContext {
  email: string;
  schoolId: string;
  role: 'TEACHER' | 'COORDINATOR' | 'PLATFORM_ADMIN';
  nameBn: string;
  nameEn: string;
  schoolNameBn: string;
  schoolNameEn: string;
}

export interface StaffAccount {
  email: string;
  passwordHash?: string;
  role: 'TEACHER' | 'COORDINATOR' | 'PLATFORM_ADMIN';
  schoolId: string;
  nameBn: string;
  nameEn: string;
  schoolNameBn: string;
  schoolNameEn: string;
}

export const LEGACY_SCHOOL_ID_ALIASES: Record<string, string> = {
  'school-ctg-002': 'school-chattogram-001',
};

export function canonicalizeSchoolId(schoolId: string): string {
  const trimmed = String(schoolId || '').trim();
  return LEGACY_SCHOOL_ID_ALIASES[trimmed] || trimmed;
}

export const SCHOOL_METADATA: Record<string, { nameEn: string; nameBn: string }> = {
  'school-dhaka-001': { nameEn: 'Dhaka Model School', nameBn: 'ঢাকা মডেল স্কুল' },
  'school-dhaka-002': { nameEn: 'Dhaka Model School Branch 2', nameBn: 'ঢাকা মডেল স্কুল শাখা ২' },
  'school-chattogram-001': { nameEn: 'Chittagong Hills School', nameBn: 'চট্টগ্রাম হিলস স্কুল' },
  'school-chittagong-002': { nameEn: 'Chittagong High School', nameBn: 'চট্টগ্রাম হাই স্কুল' },
  'school-rajshahi-001': { nameEn: 'Rajshahi Padma School', nameBn: 'রাজশাহী পদ্মা স্কুল' },
  'school-raj-003': { nameEn: 'Rajshahi Padma School', nameBn: 'রাজশাহী পদ্মা স্কুল' },
};

export function getSchoolMetadata(schoolId: string): { nameEn: string; nameBn: string } {
  const canonical = canonicalizeSchoolId(schoolId);
  return SCHOOL_METADATA[canonical] || { nameBn: 'ঢাকা মডেল স্কুল', nameEn: 'Dhaka Model School' };
}

export const SEEDED_DEMO_ACCOUNTS: Record<
  string,
  {
    email: string;
    role: 'TEACHER' | 'COORDINATOR';
    schoolId: string;
    nameBn: string;
    nameEn: string;
    schoolNameBn: string;
    schoolNameEn: string;
  }
> = {
  'reviewer-test@airsafe.internal': {
    email: 'reviewer-test@airsafe.internal',
    role: 'COORDINATOR',
    schoolId: 'school-dhaka-001',
    nameBn: 'রিভিউয়ার পরীক্ষক',
    nameEn: 'Reviewer Test Lead',
    schoolNameBn: 'ঢাকা মডেল স্কুল',
    schoolNameEn: 'Dhaka Model School',
  },
  'rafiq.principal@dms.edu.bd': {
    email: 'rafiq.principal@dms.edu.bd',
    role: 'COORDINATOR',
    schoolId: 'school-dhaka-001',
    nameBn: 'প্রিন্সিপাল রফিকুল ইসলাম',
    nameEn: 'Principal Rafiqul Islam',
    schoolNameBn: 'ঢাকা মডেল স্কুল',
    schoolNameEn: 'Dhaka Model School',
  },
  'fatema.teacher@dms.edu.bd': {
    email: 'fatema.teacher@dms.edu.bd',
    role: 'TEACHER',
    schoolId: 'school-dhaka-001',
    nameBn: 'সহকারী শিক্ষক ফাতিমা',
    nameEn: 'Assistant Teacher Fatema',
    schoolNameBn: 'ঢাকা মডেল স্কুল',
    schoolNameEn: 'Dhaka Model School',
  },
  'kamal.coordinator@chs.edu.bd': {
    email: 'kamal.coordinator@chs.edu.bd',
    role: 'COORDINATOR',
    schoolId: 'school-chattogram-001',
    nameBn: 'স্কুল কোঅর্ডিনেটর কামাল হোসেন',
    nameEn: 'Coordinator Kamal Hossain',
    schoolNameBn: 'চট্টগ্রাম হিলস স্কুল',
    schoolNameEn: 'Chittagong Hills School',
  },
  'nusrat.teacher@chs.edu.bd': {
    email: 'nusrat.teacher@chs.edu.bd',
    role: 'TEACHER',
    schoolId: 'school-chittagong-002',
    nameBn: 'সহকারী শিক্ষক নুসরাত জাহান',
    nameEn: 'Assistant Teacher Nusrat Jahan',
    schoolNameBn: 'চট্টগ্রাম হাই স্কুল',
    schoolNameEn: 'Chittagong High School',
  },
  'salma.coordinator@rps.edu.bd': {
    email: 'salma.coordinator@rps.edu.bd',
    role: 'COORDINATOR',
    schoolId: 'school-rajshahi-001',
    nameBn: 'স্কুল কোঅর্ডিনেটর সালমা বেগম',
    nameEn: 'Coordinator Salma Begum',
    schoolNameBn: 'রাজশাহী পদ্মা স্কুল',
    schoolNameEn: 'Rajshahi Padma School',
  },
  'tareq.teacher@rps.edu.bd': {
    email: 'tareq.teacher@rps.edu.bd',
    role: 'TEACHER',
    schoolId: 'school-rajshahi-001',
    nameBn: 'সহকারী শিক্ষক তারেক রহমান',
    nameEn: 'Assistant Teacher Tareq Rahman',
    schoolNameBn: 'রাজশাহী পদ্মা স্কুল',
    schoolNameEn: 'Rajshahi Padma School',
  },
};

/**
 * Detect whether the handler is running in an explicitly isolated automated test environment.
 * Always returns false in AWS Lambda or production/staging/dev runtimes (fail-closed).
 */
export function isSafeTestEnvironment(): boolean {
  const isLambdaRuntime = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.AWS_EXECUTION_ENV);
  const nodeEnv = (process.env.NODE_ENV || '').trim().toLowerCase();
  if (isLambdaRuntime || nodeEnv === 'production' || nodeEnv === 'staging' || nodeEnv === 'dev') {
    return false;
  }
  return nodeEnv === 'test';
}

/**
 * Reviewer and test account identifier (P2-06 hardened).
 * Strictly disabled outside verified test environments; never permits wildcard domain matches.
 */
export function isReviewerOrTestAccount(email: string): boolean {
  if (!isSafeTestEnvironment()) {
    return false;
  }
  const normalized = (email || '').trim().toLowerCase();
  return normalized === 'reviewer-test@airsafe.internal';
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, expectedHash?: string): boolean {
  if (!expectedHash || !password) return false;
  // Strict OWASP compliant salted PBKDF2 (salt:hash) with >= 600,000 iterations
  if (expectedHash.includes(':')) {
    const [salt, storedHash] = expectedHash.split(':');
    const hash = crypto.pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex');
    const hBuf = Buffer.from(hash);
    const eBuf = Buffer.from(storedHash);
    return hBuf.length === eBuf.length && crypto.timingSafeEqual(hBuf, eBuf);
  }
  return false;
}

/**
 * Mint strictly scoped, short-lived MCP token for AI Assistant (Hard Gate 2 & MCP hardening)
 */
export function mintMcpTokenForChat(schoolId: string, role: string = 'TEACHER'): string {
  const secret = getMcpJwtSecret();
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    iss: 'airsafe-chat',
    aud: 'airsafe-mcp',
    iat: now,
    exp: now + 300,
    school_id: schoolId,
    role,
  };
  const encHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
  const encPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${encHeader}.${encPayload}`).digest('base64url');
  return `${encHeader}.${encPayload}.${sig}`;
}

export function createSignedJwt(payload: {
  email: string;
  school_id: string;
  role: 'TEACHER' | 'COORDINATOR' | 'PLATFORM_ADMIN';
  name_bn?: string;
  name_en?: string;
  school_name_bn?: string;
  school_name_en?: string;
  exp?: number;
}): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const fullPayload = {
    iss: 'airsafe-auth',
    aud: 'airsafe-mcp',
    exp: payload.exp || Math.floor(Date.now() / 1000) + 3600,
    ...payload,
  };
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto.createHmac('sha256', getJwtSecret()).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

/**
 * Hard Gate 2 & 3: Fail-Closed Cryptographic JWT + Cognito Authorizer Verification
 * Extracts schoolId and role strictly from verified token/authorizer claims.
 */
export function authenticateRequest(event: APIGatewayProxyEvent): AuthContext {
  const authorizerClaims = event.requestContext?.authorizer?.claims;
  if (authorizerClaims && (authorizerClaims['custom:school_id'] || authorizerClaims.school_id)) {
    const schoolId = String(authorizerClaims['custom:school_id'] || authorizerClaims.school_id).trim();
    const groups = String(authorizerClaims['cognito:groups'] || '');
    const role: AuthContext['role'] = groups.includes('coordinator')
      ? 'COORDINATOR'
      : groups.includes('platform-admin')
      ? 'PLATFORM_ADMIN'
      : 'TEACHER';
    const meta = getSchoolMetadata(schoolId);
    return {
      email: String(authorizerClaims.email || 'user@airsafe.edu.bd'),
      schoolId,
      role,
      nameBn: String(authorizerClaims.name_bn || (role === 'COORDINATOR' ? 'স্কুল কোঅর্ডিনেটর' : 'স্কুল শিক্ষক')),
      nameEn: String(authorizerClaims.name_en || (role === 'COORDINATOR' ? 'School Coordinator' : 'School Teacher')),
      schoolNameBn: String(authorizerClaims.school_name_bn || meta.nameBn),
      schoolNameEn: String(authorizerClaims.school_name_en || meta.nameEn),
    };
  }

  const authHeader = event.headers?.Authorization || event.headers?.authorization;
  if (!authHeader) {
    throw { statusCode: 401, message: 'Unauthorized: Missing Authorization Bearer token (Hard Gate 2)' };
  }

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw { statusCode: 401, message: 'Unauthorized: Malformed Authorization header' };
  }

  const token = match[1].trim();
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw { statusCode: 401, message: 'Unauthorized: Invalid JWT structure' };
  }

  const [encodedHeader, encodedPayload, signature] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest('base64url');

  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw { statusCode: 403, message: 'Forbidden: Invalid JWT cryptographic signature (Hard Gate 2)' };
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    throw { statusCode: 401, message: 'Unauthorized: Malformed JWT payload' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw { statusCode: 401, message: 'Unauthorized: Token has expired' };
  }

  const schoolId = payload['custom:school_id'] || payload.school_id;
  if (!schoolId || typeof schoolId !== 'string' || schoolId.trim() === '') {
    throw { statusCode: 403, message: 'Forbidden: Token missing immutable school_id claim (Hard Gate 2)' };
  }

  const rawRole = String(payload['custom:role'] || payload.role || 'TEACHER').toUpperCase();
  const role: AuthContext['role'] =
    rawRole === 'COORDINATOR' ? 'COORDINATOR' : rawRole === 'PLATFORM_ADMIN' ? 'PLATFORM_ADMIN' : 'TEACHER';

  const schoolMeta = getSchoolMetadata(schoolId);

  return {
    email: String(payload.email || 'staff@airsafe.edu.bd'),
    schoolId: schoolId.trim(),
    role,
    nameBn: String(payload.name_bn || (role === 'COORDINATOR' ? 'প্রিন্সিপাল রফিকুল ইসলাম' : 'সহকারী শিক্ষক ফাতিমা')),
    nameEn: String(payload.name_en || (role === 'COORDINATOR' ? 'Principal Rafiqul Islam' : 'Assistant Teacher Fatema')),
    schoolNameBn: String(payload.school_name_bn || schoolMeta.nameBn),
    schoolNameEn: String(payload.school_name_en || schoolMeta.nameEn),
  };
}
