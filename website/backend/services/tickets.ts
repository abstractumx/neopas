// Fulfilment: a paid Stripe Checkout Session (or Apple Pay PaymentIntent) becomes an order
// plus one ticket per seat, stored on the buyer's account. Nothing is e-mailed: the QR codes
// are shown on the order page, under My tickets and in the app. Idempotent on the Stripe id.
import QRCode from "qrcode";
import type { Db, Row } from "../db";
import { newId, newTicketCode } from "../security";
import { APPLE_PAY_SOURCE, releaseHold } from "./checkout";
import { fulfilPassSession, type PassFulfilResult } from "./passes";
import { isSlug } from "@shared/validation";

/** The fields of a Stripe Checkout Session that fulfilment reads. */
export interface PaidSession {
  id: string;
  payment_status?: string | null;
  amount_total?: number | null;
  currency?: string | null;
  customer_details?: { email?: string | null } | null;
  customer_email?: string | null;
  metadata?: Record<string, string> | null;
}

export interface StripeEventLike {
  type: string;
  /** Unix seconds when Stripe created the event: the payment time for a pass. */
  created?: number;
  data: { object: unknown };
}

export type FulfilResult =
  | { status: "ignored"; reason: string }
  | {
      status: "created" | "duplicate";
      order_id: string;
      event: string;
      tickets: string[];
      oversold: boolean;
      /** True when this order used up the last seats of its ticket type. */
      sold_out: boolean;
    };

export async function fulfilCheckoutSession(db: Db, session: PaidSession): Promise<FulfilResult> {
  const md = session.metadata ?? {};
  const quantity = Number(md.quantity);
  // Sessions created elsewhere on the same Stripe account carry none of our metadata.
  if (!isSlug(md.event) || !isSlug(md.ticket_type) || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
    return { status: "ignored", reason: "session metadata is not from this site" };
  }
  if (typeof session.id !== "string" || !session.id) return { status: "ignored", reason: "session has no id" };
  const email = (session.customer_details?.email ?? session.customer_email ?? "").trim().toLowerCase();

  const outcome = await db.tx(async (q) => {
    const orderId = newId("ord");
    const inserted = await q.query(
      `INSERT INTO orders (id, stripe_session_id, email, event_slug, ticket_type_id, quantity, amount_cents, currency,
                           campaign, age_confirmed, marketing_opt_in, user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, (SELECT id FROM users WHERE id = $12))
       ON CONFLICT (stripe_session_id) DO NOTHING RETURNING id`,
      [
        orderId, session.id, email, md.event, md.ticket_type, quantity,
        Number.isInteger(session.amount_total) ? session.amount_total : 0,
        (session.currency ?? "").toLowerCase() || "eur", (md.campaign ?? "").slice(0, 100),
        md.age_confirmed === "true", md.marketing_opt_in === "true",
        // The buyer's account, from the metadata we wrote at checkout (NULL if it no longer exists).
        typeof md.user_id === "string" ? md.user_id.slice(0, 80) : null,
      ],
    );
    if (!inserted.length) return null; // replay: nothing below may run twice

    // One atomic statement; safe under any number of concurrent webhooks.
    const counter = (
      await q.query<{ sold: number; capacity: number }>(
        "UPDATE ticket_types SET sold = sold + $3 WHERE event_slug = $1 AND id = $2 RETURNING sold, capacity",
        [md.event, md.ticket_type, quantity],
      )
    )[0];
    const oversold = !counter || counter.sold > counter.capacity;
    if (oversold) {
      await q.query("UPDATE orders SET oversold = TRUE WHERE id = $1", [orderId]);
      console.error(
        `[webhook] !!! OVERSOLD !!! order ${orderId} (session ${session.id}) for ${md.event}/${md.ticket_type}: ` +
          (counter ? `sold ${counter.sold} of capacity ${counter.capacity}` : "ticket type does not exist") +
          ". Payment was already taken; the order and tickets were recorded. A human must resolve this.",
      );
    }
    const codes = Array.from({ length: quantity }, () => newTicketCode());
    for (const code of codes) {
      await q.query("INSERT INTO tickets (code, order_id, event_slug, ticket_type_id) VALUES ($1,$2,$3,$4)", [
        code, orderId, md.event, md.ticket_type,
      ]);
    }
    await q.query("DELETE FROM checkout_holds WHERE stripe_session_id = $1", [session.id]);
    return { orderId, codes, oversold, soldOut: Boolean(counter && counter.sold >= counter.capacity) };
  });

  const order = (await db.query("SELECT * FROM orders WHERE stripe_session_id = $1", [session.id]))[0];
  const codes =
    outcome?.codes ?? (await db.query<{ code: string }>("SELECT code FROM tickets WHERE order_id = $1 ORDER BY code", [order.id])).map((r) => r.code);
  return {
    status: outcome ? "created" : "duplicate",
    order_id: order.id,
    event: order.event_slug,
    tickets: codes,
    oversold: Boolean(order.oversold),
    sold_out: outcome?.soldOut ?? false,
  };
}

