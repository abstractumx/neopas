// Passes: what is on offer, buying one (a one-off Stripe payment on the platform account,
// not a destination charge), turning the paid session into a pass, and the holder's view.
import type { Db, Queryable, Row } from "../db";
import { AppError, badRequest } from "../errors";
import { newId } from "../security";
import { assertMayBuy } from "./checkout";
import { PASS_VENUE_SQL, todayByZone } from "./events";
import { cancelDeadline } from "./pass-reservations";
import type { PaidSession } from "./tickets";
import { addMonths, nightDay } from "@shared/time";
import type { CheckoutDTO, MyPassDTO, PassOfferDTO, PassPlanDTO, PassReservationDTO, UserDTO } from "@shared/types";
import { isPlainObject, isSlug } from "@shared/validation";

const SESSION_MINUTES = 31;
/** How a lifetime pass is stored: valid for a century, so validity checks need no special case. */
export const LIFETIME_MONTHS = 1200;

/** Stripe Checkout params for a pass: a plain platform charge, no transfer to any venue. */
export interface PassSessionParams {
  mode: "payment";
  line_items: { quantity: 1; price_data: { currency: string; unit_amount: number; product_data: { name: string; description?: string } } }[];
  payment_intent_data: { metadata: Record<string, string> };
  metadata: Record<string, string>;
  customer_email: string;
  success_url: string;
  cancel_url: string;
  expires_at: number;
}

export interface PassCheckoutDeps {
  createSession(params: PassSessionParams): Promise<{ id: string; url: string | null }>;
  siteUrl: string;
  now?: Date;
}

async function config(q: Queryable): Promise<{ enabled: boolean; currency: string }> {
  const row = (await q.query("SELECT enabled, currency FROM pass_config WHERE id"))[0];
  return { enabled: Boolean(row?.enabled), currency: row?.currency ?? "eur" };
}

function toPlan(row: Row, cfg: { enabled: boolean; currency: string }): PassPlanDTO {
  return {
    id: row.id,
    name: row.name,
    months: row.months,
    lifetime: Boolean(row.lifetime),
    price: row.price_cents == null ? null : { amount: row.price_cents, currency: cfg.currency },
    events_per_month: row.events_per_month,
    purchasable: cfg.enabled && row.price_cents != null,
  };
}

/** The plans as the public sees them, plus how much the pass currently covers. */
export async function getPassOffer(q: Queryable, opts: { now?: Date; cancelHours: number }): Promise<PassOfferDTO> {
  const now = opts.now ?? new Date();
  const cfg = await config(q);
  const plans = (await q.query("SELECT * FROM pass_plans WHERE listed ORDER BY position, months, id")).map((r) => toPlan(r, cfg));
  const { zones, days } = await todayByZone(q, now);
  const coverage = zones.length
    ? (
        await q.query<{ venues: number; events: number }>(
          `SELECT COUNT(DISTINCT c.slug)::int AS venues, COUNT(*)::int AS events
             FROM events e
             JOIN clubs c ON c.slug = e.club_slug
             JOIN unnest($1::text[], $2::text[]) AS tz(name, today) ON tz.name = c.timezone
            WHERE e.last_date >= tz.today AND ${PASS_VENUE_SQL} AND e.pass_seats > 0 AND e.pass_ticket_type IS NOT NULL`,
          [zones, days],
        )
      )[0]
    : { venues: 0, events: 0 };
  return {
    enabled: plans.some((p) => p.purchasable),
    plans,
    coverage: { venues: coverage.venues, upcoming_events: coverage.events },
    cancel_hours: opts.cancelHours,
  };
}

/** The pass that is valid right now. One flagged `needs_refund` never counts: passes do not stack. */
export async function getActivePassRow(q: Queryable, userId: string, now: Date, lock = false): Promise<Row | undefined> {
  return (
    await q.query(
      `SELECT * FROM passes WHERE user_id = $1 AND NOT needs_refund AND valid_from <= $2::timestamptz AND valid_until > $2::timestamptz
        ORDER BY valid_until DESC LIMIT 1${lock ? " FOR UPDATE" : ""}`,
      [userId, now.toISOString()],
    )
  )[0];
}

