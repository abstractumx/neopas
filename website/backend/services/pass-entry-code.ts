// The live entry code of a pass reservation. A pass ticket is never a fixed QR: at the door
// the holder opens the code, which is signed by the server, works for under a minute and is
// replaced by a new one while the screen stays open. A screenshot or a forwarded picture is
// therefore useless moments later, and the first valid scan uses the entry up for good.
import QRCode from "qrcode";
import { authSecret } from "../access";
import type { Db } from "../db";
import { AppError, notConfigured } from "../errors";
import { hmacHex, safeEqual } from "../security";
import { assertMayBuy } from "./checkout";
import { nightDay } from "@shared/time";
import type { PassCodeDTO, PassEntryCodeDTO, UserDTO } from "@shared/types";
import { getActivePassRow } from "./passes";
import { isSlug, normalizeTicketCode } from "@shared/validation";

/** How long one code works. The screens ask for a new one well before that. */
export const ENTRY_CODE_SECONDS = 45;
const PREFIX = "P1";

const sign = (secret: string, ticket: string, exp: number) => hmacHex(secret, `pass-entry:${ticket}:${exp}`).slice(0, 32);

export function makeEntryCode(ticketCode: string, now: Date, secret: string): { code: string; expiresAt: Date } {
  const exp = Math.floor(now.getTime() / 1000) + ENTRY_CODE_SECONDS;
  return { code: `${PREFIX}.${ticketCode}.${exp}.${sign(secret, ticketCode, exp)}`, expiresAt: new Date(exp * 1000) };
}

export const looksLikeEntryCode = (raw: string) => raw.trim().startsWith(`${PREFIX}.`);

/** The ticket code inside a live code, or why it is refused. Never trusts anything unsigned. */
export function readEntryCode(raw: string, now: Date, secret: string | undefined): { ticket: string } | { problem: "invalid" | "expired" } {
  const [prefix, ticketRaw, expRaw, sig, ...rest] = raw.trim().split(".");
  const ticket = normalizeTicketCode(ticketRaw);
  if (prefix !== PREFIX || !ticket || !expRaw || !/^\d{1,12}$/.test(expRaw) || !sig || rest.length || !secret) return { problem: "invalid" };
  const exp = Number(expRaw);
  if (!safeEqual(sig, sign(secret, ticket, exp))) return { problem: "invalid" };
  return exp > now.getTime() / 1000 ? { ticket } : { problem: "expired" };
}

const refuse = (status: number, code: string, message: string) => new AppError(status, code, message);

/**
 * A fresh live code for the caller's own reservation at this event. Only on the day(s) of the
 * event (venue time, a night counts until the morning), only while the entry is unused.
 */
export async function issueEntryCode(db: Db, user: UserDTO | null, eventSlug: unknown, deps: { now?: Date; secret?: string } = {}): Promise<PassEntryCodeDTO> {
  assertMayBuy(user);
  const secret = deps.secret ?? authSecret();
  if (!secret) throw notConfigured("AUTH_SECRET", "Pass entry codes");
  if (!isSlug(eventSlug)) throw refuse(404, "reservation_not_found", "You have no reservation for this event.");
  const now = deps.now ?? new Date();
  const row = (
    await db.query(
      `SELECT r.ticket_code, t.used_at, e.date, e.last_date, c.timezone
         FROM pass_reservations r
         JOIN tickets t ON t.code = r.ticket_code
         JOIN events e ON e.slug = r.event_slug
         JOIN clubs c ON c.slug = e.club_slug
        WHERE r.user_id = $1 AND r.event_slug = $2 AND r.cancelled_at IS NULL`,
      [user!.id, eventSlug],
    )
  )[0];
  if (!row) throw refuse(404, "reservation_not_found", "You have no reservation for this event.");
  if (row.used_at) throw refuse(409, "entry_used", "This entry has already been used.");
  const today = nightDay(now, row.timezone);
  if (today < row.date) throw refuse(409, "entry_not_open", "The entry code opens on the day of the event. Show it at the door when you arrive.");
  if (today > row.last_date) throw refuse(409, "event_past", "This event is over.");
  const { code, expiresAt } = makeEntryCode(row.ticket_code, now, secret);
  return {
    code,
    expires_at: expiresAt.toISOString(),
    valid_seconds: ENTRY_CODE_SECONDS,
    qr_svg: await QRCode.toString(code, { type: "svg", margin: 2, errorCorrectionLevel: "M" }),
  };
}

// ---- The holder's personal pass QR -------------------------------------------------------
// One live code per account, not per event: the person opens it at any door, the scanner
// finds their valid pass and their reservation for the event being scanned. Same rules as the
// per-event code: signed, under a minute, replaced while the screen is open.
const HOLDER_PREFIX = "M1";
const signHolder = (secret: string, userId: string, exp: number) => hmacHex(secret, `pass-holder:${userId}:${exp}`).slice(0, 32);
const USER_ID = /^usr_[A-Za-z0-9]{1,64}$/;

export function makeHolderCode(userId: string, now: Date, secret: string): { code: string; expiresAt: Date } {
  const exp = Math.floor(now.getTime() / 1000) + ENTRY_CODE_SECONDS;
  return { code: `${HOLDER_PREFIX}.${userId}.${exp}.${signHolder(secret, userId, exp)}`, expiresAt: new Date(exp * 1000) };
}

export const looksLikeHolderCode = (raw: string) => raw.trim().startsWith(`${HOLDER_PREFIX}.`);

/** The account inside a personal pass code, or why it is refused. Never trusts anything unsigned. */
export function readHolderCode(raw: string, now: Date, secret: string | undefined): { user: string } | { problem: "invalid" | "expired" } {
  const [prefix, user, expRaw, sig, ...rest] = raw.trim().split(".");
  if (prefix !== HOLDER_PREFIX || !user || !USER_ID.test(user) || !expRaw || !/^\d{1,12}$/.test(expRaw) || !sig || rest.length || !secret) return { problem: "invalid" };
  const exp = Number(expRaw);
  if (!safeEqual(sig, signHolder(secret, user, exp))) return { problem: "invalid" };
  return exp > now.getTime() / 1000 ? { user } : { problem: "expired" };
}

/** A fresh personal pass code for the signed-in account (confirmed and of age), with its pass if any. */
export async function issueHolderCode(db: Db, user: UserDTO | null, deps: { now?: Date; secret?: string } = {}): Promise<PassCodeDTO> {
  assertMayBuy(user);
  const secret = deps.secret ?? authSecret();
  if (!secret) throw notConfigured("AUTH_SECRET", "Pass entry codes");
  const now = deps.now ?? new Date();
  const pass = await getActivePassRow(db, user!.id, now);
  const { code, expiresAt } = makeHolderCode(user!.id, now, secret);
  return {
    code,
    expires_at: expiresAt.toISOString(),
    valid_seconds: ENTRY_CODE_SECONDS,
    qr_svg: await QRCode.toString(code, { type: "svg", margin: 2, errorCorrectionLevel: "M" }),
    pass: pass ? { name: pass.plan_name, lifetime: Boolean(pass.lifetime), valid_until: new Date(pass.valid_until).toISOString() } : null,
  };
}
