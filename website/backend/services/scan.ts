// Door scanning: staff PIN session + one-time ticket validation.
import type { Db } from "../db";
import { AppError, badRequest, notConfigured } from "../errors";
import { hmacHex, safeEqual } from "../security";
import type { ScanResult } from "@shared/types";
import { isSlug, normalizeTicketCode } from "@shared/validation";
import { authSecret } from "../access";
import { looksLikeEntryCode, looksLikeHolderCode, readEntryCode, readHolderCode } from "./pass-entry-code";
import { getActivePassRow } from "./passes";
import { recordPassEntry } from "./pass-entries";

export const STAFF_COOKIE = "staff_session";
export const STAFF_SESSION_SECONDS = 12 * 3600;

export function checkPin(pin: unknown, staffPin: string | undefined): void {
  if (!staffPin) throw notConfigured("STAFF_PIN", "Door scanning");
  if (typeof pin !== "string" || !pin || pin.length > 64 || !safeEqual(pin, staffPin)) {
    throw new AppError(401, "wrong_pin", "Wrong PIN.");
  }
}

/** Session token: "<expiry>.<hmac>" keyed with the PIN, so changing the PIN logs everyone out. */
export function makeStaffToken(staffPin: string, now: Date = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000) + STAFF_SESSION_SECONDS;
  return `${exp}.${hmacHex(`staff-session:${staffPin}`, String(exp))}`;
}

export function isStaffToken(token: string | undefined, staffPin: string | undefined, now: Date = new Date()): boolean {
  if (!token || !staffPin) return false;
  const [exp, sig] = token.split(".");
  if (!exp || !sig || !/^\d+$/.test(exp)) return false;
  return safeEqual(sig, hmacHex(`staff-session:${staffPin}`, exp)) && Number(exp) > now.getTime() / 1000;
}

const iso = (v: unknown) => new Date(v as string | Date).toISOString();

/**
 * Marks the ticket used if (and only if) it is an unused ticket for this event. A bought
 * ticket is scanned by its code. A pass entry is accepted only through its live code (signed,
 * under a minute old): the bare code of a pass ticket, typed or from a picture, is refused.
 */
export async function scanTicket(db: Db, rawCode: unknown, event: unknown, now: Date = new Date(), secret: string | undefined = authSecret()): Promise<ScanResult> {
  if (!isSlug(event)) throw badRequest("'event' must be an event slug.");
  if (typeof rawCode !== "string" || !rawCode.trim() || rawCode.length > 200) throw badRequest("'code' must be a non-empty string.");
  let live = false;
  let code: string | null;
  if (looksLikeEntryCode(rawCode)) {
    const read = readEntryCode(rawCode, now, secret);
    if ("problem" in read) return read.problem === "expired" ? { result: "expired_code" } : { result: "unknown" };
    code = read.ticket;
    live = true;
  } else if (looksLikeHolderCode(rawCode)) {
    // The holder's personal QR: find their valid pass, then their reservation for this event,
    // and admit it exactly like that reservation's own live code.
    const read = readHolderCode(rawCode, now, secret);
    if ("problem" in read) return read.problem === "expired" ? { result: "expired_code" } : { result: "unknown" };
    if (!(await getActivePassRow(db, read.user, now))) return { result: "no_pass" };
    const reservation = (
      await db.query("SELECT ticket_code FROM pass_reservations WHERE user_id = $1 AND event_slug = $2 AND cancelled_at IS NULL", [read.user, event])
    )[0];
    if (!reservation) return { result: "no_reservation" };
    code = reservation.ticket_code as string;
    live = true;
  } else {
    code = normalizeTicketCode(rawCode);
  }
  if (!code) return { result: "unknown" };

  // Single atomic statement: two scanners racing on the same code cannot both win. A pass
  // ticket also records the fee owed to the venue, in the same transaction, exactly once.
  const marked = await db.tx(async (q) => {
    const rows = await q.query(
      `UPDATE tickets SET used_at = $3::timestamptz
        WHERE code = $1 AND event_slug = $2 AND used_at IS NULL AND (pass_reservation_id IS NOT NULL) = $4
       RETURNING used_at, ticket_type_id, pass_reservation_id`,
      [code, event, now.toISOString(), live],
    );
    if (rows[0]?.pass_reservation_id) {
      await recordPassEntry(q, { ticketCode: code, reservationId: rows[0].pass_reservation_id, scannedAt: now });
    }
    return rows;
  });
  if (marked.length) {
    return {
      result: "valid", used_at: iso(marked[0].used_at), ticket_type: marked[0].ticket_type_id,
      ...(marked[0].pass_reservation_id ? { pass: true } : {}),
    };
  }

  const ticket = (await db.query("SELECT event_slug, used_at, pass_reservation_id FROM tickets WHERE code = $1", [code]))[0];
  if (!ticket) return { result: "unknown" };
  // A live code wrapped around a bought ticket's code was never issued by us.
  if (live && !ticket.pass_reservation_id) return { result: "unknown" };
  if (ticket.event_slug !== event) return { result: "wrong_event", ticket_event: ticket.event_slug };
  if (ticket.used_at) return { result: "already_used", used_at: iso(ticket.used_at) };
  return { result: "live_code_required" };
}
