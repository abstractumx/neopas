// Reserving entry with a pass, and cancelling. A reservation is a normal ticket (order of
// kind 'pass', amount 0) so the door scanner and "My tickets" need no special case. It takes
// one pass seat of the event AND one seat of the pass ticket type, and one slot of the
// pass's monthly cap; all three are checked and written under row locks in one transaction.
import type { Db, Row } from "../db";
import { AppError } from "../errors";
import { newId, newTicketCode } from "../security";
import { assertMayBuy, assertOnSaleNow } from "./checkout";
import { calendarDay, nightDay, zonedIso } from "@shared/time";
import type { PassReservationResultDTO, UserDTO } from "@shared/types";
import { isPlainObject, isSlug } from "@shared/validation";

export type ReservationResult = PassReservationResultDTO;

/**
 * Last moment a reservation can be cancelled: N hours before doors, venue time. Without a
 * doors time the event day's start (00:00) stands in, which errs on the strict side.
 */
export function cancelDeadline(event: Row, cancelHours: number): Date {
  const start = new Date(zonedIso(event.date, event.doors || "00:00", event.timezone));
  return new Date(start.getTime() - cancelHours * 3600_000);
}

const refuse = (status: number, code: string, message: string) => new AppError(status, code, message);

export async function reserveWithPass(db: Db, user: UserDTO | null, eventSlug: unknown, body: unknown, deps: { now?: Date } = {}): Promise<ReservationResult> {
  assertMayBuy(user);
  if (!isSlug(eventSlug)) throw refuse(404, "event_not_found", "This event does not exist.");
  const ageConfirmed = isPlainObject(body) && body.age_confirmed === true;
  const now = deps.now ?? new Date();

  return db.tx(async (q) => {
    // Lock order: pass, event, ticket type. The pass lock serialises one holder's own
    // reservations (monthly cap); the event and type locks serialise everyone's (seats).
    const pass = (
      await q.query(
        `SELECT * FROM passes WHERE user_id = $1 AND NOT needs_refund AND valid_from <= $2::timestamptz AND valid_until > $2::timestamptz
          ORDER BY valid_until DESC LIMIT 1 FOR UPDATE`,
        [user.id, now.toISOString()],
      )
    )[0];
    if (!pass) throw refuse(403, "no_active_pass", "You need an active pass to reserve. See the passes page.");

    const event = (
      await q.query(
        `SELECT e.slug, e.title, e.date, e.last_date, e.min_age, e.pass_seats, e.pass_ticket_type, e.pass_reserved,
                e.early_opens_at, e.public_sale_at, c.pass_fee_percent, c.timezone, c.currency,
                (c.pass_accepted AND c.currency = (SELECT currency FROM pass_config WHERE id)) AS covered
           FROM events e JOIN clubs c ON c.slug = e.club_slug WHERE e.slug = $1 FOR UPDATE OF e`,
        [eventSlug],
      )
    )[0];
    if (!event) throw refuse(404, "event_not_found", "This event does not exist.");
    if (event.last_date < nightDay(now, event.timezone)) throw refuse(409, "event_past", "This event is over.");
    // Covered = the venue opted in and is paid in the pass currency. (Not tied to passes being
    // on sale: a holder keeps reserving if sales are paused.)
    if (!event.covered || event.pass_seats <= 0 || !event.pass_ticket_type) {
      throw refuse(409, "pass_not_accepted", "This event does not take pass reservations.");
    }
    if (event.min_age > 18 && !ageConfirmed) {
      throw refuse(400, "age_not_confirmed", `This event is ${event.min_age}+. Confirm that you are at least ${event.min_age}.`);
    }
    // Validity is compared in calendar days of the venue: the event's (first) day must fall
    // on or between the days the pass starts and ends there.
    const firstDay = calendarDay(new Date(pass.valid_from), event.timezone);
    const lastDay = calendarDay(new Date(pass.valid_until), event.timezone);
    if (event.date < firstDay || event.date > lastDay) {
      throw refuse(409, "outside_pass_validity", `Your pass is valid until ${lastDay}; this event is on ${event.date}.`);
    }
    const already = await q.query("SELECT 1 FROM pass_reservations WHERE user_id = $1 AND event_slug = $2 AND cancelled_at IS NULL", [user.id, event.slug]);
    if (already.length) throw refuse(409, "already_reserved", "You already have a reservation for this event.");

    // The cap bucket is the calendar month of the event day in the venue's timezone.
    const month = (event.date as string).slice(0, 7);
    const used = (
      await q.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM pass_reservations WHERE pass_id = $1 AND month = $2 AND cancelled_at IS NULL", [pass.id, month])
    )[0].n;
    if (used >= pass.events_per_month) {
      throw refuse(409, "monthly_cap_reached", `Your pass covers ${pass.events_per_month} event(s) per calendar month and ${month} is full.`);
    }
    if (event.pass_reserved >= event.pass_seats) throw refuse(409, "pass_seats_taken", "All pass places for this event are taken.");

    const type = (
      await q.query("SELECT id, capacity, sold, price_cents, early_bird FROM ticket_types WHERE event_slug = $1 AND id = $2 FOR UPDATE", [event.slug, event.pass_ticket_type])
    )[0];
    // Early birds: a pass place is a seat of the pass ticket type, so it follows that type's
    // sale phase. Nothing before early access opens; during it only if that type is an
    // early-bird type (a pass holder has early access); everything from the public sale on.
    if (type) await assertOnSaleNow(q, event, type, user.id, now);
    const held = type
      ? (
          await q.query<{ held: number }>(
            "SELECT COALESCE(SUM(quantity), 0)::int AS held FROM checkout_holds WHERE event_slug = $1 AND ticket_type_id = $2 AND expires_at > $3::timestamptz",
            [event.slug, type.id, now.toISOString()],
          )
        )[0].held
      : 0;
    if (!type || type.capacity - type.sold - held < 1) throw refuse(409, "pass_seats_taken", "This event is sold out, so no pass places are left.");

    await q.query("UPDATE ticket_types SET sold = sold + 1 WHERE event_slug = $1 AND id = $2", [event.slug, type.id]);
    await q.query("UPDATE events SET pass_reserved = pass_reserved + 1 WHERE slug = $1", [event.slug]);

    // The venue's fee for this entry is fixed now; it becomes owed only if the ticket is scanned.
    const fee = Math.round((type.price_cents * event.pass_fee_percent) / 100);
    const id = newId("pres");
    const orderId = newId("ord");
    const code = newTicketCode();
    await q.query(
      `INSERT INTO orders (id, stripe_session_id, email, event_slug, ticket_type_id, quantity, amount_cents, currency, age_confirmed, user_id, kind, created_at)
       VALUES ($1, $2, $3, $4, $5, 1, 0, $6, TRUE, $7, 'pass', $8::timestamptz)`,
      [orderId, `pass_reservation:${id}`, user.email, event.slug, type.id, event.currency, user.id, now.toISOString()],
    );
    await q.query("INSERT INTO tickets (code, order_id, event_slug, ticket_type_id, pass_reservation_id) VALUES ($1,$2,$3,$4,$5)", [
      code, orderId, event.slug, type.id, id,
    ]);
    await q.query(
      `INSERT INTO pass_reservations (id, pass_id, user_id, event_slug, month, order_id, ticket_code, created_at, fee_cents, currency)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9,$10)`,
      [id, pass.id, user.id, event.slug, month, orderId, code, now.toISOString(), fee, event.currency],
    );
    return { id, event: event.slug, ticket_code: code, month, used_this_month: used + 1, events_per_month: pass.events_per_month };
  });
}

