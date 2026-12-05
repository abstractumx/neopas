// The signed-in user's own data: profile, legal-age confirmation, tickets, deletion.
import QRCode from "qrcode";
import type { Db } from "../db";
import { AppError, badRequest } from "../errors";
import { nightDay } from "@shared/time";
import type { MyOrderDTO, UserDTO } from "@shared/types";
import { cleanName, isPlainObject } from "@shared/validation";
import { toUser, type CrmDeps } from "./auth";
import { rateLimit } from "./ratelimit";

interface AccountDeps {
  crm: CrmDeps;
  now?: Date;
}
const at = (deps: { now?: Date }) => deps.now ?? new Date();

async function reload(db: Db, id: string): Promise<UserDTO> {
  return toUser((await db.query("SELECT * FROM users WHERE id = $1", [id]))[0]);
}

/** The name is the only thing a person edits here (there is no marketing e-mail to opt into any more). */
export async function updateProfile(db: Db, user: UserDTO, input: { name?: unknown }, deps: { now?: Date } = {}): Promise<UserDTO> {
  const name = input.name === undefined ? user.name : cleanName(input.name);
  if (!name) throw badRequest("Enter your name.");
  await db.query("UPDATE users SET name = $2, updated_at = $3::timestamptz WHERE id = $1", [user.id, name, at(deps).toISOString()]);
  return reload(db, user.id);
}

/**
 * The legal-age confirmation every new account (Apple / Google) owes before it can buy. Only
 * the age: a `marketing_opt_in` that old app builds still send is ignored and changes nothing.
 */
export async function completeProfile(db: Db, user: UserDTO, input: { age_confirmed?: unknown }, deps: { now?: Date } = {}): Promise<UserDTO> {
  if (input.age_confirmed !== true) throw new AppError(400, "age_not_confirmed", "You must confirm that you are of legal age (18+).");
  const now = at(deps).toISOString();
  await db.query("UPDATE users SET age_confirmed_at = COALESCE(age_confirmed_at, $2::timestamptz), updated_at = $2::timestamptz WHERE id = $1", [user.id, now]);
  return reload(db, user.id);
}

/**
 * Deletes the account after an explicit confirmation (no password: nobody signs in with one
 * any more). User, sessions, identities and tokens go; orders stay for the books but lose
 * every personal link (user id and e-mail). Tickets already issued keep working.
 */
export async function deleteAccount(db: Db, user: UserDTO, input: { confirm?: unknown }, deps: AccountDeps): Promise<void> {
  await rateLimit(db, `delete:${user.id}`, 10, 900, at(deps));
  if (input.confirm !== true) throw badRequest("Tick the box to confirm that you want to delete your account.", "confirmation_required");
  await db.tx(async (q) => {
    await q.query("UPDATE orders SET user_id = NULL, email = '' WHERE user_id = $1", [user.id]);
    await q.query("DELETE FROM users WHERE id = $1", [user.id]); // sessions, identities, tokens cascade
  });
  try {
    await deps.crm.setOptOut(user.email);
  } catch (err) {
    console.error(`[account] CRM opt-out after deleting ${user.id} failed: ${err instanceof Error ? err.message : err}`);
  }
}

export interface AppDeleteDeps extends AccountDeps {
  /** Revokes the Apple authorization behind an app's fresh code if it belongs to `subject`; true once Apple confirmed. */
  revokeApple?: (code: string, subject: string) => Promise<boolean>;
}

/**
 * Account deletion from the app (`POST /api/v1/me/delete`). For an account linked to Sign in with
 * Apple, the app sends a fresh authorization code and Apple's tokens are revoked first, as Apple
 * asks. The account is deleted even if that fails: `apple_revoked: false` tells the app to point
 * the person to Settings, where they can remove NEOPAS from Sign in with Apple themselves.
 */