export async function createPassCheckout(db: Db, body: unknown, buyer: UserDTO | null, deps: PassCheckoutDeps): Promise<CheckoutDTO> {
  assertMayBuy(buyer);
  if (!isPlainObject(body) || !isSlug(body.plan)) throw badRequest("'plan' must be a pass plan id.");
  const now = deps.now ?? new Date();
  const cfg = await config(db);
  const row = (await db.query("SELECT * FROM pass_plans WHERE id = $1 AND listed", [body.plan]))[0];
  if (!row) throw new AppError(404, "plan_not_found", "This pass does not exist.");
  const plan = toPlan(row, cfg);
  if (!plan.purchasable || !plan.price) throw new AppError(409, "pass_not_on_sale", "Passes are not on sale yet.");
  const active = await getActivePassRow(db, buyer.id, now);
  if (active) {
    if (active.lifetime) throw new AppError(409, "pass_already_active", "You already have a lifetime pass.");
    const until = new Date(active.valid_until).toISOString().slice(0, 10);
    throw new AppError(409, "pass_already_active", `You already have a pass, valid until ${until}. You can buy the next one when it ends.`);
  }

  const metadata = { kind: "pass", plan: plan.id, user_id: buyer.id };
  const expiresAt = Math.floor(now.getTime() / 1000) + SESSION_MINUTES * 60;
  const params: PassSessionParams = {
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: plan.price.currency,
          unit_amount: plan.price.amount,
          product_data: { name: plan.name, description: `${plan.lifetime ? "Valid for life, no expiry" : `Valid for ${plan.months} months`}, up to ${plan.events_per_month} events per calendar month. One-off payment, no renewal.` },
        },
      },
    ],
    // Deliberately no transfer_data / application fee: the platform keeps the payment and
    // owes venues a fee per entry (see pass-entries.ts).
    payment_intent_data: { metadata },
    metadata,
    customer_email: buyer.email,
    success_url: `${deps.siteUrl}/account?pass=paid`,
    cancel_url: `${deps.siteUrl}/passes`,
    expires_at: expiresAt,
  };
  try {
    const session = await deps.createSession(params);
    if (!session.url) throw new Error("Stripe returned a session without a URL");
    return { url: session.url, session_id: session.id, expires_at: new Date(expiresAt * 1000).toISOString() };
  } catch (err) {
    if (err instanceof AppError) throw err;
    console.error("[passes] Stripe session creation failed:", err);
    throw new AppError(502, "payment_provider_error", "The payment provider refused to start a checkout. Please try again.");
  }
}

export type PassFulfilResult =
  | { status: "ignored"; reason: string }
  | { status: "pass_created" | "pass_duplicate"; pass_id: string };

/**
 * A paid pass session becomes a pass: valid from the payment time for N calendar months,
 * with the plan's monthly cap and the amount actually paid copied in. Idempotent on the
 * session id, like ticket orders.
 */
export async function fulfilPassSession(db: Db, session: PaidSession, paidAt: Date): Promise<PassFulfilResult> {
  const md = session.metadata ?? {};
  if (!isSlug(md.plan) || typeof md.user_id !== "string" || !md.user_id) return { status: "ignored", reason: "pass session without plan or user" };
  if (typeof session.id !== "string" || !session.id) return { status: "ignored", reason: "session has no id" };
  const plan = (await db.query("SELECT * FROM pass_plans WHERE id = $1", [md.plan]))[0];
  if (!plan) {
    console.error(`[webhook] !!! PASS NOT CREATED !!! session ${session.id} paid for unknown plan '${md.plan}'. A human must resolve this.`);
    return { status: "ignored", reason: `unknown pass plan ${md.plan}` };
  }
  const cfg = await config(db);
  const passId = newId("pass");
  const outcome = await db.tx(async (q) => {
    const overlapping = await getActivePassRow(q, md.user_id, paidAt);
    const inserted = await q.query<Row>(
      `INSERT INTO passes (id, user_id, plan_id, plan_name, months, events_per_month, price_cents, currency, stripe_session_id, valid_from, valid_until, created_at, needs_refund, lifetime)
       VALUES ($1, (SELECT id FROM users WHERE id = $2), $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::timestamptz, $10::timestamptz, $12, $13)
       ON CONFLICT (stripe_session_id) DO NOTHING RETURNING user_id`,
      [
        passId, md.user_id.slice(0, 80), plan.id, plan.name, plan.months, plan.events_per_month,
        Number.isInteger(session.amount_total) ? session.amount_total : (plan.price_cents ?? 0),
        (session.currency ?? "").toLowerCase() || cfg.currency, session.id,
        paidAt.toISOString(), addMonths(paidAt, plan.months).toISOString(), Boolean(overlapping), Boolean(plan.lifetime),
      ],
    );
    return inserted[0] ? { user_id: inserted[0].user_id as string | null, overlapping } : null;
  });
  if (!outcome) {
    const existing = (await db.query<{ id: string }>("SELECT id FROM passes WHERE stripe_session_id = $1", [session.id]))[0];
    return { status: "pass_duplicate", pass_id: existing.id };
  }
  if (!outcome.user_id) console.error(`[webhook] pass ${passId} (session ${session.id}) was paid by an account that no longer exists.`);
  if (outcome.overlapping) {
    // Two checkouts were open at once. The money is taken, so the pass is recorded, flagged
    // needs_refund and never used: it shows up in the admin summary until a human refunds it.
    console.error(`[webhook] !!! SECOND PASS, NEEDS REFUND !!! ${passId} (session ${session.id}) was paid while pass ${outcome.overlapping.id} is still active.`);
  }
  return { status: "pass_created", pass_id: passId };
}

