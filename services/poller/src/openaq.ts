/**
 * OpenAQ v3 Client
 */

import { STALE_READING_THRESHOLD_MINUTES } from '@airsafe/policy';
import { withRetry } from './resilience';

export interface OpenAQReading {
  sensorId: string;
  locationId: number;
  locationName: string;
  pm25: number;
  timestamp: string;
  isModeled: boolean;
  ageMinutes?: number | null;
  isStale?: boolean;
  status?: 'VALID' | 'STALE' | 'INVALID';
}

export interface OpenAQFreshnessEvaluation {
  status: 'VALID' | 'STALE' | 'INVALID';
  isStale: boolean;
  ageMinutes: number | null;
  reason: string | null;
}

/**
 * Evaluates the validity and age of an OpenAQ reading against Policy Section 4 (90 min freshness cap).
 */
export function evaluateOpenAQReadingFreshness(
  reading: Pick<OpenAQReading, 'pm25' | 'timestamp'>,
  referenceTimeMs: number = Date.now(),
  maxAgeMinutes: number = STALE_READING_THRESHOLD_MINUTES
): OpenAQFreshnessEvaluation {
  if (
    typeof reading.pm25 !== 'number' ||
    !Number.isFinite(reading.pm25) ||
    reading.pm25 < 0 ||
    reading.pm25 > 1000
  ) {
    return { status: 'INVALID', isStale: true, ageMinutes: null, reason: 'Invalid or out-of-range OpenAQ PM2.5' };
  }

  const parsedMs = reading.timestamp ? Date.parse(reading.timestamp) : NaN;
  if (!Number.isFinite(parsedMs)) {
    return { status: 'INVALID', isStale: true, ageMinutes: null, reason: 'Missing or invalid OpenAQ timestamp' };
  }

  const rawAgeMinutes = Math.floor((referenceTimeMs - parsedMs) / 60000);
  if (rawAgeMinutes < -5) {
    return {
      status: 'INVALID',
      isStale: true,
      ageMinutes: rawAgeMinutes,
      reason: 'OpenAQ timestamp is significantly in the future',
    };
  }

  const ageMinutes = Math.max(0, rawAgeMinutes);
  if (ageMinutes > maxAgeMinutes) {
    return {
      status: 'STALE',
      isStale: true,
      ageMinutes,
      reason: `OpenAQ reading is stale (${ageMinutes}m old > ${maxAgeMinutes}m limit)`,
    };
  }

  return { status: 'VALID', isStale: false, ageMinutes, reason: null };
}

export async function fetchOpenAQReadings(
  apiKey: string,
  coordinates: { latitude: number; longitude: number; radiusKm?: number; maxAgeMinutes?: number; timeoutMs?: number; retries?: number; retryDelayMs?: number }
): Promise<OpenAQReading[]> {
  const timeoutMs = coordinates.timeoutMs ?? 5000;
  const retries = coordinates.retries ?? 1;
  const retryDelayMs = coordinates.retryDelayMs ?? (process.env.JEST_WORKER_ID ? 5 : 200);

  try {
    const radius = (coordinates.radiusKm || 25) * 1000; // in meters
    const maxAgeMinutes = coordinates.maxAgeMinutes ?? STALE_READING_THRESHOLD_MINUTES;
    const url = `https://api.openaq.org/v3/locations?coordinates=${coordinates.latitude},${coordinates.longitude}&radius=${radius}&limit=5`;

    const response = await withRetry(
      async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetch(url, {
            method: 'GET',
            headers: {
              'X-API-Key': apiKey,
              'Accept': 'application/json',
            },
            signal: controller.signal,
          });
          if (res.status >= 500) {
            throw new Error(`OpenAQ HTTP ${res.status}: ${res.statusText}`);
          }
          return res;
        } finally {
          clearTimeout(timer);
        }
      },
      {
        retries,
        baseDelayMs: retryDelayMs,
        operationName: `OpenAQ(${coordinates.latitude},${coordinates.longitude})`,
        shouldRetry: (err: any) => err?.name !== 'AbortError',
      }
    );

    if (!response.ok) {
      console.warn(`OpenAQ API responded with status ${response.status}: ${response.statusText}`);
      return [];
    }

    const data = await response.json();
    const results: OpenAQReading[] = [];
    const nowMs = Date.now();

    if (data && Array.isArray(data.results)) {
      for (const loc of data.results) {
        // Look for PM2.5 sensors
        if (loc.sensors && Array.isArray(loc.sensors)) {
          const pm25Sensor = loc.sensors.find((s: any) => s.parameter?.name === 'pm25');
          if (pm25Sensor && pm25Sensor.latest) {
            const rawVal = pm25Sensor.latest.value;
            const rawTs = pm25Sensor.latest.datetime;
            const freshness = evaluateOpenAQReadingFreshness(
              { pm25: rawVal, timestamp: rawTs },
              nowMs,
              maxAgeMinutes
            );
            if (typeof rawVal !== 'number' || !Number.isFinite(rawVal) || rawVal < 0 || rawVal > 1000) {
              continue;
            }
            results.push({
              sensorId: `openaq-${pm25Sensor.id}`,
              locationId: loc.id,
              locationName: loc.name || 'Unknown Station',
              pm25: rawVal,
              timestamp: rawTs,
              isModeled: false, // OpenAQ stations are measured
              ageMinutes: freshness.ageMinutes,
              isStale: freshness.isStale,
              status: freshness.status,
            });
          }
        }
      }
    }

    // Prioritize fresh valid readings first, then newest observed timestamp
    results.sort((a, b) => {
      if (Boolean(a.isStale) !== Boolean(b.isStale)) {
        return a.isStale ? 1 : -1;
      }
      const tsA = Date.parse(a.timestamp || '') || 0;
      const tsB = Date.parse(b.timestamp || '') || 0;
      return tsB - tsA;
    });

    return results;
  } catch (error) {
    console.error('Error fetching OpenAQ readings:', error);
    return [];
  }
}
