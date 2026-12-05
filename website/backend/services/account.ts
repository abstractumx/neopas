// The signed-in user's own data: profile, consents, password, tickets, deletion.
import QRCode from "qrcode";
import type { Db } from "../db";
import { AppError, badRequest } from "../errors";
import { hashPassword, verifyPassword } from "../password";
import { nightDay } from "@shared/time";
import type { MyOrderDTO, UserDTO } from "@shared/types";
import { cleanName, passwordProblem } from "@shared/validation";
import { createSession, syncMarketing, toUser, type CrmDeps } from "./auth";
import { rateLimit } from "./ratelimit";

interface AccountDeps {
  crm: CrmDeps;
  now?: Date;
}
const at = (deps: { now?: Date }) => deps.now ?? new Date();

async function reload(db: Db, id: string): Promise<UserDTO> {
  return toUser((await db.query("SELECT * FROM users WHERE id = $1", [id]))[0]);
}

export async function updateProfile(db: Db, user: UserDTO, input: { name?: unknown; marketing_opt_in?: unknown }, deps: AccountDeps): Promise<UserDTO> {
  const now = at(deps).toISOString();
  const name = input.name === undefined ? user.name : cleanName(input.name);
  if (!name) throw badRequest("Enter your name.");
  const optIn = input.marketing_opt_in === undefined ? user.marketing_opt_in : input.marketing_opt_in === true;
  await db.query(
    `UPDATE users SET name = $2, marketing_opt_in = $3,
            marketing_changed_at = CASE WHEN marketing_opt_in <> $3 THEN $4::timestamptz ELSE marketing_changed_at END,
            updated_at = $4::timestamptz WHERE id = $1`,
    [user.id, name, optIn, now],
  );
  const updated = await reload(db, user.id);
  await syncMarketing(updated, deps, user.marketing_opt_in);
  return updated;
}

/** For accounts created through Google / Apple: the legal-age confirmation the sign-up form collects. */
export async function completeProfile(db: Db, user: UserDTO, input: { age_confirmed?: unknown; marketing_opt_in?: unknown }, deps: AccountDeps): Promise<UserDTO> {
  if (input.age_confirmed !== true) throw new AppError(400, "age_not_confirmed", "You must confirm that you are of legal age (18+).");
  const now = at(deps).toISOString();
  const optIn = input.marketing_opt_in === true;
  await db.query(
    `UPDATE users SET age_confirmed_at = COALESCE(age_confirmed_at, $2::timestamptz), marketing_opt_in = $3,
            marketing_changed_at = $2::timestamptz, updated_at = $2::timestamptz WHERE id = $1`,
    [user.id, now, optIn],
  );
  const updated = await reload(db, user.id);
  await syncMarketing(updated, deps, user.marketing_opt_in);
  return updated;
}

/** Changes (or, for Google / Apple accounts, sets) the password and signs every device out. Returns a fresh session for this one. */
export async function changePassword(db: Db, user: UserDTO, input: { current?: unknown; next?: unknown }, deps: { now?: Date } = {}) {
  const now = at(deps);
  await rateLimit(db, `password:${user.id}`, 10, 900, now);
  const row = (await db.query("SELECT password_hash FROM users WHERE id = $1", [user.id]))[0];
  if (row.password_hash && !(typeof input.current === "string" && (await verifyPassword(input.current, row.password_hash)))) {
    throw new AppError(403, "wrong_password", "Your current password is not correct.");
  }
  const problem = passwordProblem(input.next);
  if (problem) throw badRequest(problem, "weak_password");
  const hash = await hashPassword(input.next as string);
  return db.tx(async (q) => {
    await q.query("UPDATE users SET password_hash = $2, updated_at = $3::timestamptz WHERE id = $1", [user.id, hash, now.toISOString()]);
    await q.query("DELETE FROM sessions WHERE user_id = $1", [user.id]);
    await q.query("DELETE FROM auth_tokens WHERE user_id = $1", [user.id]);
    return createSession(q, user.id, "cookie", now);
  });
}

/**
 * Deletes the account: user, sessions, identities and tokens go; orders stay for the books
 * but lose every personal link (user id and e-mail). Tickets already issued keep working.
 */
export async function deleteAccount(db: Db, user: UserDTO, input: { password?: unknown; confirm?: unknown }, deps: AccountDeps): Promise<void> {
  await rateLimit(db, `delete:${user.id}`, 10, 900, at(deps));
  const row = (await db.query("SELECT password_hash FROM users WHERE id = $1", [user.id]))[0];
  if (row?.password_hash) {
    if (!(typeof input.password === "string" && (await verifyPassword(input.password, row.password_hash)))) {
      throw new AppError(403, "wrong_password", "Your password is not correct.");
    }
  } else if (input.confirm !== true) {
    throw badRequest("Tick the box to confirm that you want to delete your account.", "confirmation_required");
  }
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

/** The caller's orders, newest first. Scoped by user id in SQL: never takes an id from the request. */
export async function listMyTickets(db: Db, userId: string, opts: { withQr?: boolean; now?: Date } = {}): Promise<MyOrderDTO[]> {
  const now = opts.now ?? new Date();
  const orders = await db.query(
    `SELECT o.id, o.created_at, o.quantity, o.amount_cents, o.currency, o.event_slug, o.ticket_type_id,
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
