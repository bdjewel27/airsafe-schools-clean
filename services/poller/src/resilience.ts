export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
  operationName?: string;
  shouldRetry?: (err: unknown, attempt: number) => boolean;
}

/**
 * Bounded exponential-backoff retry helper for external HTTP & DynamoDB calls (P2-09).
 */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const maxRetries = Math.max(0, options.retries ?? 2);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 150);
  const opName = options.operationName || 'PollerOperation';

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      const canRetry = attempt < maxRetries && (options.shouldRetry ? options.shouldRetry(err, attempt) : true);
      if (!canRetry) {
        throw err;
      }
      const delayMs = baseDelayMs * Math.pow(2, attempt);
      console.warn(
        `[Retry Policy] ${opName} attempt #${attempt + 1} failed (${(err as any)?.message || err}); retrying in ${delayMs}ms...`
      );
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

/**
 * Recursively replaces non-finite numbers (NaN, Infinity, -Infinity) with null
 * so AWS SDK DynamoDB DocumentClient marshalling never throws "Special numeric value NaN is not allowed" (P2-09).
 */
export function sanitizeDynamoValue<T>(value: T): T {
  if (typeof value === 'number') {
    return (Number.isFinite(value) ? value : null) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDynamoValue(item)) as unknown as T;
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      out[k] = sanitizeDynamoValue(v);
    }
    return out as T;
  }
  return value;
}
