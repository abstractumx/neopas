import type { Queryable } from "../db";
import { AppError } from "../errors";

/** Fixed-window counter stored in Postgres (survives serverless cold starts). */
export async function rateLimit(q: Queryable, key: string, max: number, windowSeconds: number, now: Date = new Date()): Promise<void> {
  const windowStart = new Date(now.getTime() - windowSeconds * 1000).toISOString();
  const rows = await q.query<{ count: number }>(
    `INSERT INTO rate_limits (key, window_start, count) VALUES ($1, $2::timestamptz, 1)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN rate_limits.window_start < $3::timestamptz THEN 1 ELSE rate_limits.count + 1 END,
       window_start = CASE WHEN rate_limits.window_start < $3::timestamptz THEN $2::timestamptz ELSE rate_limits.window_start END
     RETURNING count`,
    [key.slice(0, 200), now.toISOString(), windowStart],
  );
  if (rows[0].count > max) throw new AppError(429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
}
