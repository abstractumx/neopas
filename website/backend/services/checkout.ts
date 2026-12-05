// Turns a validated buy request into a Stripe Checkout Session (Connect destination charge).
// Stripe itself is injected so the rules can be tested without it.
import type { Db, Queryable, Row } from "../db";
import { AppError, badRequest } from "../errors";
import { newId } from "../security";
import { salePhase } from "@shared/sale";
import { formatInstant, nightDay } from "@shared/time";
import { ACCESS } from "../access";
import type { ApplePayOrderDTO, CheckoutDTO, UserDTO } from "@shared/types";
import { parseCheckoutRequest } from "@shared/validation";

/** Stripe's minimum session lifetime is 30 minutes; the seat hold outlives it slightly. */
const SESSION_MINUTES = 31;
const HOLD_MINUTES = 35;

/** The subset of Stripe's Checkout Session create params this site uses. */
export interface CheckoutSessionParams {
  mode: "payment";
  line_items: {
    quantity: number;
    price_data: { currency: string; unit_amount: number; product_data: { name: string; description?: string } };
  }[];
  allow_promotion_codes: true;
  payment_intent_data: {
    application_fee_amount: number;
    transfer_data: { destination: string };
    metadata: Record<string, string>;
  };
  metadata: Record<string, string>;
  customer_email: string;
  success_url: string;
  cancel_url: string;
  expires_at: number;
}

export interface CheckoutDeps {
  createSession(params: CheckoutSessionParams): Promise<{ id: string; url: string | null }>;
  siteUrl: string;
  now?: Date;
}

const VENUE_NOT_PAYABLE = "Tickets for this venue are not on sale yet: the venue has not finished its payment setup.";

/**
 * Stripe cannot find the venue's payout account (a made-up or deleted id, or Connect not set up on
 * our side). A setup problem, not worth retrying: say so instead of "please try again".
 */
function venueAccountMissing(err: unknown): boolean {
  const e = err as { code?: unknown; param?: unknown } | null;
  return e?.code === "resource_missing" && typeof e.param === "string" && e.param.includes("destination");
}

/** Enforces ACCESS.buying: who is allowed to start a purchase at all. */
export function assertMayBuy(buyer: UserDTO | null): asserts buyer is UserDTO {
  const rule = ACCESS.buying;
  if (rule.requiresSession && !buyer) throw new AppError(401, "auth_required", "Sign in to buy tickets.");
  if (rule.requiresVerifiedEmail && !buyer!.email_verified) {
    throw new AppError(403, "email_not_verified", "Your e-mail address is not confirmed. Sign in with Apple or Google to buy tickets.");
  }
  if (rule.requiresAgeConfirmation && !buyer!.age_confirmed) {
    throw new AppError(403, "account_age_unconfirmed", "Confirm in your account that you are of legal age (18+) before buying.");
  }
}

/**
 * Early access is open to an account that is on the event's early-bird list or holds a pass
 * that is valid right now (one flagged for refund never counts).
 */
export async function hasEarlyAccess(q: Queryable, userId: string, eventSlug: string, now: Date): Promise<boolean> {
  const rows = await q.query(
    `SELECT 1 FROM early_bird_signups WHERE event_slug = $1 AND user_id = $2
     UNION ALL
     SELECT 1 FROM passes WHERE user_id = $2 AND NOT needs_refund AND valid_from <= $3::timestamptz AND valid_until > $3::timestamptz
     LIMIT 1`,
    [eventSlug, userId, now.toISOString()],
  );
  return rows.length > 0;
}

/**
 * THE early-birds gate: whether this ticket type of this event can be sold to this account
 * right now. Every way of getting a seat goes through it (prepareOrder below for the Stripe
 * page and Apple Pay, and the pass reservation), so the rule exists once.
 *   no early access configured -> nothing to check
 *   "upcoming" (before early_opens_at) -> nothing can be bought
 *   "early" (until public_sale_at) -> early-bird ticket types only, and only for the
 *                                     early-bird list and pass holders
 *   "public" -> everything, for everyone who may buy
 * `event` carries slug, timezone, early_opens_at, public_sale_at; `type` carries early_bird.
 */
export async function assertOnSaleNow(q: Queryable, event: Row, type: Row, userId: string, now: Date): Promise<void> {
  const phase = salePhase(event.early_opens_at, event.public_sale_at, now);
  if (phase === null || phase === "public") return;
  if (!type.early_bird) {
    throw new AppError(409, "not_on_sale_yet", `This ticket type goes on sale with the public sale on ${formatInstant(event.public_sale_at, event.timezone)}.`);
  }
  if (phase === "upcoming") {
    throw new AppError(409, "not_on_sale_yet", `Tickets go on sale on ${formatInstant(event.early_opens_at, event.timezone)}.`);
  }
  if (!(await hasEarlyAccess(q, userId, event.slug, now))) {
    throw new AppError(403, "early_access_only", "Early-bird tickets are for people on the early-bird list. Join the list to buy now.");
  }
}