/**
 * Cancels the caller's reservation for an event: allowed until the cutoff before doors and
 * only while the ticket is unused. Frees the pass seat, the general seat and the cap slot.
 */
export async function cancelPassReservation(db: Db, user: UserDTO | null, eventSlug: unknown, deps: { now?: Date; cancelHours: number }): Promise<{ event: string }> {
  if (!user) throw refuse(401, "auth_required", "Sign in to continue.");
  if (!isSlug(eventSlug)) throw refuse(404, "reservation_not_found", "You have no reservation for this event.");
  const now = deps.now ?? new Date();
  return db.tx(async (q) => {
    const res: Row | undefined = (
      await q.query("SELECT * FROM pass_reservations WHERE user_id = $1 AND event_slug = $2 AND cancelled_at IS NULL FOR UPDATE", [user.id, eventSlug])
    )[0];
    if (!res) throw refuse(404, "reservation_not_found", "You have no reservation for this event.");
    const event = (
      await q.query("SELECT e.date, e.doors, c.timezone FROM events e JOIN clubs c ON c.slug = e.club_slug WHERE e.slug = $1 FOR UPDATE OF e", [eventSlug])
    )[0];
    if (event && now > cancelDeadline(event, deps.cancelHours)) {
      throw refuse(409, "cancel_too_late", `Reservations can be cancelled until ${deps.cancelHours} hours before doors. This one still counts toward your monthly cap.`);
    }
    // Only an unused ticket can go; the DELETE is the check.
    const removed = await q.query("DELETE FROM tickets WHERE code = $1 AND used_at IS NULL RETURNING ticket_type_id", [res.ticket_code]);
    if (!removed.length) throw refuse(409, "already_used", "This reservation was already used at the door.");
    await q.query("DELETE FROM orders WHERE id = $1 AND kind = 'pass'", [res.order_id]);
    await q.query("UPDATE ticket_types SET sold = GREATEST(sold - 1, 0) WHERE event_slug = $1 AND id = $2", [eventSlug, removed[0].ticket_type_id]);
    await q.query("UPDATE events SET pass_reserved = GREATEST(pass_reserved - 1, 0) WHERE slug = $1", [eventSlug]);
    await q.query("UPDATE pass_reservations SET cancelled_at = $2::timestamptz WHERE id = $1", [res.id, now.toISOString()]);
    return { event: eventSlug };
  });
}