/** Dispatches a verified Stripe event. Unknown event types are acknowledged and ignored. */
export async function handleStripeEvent(db: Db, event: StripeEventLike): Promise<FulfilResult | PassFulfilResult> {
  const session = event.data.object as PaidSession;
  // A pass purchase (metadata.kind = "pass") becomes a pass; everything else is a ticket order.
  const fulfil = () =>
    session.metadata?.kind === "pass"
      ? fulfilPassSession(db, session, typeof event.created === "number" ? new Date(event.created * 1000) : new Date())
      : fulfilCheckoutSession(db, session);
  // Apple Pay in the app pays a PaymentIntent directly (no Checkout Session). Only intents this
  // site created for Apple Pay count: a Checkout Session's own intent carries the same metadata
  // and is fulfilled through its session, never here.
  if (event.type.startsWith("payment_intent.")) {
    const intent = event.data.object as { id?: string; amount_received?: number; currency?: string; receipt_email?: string | null; metadata?: Record<string, string> | null };
    if (intent.metadata?.source !== APPLE_PAY_SOURCE || typeof intent.id !== "string") return { status: "ignored", reason: "not an Apple Pay payment of this site" };
    if (event.type === "payment_intent.succeeded") {
      return fulfilCheckoutSession(db, { id: intent.id, amount_total: intent.amount_received, currency: intent.currency, customer_email: intent.receipt_email, metadata: intent.metadata });
    }
    if (event.type === "payment_intent.canceled") {
      await releaseHold(db, intent.id);
      return { status: "ignored", reason: "seat hold released" };
    }
    return { status: "ignored", reason: `event type ${event.type} is not handled` };
  }
  switch (event.type) {
    case "checkout.session.completed":
      // Delayed methods (bank debits) complete unpaid; their tickets wait for async_payment_succeeded.
      if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") {
        return { status: "ignored", reason: `payment_status is ${session.payment_status}` };
      }
      return fulfil();
    case "checkout.session.async_payment_succeeded":
      return fulfil();
    case "checkout.session.expired":
    case "checkout.session.async_payment_failed":
      if (typeof session.id === "string") await releaseHold(db, session.id);
      return { status: "ignored", reason: "seat hold released" };
    default:
      return { status: "ignored", reason: `event type ${event.type} is not handled` };
  }
}

export interface OrderView {
  order_id: string;
  quantity: number;
  amount: { amount: number; currency: string };
  event: { slug: string; title: string; date: string; doors: string; venue: string; address: string; min_age: number };
  ticket_name: string;
  tickets: { code: string; qr_svg: string }[];
}

/** Order + tickets for the success page; null until the webhook has recorded the order. */
export async function getOrderBySession(db: Db, stripeSessionId: string): Promise<OrderView | null> {
  const order = (await db.query("SELECT * FROM orders WHERE stripe_session_id = $1", [stripeSessionId]))[0];
  if (!order) return null;
  const info = await orderContext(db, order);
  const codes = await db.query<{ code: string }>("SELECT code FROM tickets WHERE order_id = $1 ORDER BY code", [order.id]);
  const tickets = await Promise.all(
    codes.map(async ({ code }) => ({ code, qr_svg: await QRCode.toString(code, { type: "svg", margin: 2, errorCorrectionLevel: "M" }) })),
  );
  return {
    order_id: order.id,
    quantity: order.quantity,
    amount: { amount: order.amount_cents, currency: order.currency },
    event: {
      slug: order.event_slug, title: info.title, date: info.date, doors: info.doors,
      venue: info.club_name, address: info.address, min_age: info.min_age,
    },
    ticket_name: info.type_name,
    tickets,
  };
}

async function orderContext(db: Db, order: Row): Promise<Row> {
  const row = (
    await db.query(
      `SELECT e.title, e.date, e.end_date, e.doors, e.min_age, c.name AS club_name, c.address, c.city,
              (SELECT name FROM ticket_types t WHERE t.event_slug = e.slug AND t.id = $2) AS type_name
         FROM events e JOIN clubs c ON c.slug = e.club_slug WHERE e.slug = $1`,
      [order.event_slug, order.ticket_type_id],
    )
  )[0];
  return {
    title: row?.title ?? order.event_slug, date: row?.date ?? "", end_date: row?.end_date ?? null, doors: row?.doors ?? "",
    min_age: row?.min_age ?? 18, club_name: row?.club_name ?? "", address: [row?.address, row?.city].filter(Boolean).join(", "),
    type_name: row?.type_name ?? order.ticket_type_id,
  };
}