/** Everything decided before money moves: what is bought, for how much, and the seats held for it. */
interface PreparedOrder {
  event: Row;
  type: Row;
  quantity: number;
  holdId: string;
  total: number;
  /** Our commission, in the same minor units. */
  fee: number;
  metadata: Record<string, string>;
}

/**
 * The rules every way of paying shares: the buyer may buy, the event is on sale and payable,
 * the sale phase (early birds) allows this ticket type for this buyer, the seats exist and
 * are now held. Throws the refusal otherwise.
 */
async function prepareOrder(db: Db, body: unknown, buyer: UserDTO | null, now: Date): Promise<PreparedOrder> {
  assertMayBuy(buyer);
  const parsed = parseCheckoutRequest(body);
  if (!parsed.ok) throw badRequest(parsed.message);
  const input = parsed.value;

  const rows = await db.query(
    `SELECT e.slug, e.title, e.date, e.last_date, e.min_age, e.early_opens_at, e.public_sale_at,
            c.slug AS club_slug, c.name AS club_name, c.commission_percent, c.stripe_account, c.timezone, c.currency
       FROM events e JOIN clubs c ON c.slug = e.club_slug WHERE e.slug = $1`,
    [input.event],
  );
  const event = rows[0];
  if (!event) throw new AppError(404, "event_not_found", "This event does not exist.");
  if (event.last_date < nightDay(now, event.timezone)) {
    throw new AppError(409, "event_past", "This event is over; tickets are no longer on sale.");
  }
  // The account covers "18 or over". A stricter event needs its own explicit confirmation.
  if (event.min_age > 18 && !input.age_confirmed) {
    throw new AppError(400, "age_not_confirmed", `This event is ${event.min_age}+. Confirm that everyone using these tickets is at least ${event.min_age}.`);
  }
  if (!event.stripe_account) {
    // Never take money that cannot be routed to the venue.
    throw new AppError(409, "venue_not_payable", VENUE_NOT_PAYABLE);
  }

  // Reserve the seats: lock the ticket type, count sold + unexpired holds, insert our hold.
  const holdId = newId("hold");
  const buyerId = buyer.id;
  const type = await db.tx(async (q) => {
    const t = (
      await q.query(
        "SELECT id, name, price_cents, capacity, sold, early_bird, commission_percent FROM ticket_types WHERE event_slug = $1 AND id = $2 FOR UPDATE",
        [input.event, input.ticket_type],
      )
    )[0];
    if (!t) throw new AppError(404, "ticket_type_not_found", "This ticket type does not exist for this event.");
    // Early birds: before any seat is held.
    await assertOnSaleNow(q, event, t, buyerId, now);
    await q.query("DELETE FROM checkout_holds WHERE event_slug = $1 AND ticket_type_id = $2 AND expires_at <= $3::timestamptz", [
      input.event,
      input.ticket_type,
      now.toISOString(),
    ]);
    const held = (
      await q.query<{ held: number }>(
        "SELECT COALESCE(SUM(quantity), 0)::int AS held FROM checkout_holds WHERE event_slug = $1 AND ticket_type_id = $2",
        [input.event, input.ticket_type],
      )
    )[0].held;
    const remaining = t.capacity - t.sold - held;
    if (remaining < input.quantity) {
      throw new AppError(
        409,
        "not_enough_tickets",
        remaining <= 0 ? "This ticket type is sold out." : `Only ${remaining} ticket(s) of this type are left.`,
      );
    }
    await q.query(
      "INSERT INTO checkout_holds (id, event_slug, ticket_type_id, quantity, expires_at) VALUES ($1,$2,$3,$4,$5::timestamptz)",
      [holdId, input.event, input.ticket_type, input.quantity, new Date(now.getTime() + HOLD_MINUTES * 60_000).toISOString()],
    );
    return t;
  });

  const total = type.price_cents * input.quantity;
  // A ticket type can carry its own commission (early birds); otherwise the venue's applies.
  const commissionPercent: number = type.commission_percent ?? event.commission_percent;
  const fee = Math.min(total, Math.round((total * commissionPercent) / 100));
  const metadata: Record<string, string> = {
    event: event.slug,
    ticket_type: type.id,
    quantity: String(input.quantity),
    campaign: input.campaign ?? "",
    club: event.club_slug,
    age_confirmed: "true",
    marketing_opt_in: buyer.marketing_opt_in ? "true" : "false",
    user_id: buyer.id,
  };
  return { event, type, quantity: input.quantity, holdId, total, fee, metadata };
}

