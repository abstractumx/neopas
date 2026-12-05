// The early-bird list of an event: joining, leaving, and which lists an account is on.
// Being on the list (or holding a pass) is what lets an account buy the early-bird ticket
// types before the public sale; the rule itself is enforced at checkout (assertOnSaleNow).
// The list is never shown to anyone but its own members: no counts, no names.
import type { Db, Queryable } from "../db";
import { AppError } from "../errors";
import { assertMayBuy } from "./checkout";
import { salePhase } from "@shared/sale";
import { nightDay } from "@shared/time";
import type { SalePhase, UserDTO } from "@shared/types";
import { isSlug } from "@shared/validation";

const notFound = () => new AppError(404, "event_not_found", "This event does not exist.");
/** The account rule of buying (backend/access.ts via assertMayBuy), with a sign-in message that fits. */
function assertMayJoin(user: UserDTO | null, signIn: string): asserts user is UserDTO {
  if (!user) throw new AppError(401, "auth_required", signIn);
  assertMayBuy(user);
}
const over = (message: string) => new AppError(409, "early_access_over", message);

/** The event's sale phase right now; throws when the list can no longer (or never could) be joined. */
async function joinablePhase(q: Queryable, slug: string, now: Date): Promise<SalePhase> {
  const event = (
    await q.query(
      "SELECT e.slug, e.last_date, e.early_opens_at, e.public_sale_at, c.timezone FROM events e JOIN clubs c ON c.slug = e.club_slug WHERE e.slug = $1",
      [slug],
    )
  )[0];
  if (!event) throw notFound();
  const phase = salePhase(event.early_opens_at, event.public_sale_at, now);
  if (phase === null) throw over("This event has no early-bird list.");
  if (phase === "public" || event.last_date < nightDay(now, event.timezone)) {
    throw over("Early access for this event is over.");
  }
  return phase;
}

/**
 * Puts the account on the event's early-bird list. Same account rule as buying (signed in,
 * e-mail confirmed, legal age confirmed), no payment. Allowed while early access is announced
 * or open; joining twice changes nothing.
 */
export async function joinEarlyBirds(db: Db, user: UserDTO | null, eventSlug: unknown, deps: { now?: Date } = {}): Promise<{ joined: true }> {
  assertMayJoin(user, "Sign in to join the early-bird list.");
  if (!isSlug(eventSlug)) throw notFound();
  const now = deps.now ?? new Date();
  await joinablePhase(db, eventSlug, now);
  await db.query(
    "INSERT INTO early_bird_signups (event_slug, user_id, created_at) VALUES ($1, $2, $3::timestamptz) ON CONFLICT (event_slug, user_id) DO NOTHING",
    [eventSlug, user.id, now.toISOString()],
  );
  return { joined: true };
}

/** Takes the account off the list. Always possible, whatever the phase; leaving twice changes nothing. */
export async function leaveEarlyBirds(db: Db, user: UserDTO | null, eventSlug: unknown): Promise<{ joined: false }> {
  if (!user) throw new AppError(401, "auth_required", "Sign in to continue.");
  if (!isSlug(eventSlug)) throw notFound();
  if (!(await db.query("SELECT 1 FROM events WHERE slug = $1", [eventSlug])).length) throw notFound();
  await db.query("DELETE FROM early_bird_signups WHERE event_slug = $1 AND user_id = $2", [eventSlug, user.id]);
  return { joined: false };
}

/** Slugs of the events whose list the caller is on, latest first. Only ever the caller's own. */
export async function listMyEarlyBirds(q: Queryable, user: UserDTO | null): Promise<{ events: string[] }> {
  assertMayJoin(user, "Sign in to continue.");
  const rows = await q.query<{ event_slug: string }>(
    "SELECT event_slug FROM early_bird_signups WHERE user_id = $1 ORDER BY created_at DESC, event_slug LIMIT 500",
    [user.id],
  );
  return { events: rows.map((r) => r.event_slug) };
}