export async function deleteFromApp(db: Db, user: UserDTO, body: unknown, deps: AppDeleteDeps): Promise<{ status: "deleted"; apple_revoked: boolean }> {
  if (!isPlainObject(body)) throw badRequest("Body must be a JSON object.");
  const code = body.apple_authorization_code;
  if (code !== undefined && code !== null && (typeof code !== "string" || code.length < 1 || code.length > 2000)) {
    throw badRequest("'apple_authorization_code' must be the code Apple gave the app.");
  }
  if (body.confirm !== true) throw badRequest("Confirm that you want to delete your account.", "confirmation_required");
  let revoked = false;
  if (typeof code === "string" && deps.revokeApple) {
    const subject = (await db.query<{ subject: string }>("SELECT subject FROM identities WHERE user_id = $1 AND provider = 'apple'", [user.id]))[0]?.subject;
    if (subject) {
      try {
        revoked = await deps.revokeApple(code, subject);
      } catch (err) {
        console.error(`[account] Apple revocation for ${user.id} failed: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
  await deleteAccount(db, user, { confirm: true }, deps);
  return { status: "deleted", apple_revoked: revoked };
}

/** The caller's orders, newest first. Scoped by user id in SQL: never takes an id from the request. */
export async function listMyTickets(db: Db, userId: string, opts: { withQr?: boolean; now?: Date } = {}): Promise<MyOrderDTO[]> {
  const now = opts.now ?? new Date();
  const orders = await db.query(
    `SELECT o.id, o.created_at, o.quantity, o.amount_cents, o.currency, o.event_slug, o.ticket_type_id, o.stripe_session_id, o.kind,
            e.title, e.date, e.end_date, e.last_date, e.doors, c.name AS club_name, c.city, c.timezone,
            (SELECT name FROM ticket_types t WHERE t.event_slug = o.event_slug AND t.id = o.ticket_type_id) AS type_name
       FROM orders o
       LEFT JOIN events e ON e.slug = o.event_slug
       LEFT JOIN clubs c ON c.slug = e.club_slug
      WHERE o.user_id = $1
      ORDER BY o.created_at DESC, o.id`,
    [userId],
  );
  if (!orders.length) return [];
  const tickets = await db.query(
    "SELECT t.code, t.order_id, t.used_at, t.pass_reservation_id FROM tickets t JOIN orders o ON o.id = t.order_id WHERE o.user_id = $1 ORDER BY t.code",
    [userId],
  );
  const result: MyOrderDTO[] = [];
  for (const o of orders) {
    const mine = tickets.filter((t) => t.order_id === o.id);
    result.push({
      order_id: o.id,
      // The Stripe id the order came from; a pass reservation was not paid, so it has none.
      payment_ref: o.kind === "pass" ? null : o.stripe_session_id,
      created_at: new Date(o.created_at).toISOString(),
      quantity: o.quantity,
      amount: { amount: o.amount_cents, currency: o.currency },
      ticket_name: o.type_name ?? o.ticket_type_id,
      event: {
        slug: o.event_slug,
        title: o.title ?? o.event_slug,
        date: o.date ?? "",
        end_date: o.end_date ?? null,
        doors: o.doors || null,
        venue: o.club_name ?? "",
        city: o.city ?? "",
        past: o.last_date ? o.last_date < nightDay(now, o.timezone) : false,
      },
      tickets: await Promise.all(
        mine.map(async (t) => ({
          code: t.code,
          status: t.used_at ? ("used" as const) : ("valid" as const),
          used_at: t.used_at ? new Date(t.used_at).toISOString() : null,
          pass_entry: Boolean(t.pass_reservation_id),
          // A pass entry never gets a fixed QR: see pass-entry-code.ts.
          ...(opts.withQr && !t.pass_reservation_id ? { qr_svg: await QRCode.toString(t.code, { type: "svg", margin: 2, errorCorrectionLevel: "M" }) } : {}),
        })),
      ),
    });
  }
  return result;
}