export async function createCheckout(db: Db, body: unknown, buyer: UserDTO | null, deps: CheckoutDeps): Promise<CheckoutDTO> {
  const now = deps.now ?? new Date();
  const { event, type, quantity, holdId, fee, metadata } = await prepareOrder(db, body, buyer, now);
  const input = { quantity };
  assertMayBuy(buyer);
  const expiresAt = Math.floor(now.getTime() / 1000) + SESSION_MINUTES * 60;
  const params: CheckoutSessionParams = {
    mode: "payment",
    line_items: [
      {
        quantity: input.quantity,
        price_data: {
          currency: event.currency,
          unit_amount: type.price_cents,
          product_data: { name: `${event.title} — ${type.name}`, description: `${event.club_name}, ${event.date}` },
        },
      },
    ],
    allow_promotion_codes: true,
    // No payment_method_types: Stripe's automatic payment methods pick cards and wallets.
    payment_intent_data: { application_fee_amount: fee, transfer_data: { destination: event.stripe_account }, metadata },
    metadata,
    customer_email: buyer.email,
    success_url: `${deps.siteUrl}/order/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${deps.siteUrl}/events/${encodeURIComponent(event.slug)}`,
    expires_at: expiresAt,
  };

  let session: { id: string; url: string | null };
  try {
    session = await deps.createSession(params);
    if (!session.url) throw new Error("Stripe returned a session without a URL");
  } catch (err) {
    await db.query("DELETE FROM checkout_holds WHERE id = $1", [holdId]).catch(() => {});
    if (err instanceof AppError) throw err;
    console.error("[checkout] Stripe session creation failed:", err);
    if (venueAccountMissing(err)) throw new AppError(409, "venue_not_payable", VENUE_NOT_PAYABLE);
    throw new AppError(502, "payment_provider_error", "The payment provider refused to start a checkout. Please try again.");
  }
  await db.query("UPDATE checkout_holds SET stripe_session_id = $1 WHERE id = $2", [session.id, holdId]);
  return { url: session.url, session_id: session.id, expires_at: new Date(expiresAt * 1000).toISOString() };
}

/** The subset of Stripe's PaymentIntent create params used for Apple Pay in the app. */
export interface PaymentIntentParams {
  amount: number;
  currency: string;
  payment_method_types: ["card"];
  application_fee_amount: number;
  transfer_data: { destination: string };
  metadata: Record<string, string>;
  receipt_email: string;
  description: string;
}

export interface ApplePayDeps {
  createIntent(params: PaymentIntentParams, idempotencyKey: string): Promise<{ id: string; client_secret: string | null }>;
  /** Stripe publishable key, Apple merchant identifier and the Stripe account's country; undefined = not set up. */
  config: ApplePayConfig | null;
  now?: Date;
}

export interface ApplePayConfig {
  publishableKey: string;
  merchantId: string;
  country: string;
}

/** Marks the PaymentIntents this site created for Apple Pay; the webhook fulfils only these. */
export const APPLE_PAY_SOURCE = "apple_pay";

/**
 * Starts an Apple Pay purchase from the app: same rules and seat hold as the web checkout,
 * then a Stripe PaymentIntent (Connect destination charge) the app confirms with the Apple Pay
 * token. Tickets are issued by the webhook when Stripe reports the payment succeeded.
 */
export async function createApplePayOrder(db: Db, body: unknown, buyer: UserDTO | null, deps: ApplePayDeps): Promise<ApplePayOrderDTO> {
  if (!deps.config) throw new AppError(503, "not_configured", "Apple Pay is not set up yet.");
  const now = deps.now ?? new Date();
  const { event, type, quantity, holdId, total, fee, metadata } = await prepareOrder(db, body, buyer, now);
  let intent: { id: string; client_secret: string | null };
  try {
    intent = await deps.createIntent(
      {
        amount: total,
        currency: event.currency,
        payment_method_types: ["card"], // Apple Pay is a card payment to Stripe
        application_fee_amount: fee,
        transfer_data: { destination: event.stripe_account },
        metadata: { ...metadata, source: APPLE_PAY_SOURCE },
        receipt_email: buyer!.email,
        description: `${event.title} — ${type.name} × ${quantity}`,
      },
      holdId,
    );
    if (!intent.client_secret) throw new Error("Stripe returned a PaymentIntent without a client secret");
  } catch (err) {
    await db.query("DELETE FROM checkout_holds WHERE id = $1", [holdId]).catch(() => {});
    if (err instanceof AppError) throw err;
    console.error("[checkout] Stripe PaymentIntent creation failed:", err);
    if (venueAccountMissing(err)) throw new AppError(409, "venue_not_payable", VENUE_NOT_PAYABLE);
    throw new AppError(502, "payment_provider_error", "The payment provider refused to start the payment. Please try again.");
  }
  await db.query("UPDATE checkout_holds SET stripe_session_id = $1 WHERE id = $2", [intent.id, holdId]);
  return {
    payment_intent: intent.id,
    client_secret: intent.client_secret,
    amount: { amount: total, currency: event.currency },
    label: `${event.title} — ${type.name} × ${quantity}`,
    merchant_id: deps.config.merchantId,
    merchant_country: deps.config.country,
    publishable_key: deps.config.publishableKey,
    expires_at: new Date(now.getTime() + HOLD_MINUTES * 60_000).toISOString(),
  };
}

/** Frees the seats of a session that expired or was abandoned (Stripe `checkout.session.expired`). */
export async function releaseHold(db: Db, stripeSessionId: string): Promise<void> {
  await db.query("DELETE FROM checkout_holds WHERE stripe_session_id = $1", [stripeSessionId]);
}
