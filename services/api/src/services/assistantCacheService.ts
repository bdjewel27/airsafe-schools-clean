import * as crypto from 'crypto';
import { McpToolCallLog } from '../mcpClient';
import { routeUserQuery } from './chatFormattingService';

export interface AssistantCacheEntry {
  answer: string;
  decision: string | null;
  policyFloorDecision: string | null;
  maxDurationMinutes?: number | null;
  routineIntensity?: string | null;
  currentActivityBn?: string | null;
  currentActivityEn?: string | null;
  citationId: string;
  citationExcerpt: string;
  docId: string;
  suggestedFollowUps?: string[];
  tools_called_count?: number;
  tool_calls?: McpToolCallLog[];
  usedBedrockModel?: string | null;
  isRuleBasedFallback?: boolean;
  answerSourceLabel?: string;
  timestamp: number;
}

const assistantCache = new Map<string, AssistantCacheEntry>();
const CACHE_TTL_MS = 5 * 60 * 1000;

export function getCachedAssistantResponse(
  schoolId: string,
  query: string,
  aqi: number | null,
  heatIndexC: number | null,
  activityKey: string = ''
): AssistantCacheEntry | null {
  const normQuery = (query || '').trim().toLowerCase();
  const queryHash = crypto.createHash('sha256').update(normQuery).digest('hex').substring(0, 16);
  const route = routeUserQuery(normQuery);
  const intent = route.detectedTopic;
  const baseKey = `${schoolId}#${intent}#${queryHash}#${Math.round(aqi ?? 0)}#${Math.round(heatIndexC ?? 0)}`;
  const key = activityKey ? `${baseKey}#${activityKey}` : baseKey;
  const entry = assistantCache.get(key) ?? (activityKey ? assistantCache.get(baseKey) : undefined);
  if (entry && Date.now() - entry.timestamp < CACHE_TTL_MS) {
    return entry;
  }
  return null;
}

export function setCachedAssistantResponse(
  schoolId: string,
  query: string,
  aqi: number | null,
  heatIndexC: number | null,
  entry: Omit<AssistantCacheEntry, 'timestamp'>,
  activityKey: string = ''
): void {
  const normQuery = (query || '').trim().toLowerCase();
  const queryHash = crypto.createHash('sha256').update(normQuery).digest('hex').substring(0, 16);
  const route = routeUserQuery(normQuery);
  const intent = route.detectedTopic;
  const suffix = activityKey ? `#${activityKey}` : '';
  const key = `${schoolId}#${intent}#${queryHash}#${Math.round(aqi ?? 0)}#${Math.round(heatIndexC ?? 0)}${suffix}`;
  assistantCache.set(key, { ...entry, timestamp: Date.now() });
}

export function invalidateAssistantCacheForSchool(schoolId: string): void {
  const prefix = `${schoolId}#`;
  for (const key of assistantCache.keys()) {
    if (key.startsWith(prefix)) {
      assistantCache.delete(key);
    }
  }
}

export function clearAssistantCache(): void {
  assistantCache.clear();
}
