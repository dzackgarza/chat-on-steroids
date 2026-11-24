/** Calendar arithmetic for an explicitly scheduled, same-chat workstream.
 * Croner calculates times only; the durable workstream and bridge own delivery.
 */
import { Cron } from 'croner';
import { z } from 'zod';

export const CRON_MAX_JOBS = 32;
export const CRON_MAX_MESSAGE_CHARS = 8_000;
export const cronJobSchema = z.object({
  id: z.string().regex(/^cj_[A-Za-z0-9_-]{12}$/),
  /** Changes on every edit, even if the next calendar instant is unchanged. */
  revision: z.string().regex(/^jr_[A-Za-z0-9_-]{11}$/),
  expression: z.string().nullable(),
  timezone: z.string(),
  message: z.string().min(1).max(CRON_MAX_MESSAGE_CHARS),
  nextAt: z.number().int().min(0),
  /** Reserved durably before the corresponding browser command can be queued. */
  pendingAt: z.number().int().min(0).nullable(),
  issuedAt: z.number().int().nonnegative().optional(),
  retryAt: z.number().int().nonnegative().optional(),
  history: z.array(z.object({
    dueAt: z.number(), at: z.number(), conversationId: z.string().nullable(),
    messageId: z.string().optional(),
    outcome: z.enum(['sent', 'failed', 'unconfirmed', 'skipped']), error: z.string().nullable(),
  })).max(128).optional(),
  lastRunAt: z.number().int().min(0).nullable(),
  lastOutcome: z.enum(['sent', 'failed', 'unconfirmed']).nullable(),
  lastError: z.string().max(200).nullable(),
}).strict();
export type CronJob = z.infer<typeof cronJobSchema>;

/** Conventional five-field cron; standard OR semantics between day of month/week. */
export function nextCronRun(expression: string, timezone: string, after: number): number {
  if (expression.trim().split(/\s+/).length !== 5)
    throw new Error('Use exactly five cron fields: minute hour day-of-month month day-of-week.');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    throw new Error('timezone must be an IANA time zone such as UTC or Asia/Taipei.');
  }
  let cron: Cron;
  try {
    cron = new Cron(expression, { mode: '5-part', timezone, domAndDow: false, paused: true });
  } catch (err) {
    throw new Error(`Invalid cron expression: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const next = cron.nextRun(new Date(after));
    if (!next) throw new Error('Cron expression has no future occurrence.');
    return next.getTime();
  } finally {
    cron.stop();
  }
}

/** One-shot instants must include an offset: ambiguous local dates are refused. */
export function oneShotAt(at: string, now: number): number {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/i.test(at))
    throw new Error('at must be an ISO 8601 date-time with Z or an explicit UTC offset.');
  const parsed = Date.parse(at);
  if (!Number.isFinite(parsed) || parsed <= now)
    throw new Error('at must identify a valid future instant.');
  return parsed;
}