function monthsBetween(from: Date, until: Date): string[] {
  const out: string[] = [];
  const cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
  while (cursor <= until && out.length < 40) {
    out.push(cursor.toISOString().slice(0, 7));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return out;
}

/** The caller's active pass with its usage per month and its reservations; null without one. */
export async function getMyPass(db: Queryable, userId: string, opts: { now?: Date; cancelHours: number }): Promise<MyPassDTO | null> {
  const now = opts.now ?? new Date();
  const pass = await getActivePassRow(db, userId, now);
  if (!pass) return null;
  const rows = await db.query(
    `SELECT r.id, r.event_slug, r.month, r.ticket_code, e.title, e.date, e.last_date, e.doors, c.name AS club_name, c.city, c.timezone,
            (SELECT used_at FROM tickets t WHERE t.code = r.ticket_code) AS used_at
       FROM pass_reservations r
       LEFT JOIN events e ON e.slug = r.event_slug
       LEFT JOIN clubs c ON c.slug = e.club_slug
      WHERE r.pass_id = $1 AND r.user_id = $2 AND r.cancelled_at IS NULL
      ORDER BY e.date, r.event_slug`,
    [pass.id, userId],
  );
  const reservations: PassReservationDTO[] = rows.map((r) => {
    const past = r.last_date ? r.last_date < nightDay(now, r.timezone) : false;
    const deadline = r.date ? cancelDeadline(r, opts.cancelHours) : null;
    const cancellable = !r.used_at && !past && deadline !== null && now <= deadline;
    return {
      id: r.id,
      event: { slug: r.event_slug, title: r.title ?? r.event_slug, date: r.date ?? "", doors: r.doors || null, venue: r.club_name ?? "", city: r.city ?? "" },
      month: r.month,
      ticket_code: r.ticket_code,
      status: r.used_at ? "used" : past ? "past" : "upcoming",
      cancellable,
      cancel_until: cancellable ? deadline!.toISOString() : null,
    };
  });
  const used = new Map<string, number>();
  for (const r of reservations) used.set(r.month, (used.get(r.month) ?? 0) + 1);
  // A lifetime pass has no end to count towards: show this month and the eleven after it.
  const from = pass.lifetime ? new Date(Math.max(new Date(pass.valid_from).getTime(), Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))) : new Date(pass.valid_from);
  const until = pass.lifetime ? addMonths(from, 11) : new Date(pass.valid_until);
  const months = [...new Set([...monthsBetween(from, until), ...used.keys()])].sort();
  return {
    id: pass.id,
    plan: { id: pass.plan_id, name: pass.plan_name, months: pass.months, lifetime: Boolean(pass.lifetime) },
    valid_from: new Date(pass.valid_from).toISOString(),
    valid_until: new Date(pass.valid_until).toISOString(),
    events_per_month: pass.events_per_month,
    price: { amount: pass.price_cents, currency: pass.currency },
    usage: months.map((month) => ({ month, used: used.get(month) ?? 0, remaining: Math.max(0, pass.events_per_month - (used.get(month) ?? 0)) })),
    reservations,
  };
}
