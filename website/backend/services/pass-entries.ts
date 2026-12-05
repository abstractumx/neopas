// What the platform owes venues for pass entries. A pass ticket scanned at the door becomes
// one pass_entries row; settling those rows (Stripe transfers) is a separate, deliberate step
// that nothing calls yet.
import type { Db, Queryable } from "../db";
import type { Money } from "@shared/types";

/**
 * Records the fee owed for one scanned pass ticket. The amount was fixed when the
 * reservation was made (round(pass ticket price x venue fee % / 100), minor units of the
 * venue currency) and is copied here. Only scanned tickets create an entry: a no-show owes
 * the venue nothing. `ticket_code` is unique, so a ticket can never produce two entries.
 */
export async function recordPassEntry(q: Queryable, input: { ticketCode: string; reservationId: string; scannedAt: Date }): Promise<void> {
  await q.query(
    `INSERT INTO pass_entries (id, ticket_code, reservation_id, pass_id, club_slug, event_slug, fee_cents, currency, scanned_at)
     SELECT 'pent_' || md5(r.id || ':' || $1), $1, r.id, r.pass_id, e.club_slug, e.slug, r.fee_cents, r.currency, $3::timestamptz
       FROM pass_reservations r
       JOIN events e ON e.slug = r.event_slug
      WHERE r.id = $2
     ON CONFLICT (ticket_code) DO NOTHING`,
    [input.ticketCode, input.reservationId, input.scannedAt.toISOString()],
  );
}

/** The one thing settlement needs from a payment provider. */
export interface TransferDeps {
  createTransfer(params: {
    /** Minor units. */
    amount: number;
    currency: string;
    /** The venue's connected account. */
    destination: string;
    /** Sent to the provider so a retried call can never pay twice. */
    idempotencyKey: string;
    description: string;
    metadata: Record<string, string>;
  }): Promise<{ id: string }>;
}

export interface SettleResult {
  transferred: { entry: string; venue: string; amount: Money; transfer: string }[];
  /** Entries left unsettled on purpose, e.g. the venue has no connected account yet. */
  skipped: { entry: string; venue: string; reason: string }[];
  failed: { entry: string; venue: string; error: string }[];
}

/**
 * Pays venues for unsettled pass entries: one transfer per entry to the venue's connected
 * account, with the entry id as idempotency key, then marks the entry transferred.
 *
 * NOT wired to any route or schedule. Before it is: transfers come out of the platform
 * balance in the entry's currency, so pass revenue must exist in (or be converted to) each
 * venue currency, and per-entry transfers may be worth batching per venue.
 */
