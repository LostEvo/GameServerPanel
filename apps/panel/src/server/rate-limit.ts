import "server-only";
import { redis } from "./redis";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Fester Zeitraum pro Schlüssel (Redis INCR + EXPIRE).
 * Ist Redis nicht erreichbar, wird nicht blockiert: Ein Ausfall soll niemanden aussperren, er erscheint im Systemstatus.
 */
export async function rateLimit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
  const redisKey = `ratelimit:${key}`;
  try {
    const client = redis();
    const results = await client
      .multi()
      .incr(redisKey)
      .expire(redisKey, windowSeconds, "NX")
      .ttl(redisKey)
      .exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    const ttl = Number(results?.[2]?.[1] ?? windowSeconds);
    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds: ttl > 0 ? ttl : windowSeconds,
    };
  } catch (error) {
    console.error("Rate-Limit nicht prüfbar (Redis)", error);
    return { allowed: true, remaining: limit, retryAfterSeconds: 0 };
  }
}

export async function resetRateLimit(key: string): Promise<void> {
  try {
    await redis().del(`ratelimit:${key}`);
  } catch (error) {
    console.error("Rate-Limit konnte nicht zurückgesetzt werden (Redis)", error);
  }
}