export async function settlePassEntries(db: Db, deps: TransferDeps, opts: { limit?: number; venue?: string; now?: Date } = {}): Promise<SettleResult> {
  const now = opts.now ?? new Date();
  const entries = await db.query(
    `SELECT p.id, p.club_slug, p.event_slug, p.fee_cents, p.currency, c.stripe_account
       FROM pass_entries p JOIN clubs c ON c.slug = p.club_slug
      WHERE p.transferred_at IS NULL AND ($2::text IS NULL OR p.club_slug = $2)
      ORDER BY p.scanned_at, p.id LIMIT $1`,
    [Math.min(Math.max(1, opts.limit ?? 100), 1000), opts.venue ?? null],
  );
  const result: SettleResult = { transferred: [], skipped: [], failed: [] };
  for (const e of entries) {
    if (e.fee_cents === 0) {
      // Nothing is owed: close the entry without a transfer.
      await db.query("UPDATE pass_entries SET transferred_at = $2::timestamptz WHERE id = $1 AND transferred_at IS NULL", [e.id, now.toISOString()]);
      continue;
    }
    if (!e.stripe_account) {
      result.skipped.push({ entry: e.id, venue: e.club_slug, reason: "venue has no connected account" });
      continue;
    }
    try {
      const transfer = await deps.createTransfer({
        amount: e.fee_cents,
        currency: e.currency,
        destination: e.stripe_account,
        idempotencyKey: e.id,
        description: `Pass entry ${e.event_slug}`,
        metadata: { kind: "pass_entry", entry: e.id, event: e.event_slug, venue: e.club_slug },
      });
      // If this process dies between the transfer and this UPDATE, the next run repeats the
      // call with the same idempotency key and gets the same transfer back.
      await db.query("UPDATE pass_entries SET transferred_at = $2::timestamptz, transfer_id = $3 WHERE id = $1 AND transferred_at IS NULL", [
        e.id, now.toISOString(), transfer.id,
      ]);
      result.transferred.push({ entry: e.id, venue: e.club_slug, amount: { amount: e.fee_cents, currency: e.currency }, transfer: transfer.id });
    } catch (err) {
      result.failed.push({ entry: e.id, venue: e.club_slug, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

export interface PassSummary {
  generated_at: string;
  enabled: boolean;
  plans: { plan: string; name: string; currency: string; sold: number; active: number; revenue: Money }[];
  /** Passes paid while another was active: recorded, never usable, waiting for a manual refund. */
  needs_refund: { pass: string; user_id: string | null; plan: string; stripe_session_id: string; paid: Money; paid_at: string }[];
  venues: {
    venue: string;
    name: string;
    currency: string;
    pass_accepted: boolean;
    pass_fee_percent: number;
    reservations: number;
    cancelled: number;
    entries: number;
    fees_owed: Money;
    fees_unsettled: Money;
    events: { event: string; title: string; date: string; pass_seats: number; reservations: number; cancelled: number; entries: number; fees_owed: Money }[];
  }[];
}

/** Numbers for the agency tools: passes and revenue per plan, reservations, entries and fees per venue and event. */
export async function passSummary(db: Queryable, now: Date = new Date()): Promise<PassSummary> {
  const enabled = Boolean((await db.query("SELECT enabled FROM pass_config WHERE id"))[0]?.enabled);
  const plans = await db.query(
    `SELECT p.plan_id, MAX(p.plan_name) AS name, p.currency, COUNT(*)::int AS sold, COALESCE(SUM(p.price_cents), 0)::int AS revenue,
            COUNT(*) FILTER (WHERE NOT p.needs_refund AND p.valid_from <= $1::timestamptz AND p.valid_until > $1::timestamptz)::int AS active
       FROM passes p GROUP BY p.plan_id, p.currency ORDER BY p.plan_id, p.currency`,
    [now.toISOString()],
  );
  const events = await db.query(
    `SELECT c.slug AS venue, c.name, c.currency, c.pass_accepted, c.pass_fee_percent, e.slug AS event, e.title, e.date, e.pass_seats,
            COALESCE(r.live, 0)::int AS reservations, COALESCE(r.cancelled, 0)::int AS cancelled,
            COALESCE(p.entries, 0)::int AS entries, COALESCE(p.owed, 0)::int AS owed, COALESCE(p.unsettled, 0)::int AS unsettled
       FROM events e
       JOIN clubs c ON c.slug = e.club_slug
       LEFT JOIN (SELECT event_slug, COUNT(*) FILTER (WHERE cancelled_at IS NULL) AS live, COUNT(*) FILTER (WHERE cancelled_at IS NOT NULL) AS cancelled
                    FROM pass_reservations GROUP BY event_slug) r ON r.event_slug = e.slug
       LEFT JOIN (SELECT event_slug, COUNT(*) AS entries, SUM(fee_cents) AS owed, SUM(fee_cents) FILTER (WHERE transferred_at IS NULL) AS unsettled
                    FROM pass_entries GROUP BY event_slug) p ON p.event_slug = e.slug
      WHERE c.pass_accepted OR r.event_slug IS NOT NULL OR p.event_slug IS NOT NULL
      ORDER BY c.slug, e.date, e.slug`,
  );
  const refunds = await db.query("SELECT * FROM passes WHERE needs_refund ORDER BY created_at, id");
  const venues = new Map<string, PassSummary["venues"][number]>();
  for (const r of events) {
    if (!venues.has(r.venue)) {
      venues.set(r.venue, {
        venue: r.venue, name: r.name, currency: r.currency, pass_accepted: Boolean(r.pass_accepted), pass_fee_percent: r.pass_fee_percent,
        reservations: 0, cancelled: 0, entries: 0,
        fees_owed: { amount: 0, currency: r.currency }, fees_unsettled: { amount: 0, currency: r.currency }, events: [],
      });
    }
    const v = venues.get(r.venue)!;
    v.reservations += r.reservations;
    v.cancelled += r.cancelled;
    v.entries += r.entries;
    v.fees_owed.amount += r.owed;
    v.fees_unsettled.amount += r.unsettled;
    if (r.pass_seats > 0 || r.reservations || r.cancelled || r.entries) {
      v.events.push({
        event: r.event, title: r.title, date: r.date, pass_seats: r.pass_seats, reservations: r.reservations, cancelled: r.cancelled,
        entries: r.entries, fees_owed: { amount: r.owed, currency: r.currency },
      });
    }
  }
  return {
    generated_at: now.toISOString(),
    enabled,
    plans: plans.map((p) => ({ plan: p.plan_id, name: p.name, currency: p.currency, sold: p.sold, active: p.active, revenue: { amount: p.revenue, currency: p.currency } })),
    needs_refund: refunds.map((p) => ({
      pass: p.id, user_id: p.user_id, plan: p.plan_id, stripe_session_id: p.stripe_session_id,
      paid: { amount: p.price_cents, currency: p.currency }, paid_at: new Date(p.valid_from).toISOString(),
    })),
    venues: [...venues.values()],
  };
}
