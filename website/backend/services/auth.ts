// Accounts: sessions and sign-in with Google / Apple (the only ways in since 2026-12-05,
// when e-mail + password accounts were closed and the site stopped sending e-mail). No HTTP
// and no third-party calls in here, which is what lets the tests run every flow against PGlite.
import { randomBytes } from "node:crypto";
import type { Db, Queryable, Row } from "../db";
import { AppError, badRequest } from "../errors";
import { newId, randomToken, sha256Hex } from "../security";
import type { AgeGroup, OAuthProvider, ProfileDTO, SessionDTO, UserDTO, VenueType } from "@shared/types";
import { AGE_GROUPS, cleanName, isPlainObject, NIGHT_TYPES, normalizeEmail } from "@shared/validation";

export const SESSION_DAYS = 30;

export type SessionKind = "cookie" | "bearer";

export interface CrmDeps {
  /** Set agency_opt_in=false if the contact exists. */
  setOptOut(email: string): Promise<void>;
}

export interface AuthDeps {
  now?: Date;
}

/** What a provider told us after its ID token was validated. */
export interface VerifiedIdentity {
  provider: OAuthProvider;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string;
}

export interface IssuedSession {
  token: string;
  expiresAt: Date;
  user: UserDTO;
}

const iso = (v: unknown) => new Date(v as string | Date).toISOString();
const at = (deps: { now?: Date }) => deps.now ?? new Date();

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The taste answers kept on the users row. */
export function toProfile(row: Row): ProfileDTO {
  return {
    genres: strings(row.genres),
    age_group: AGE_GROUPS.includes(row.age_group) ? (row.age_group as AgeGroup) : null,
    night_types: strings(row.night_types).filter((t): t is VenueType => (NIGHT_TYPES as readonly string[]).includes(t)),
    cities: strings(row.cities),
    completed: row.profile_completed_at != null,
  };
}

export function toUser(row: Row): UserDTO {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    email_verified: row.email_verified_at != null,
    age_confirmed: row.age_confirmed_at != null,
    marketing_opt_in: Boolean(row.marketing_opt_in),
    // Only accounts made before e-mail sign-up closed can have one; it no longer signs anyone in.
    has_password: row.password_hash != null,
    created_at: iso(row.created_at),
    profile: toProfile(row),
  };
}

export function toSessionDTO(s: IssuedSession): SessionDTO {
  return { token: s.token, expires_at: s.expiresAt.toISOString(), user: s.user };
}

async function userRow(q: Queryable, id: string): Promise<Row> {
  return (await q.query("SELECT * FROM users WHERE id = $1", [id]))[0];
}

/** The closed e-mail + password routes (kept for old app builds) answer with this. */
export const EMAIL_ACCOUNTS_CLOSED = { code: "email_accounts_closed", message: "E-mail accounts are closed: sign in with Apple." } as const;

// ---------------------------------------------------------------- sessions

/** Always a brand-new token: signing in never reuses an existing session (rotation). */
export async function createSession(q: Queryable, userId: string, kind: SessionKind, now: Date = new Date()): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken();
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await q.query("INSERT INTO sessions (id, token_hash, user_id, kind, created_at, expires_at) VALUES ($1,$2,$3,$4,$5::timestamptz,$6::timestamptz)", [
    newId("ses"), sha256Hex(token), userId, kind, now.toISOString(), expiresAt.toISOString(),
  ]);
  return { token, expiresAt };
}

/** The user behind a session token, or null if the token is unknown, expired or revoked. */
export async function getSessionUser(q: Queryable, token: string | null | undefined, now: Date = new Date()): Promise<UserDTO | null> {
  if (!token || token.length > 200) return null;
  const row = (
    await q.query(
      "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > $2::timestamptz",
      [sha256Hex(token), now.toISOString()],
    )
  )[0];
  return row ? toUser(row) : null;
}

export async function revokeSession(q: Queryable, token: string | null | undefined): Promise<void> {
  if (token) await q.query("DELETE FROM sessions WHERE token_hash = $1", [sha256Hex(token)]);
}

async function issue(q: Queryable, userId: string, kind: SessionKind, now: Date): Promise<IssuedSession> {
  await q.query("DELETE FROM sessions WHERE expires_at <= $1::timestamptz", [now.toISOString()]);
  const session = await createSession(q, userId, kind, now);
  return { ...session, user: toUser(await userRow(q, userId)) };
}

/** Once an e-mail address is proven, earlier guest orders paid with it belong to the account. */
async function becameVerified(q: Queryable, userId: string, email: string): Promise<void> {
  await q.query("UPDATE orders SET user_id = $1 WHERE user_id IS NULL AND email = $2", [userId, email]);
}

// ---------------------------------------------------------------- Google / Apple

/**
 * Signs in with an identity a provider has vouched for.
 *  1. Known (provider, subject): that account.
 *  2. Otherwise the provider must assert a verified e-mail. An account with that e-mail is
 *     linked rather than duplicated (this is how an account made with e-mail + password before
 *     those closed gets back in). If that account was never verified, whoever created it did
 *     not prove the address, so its password and sessions are dropped before linking.
 *  3. No such account: a new, already verified one. Age confirmation is still to be given.
 */
export async function signInWithIdentity(db: Db, identity: VerifiedIdentity, deps: AuthDeps, kind: SessionKind = "cookie"): Promise<IssuedSession & { created: boolean }> {
  const now = at(deps);
  if (!identity.subject) throw new AppError(400, "oauth_failed", "Sign-in did not complete. Please try again.");
  const email = normalizeEmail(identity.email);
  // Apple shares the person's name only on their first authorisation: keep it if the account has none yet.
  const name = cleanName(identity.name);
  const fillName = async (q: Queryable, userId: string) => {
    if (name) await q.query("UPDATE users SET name = $2, updated_at = $3::timestamptz WHERE id = $1 AND name = ''", [userId, name, now.toISOString()]);
  };
  return db.tx(async (q) => {
    const known = (await q.query("SELECT user_id FROM identities WHERE provider = $1 AND subject = $2", [identity.provider, identity.subject]))[0];
    if (known) {
      await fillName(q, known.user_id);
      return { ...(await issue(q, known.user_id, kind, now)), created: false };
    }

    if (!email || !identity.emailVerified) {
      throw new AppError(403, "oauth_email_unverified", "That account has no verified e-mail address, so it cannot be used to sign in here.");
    }
    let created = false;
    let userId: string;
    const existing = (await q.query("SELECT id, email_verified_at FROM users WHERE email = $1", [email]))[0];
    if (existing) {
      userId = existing.id;
      await fillName(q, userId);
      if (!existing.email_verified_at) {
        await q.query("UPDATE users SET password_hash = NULL, email_verified_at = $2::timestamptz, updated_at = $2::timestamptz WHERE id = $1", [userId, now.toISOString()]);
        await q.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
        await q.query("DELETE FROM auth_tokens WHERE user_id = $1", [userId]);
      }
    } else {
      created = true;
      userId = newId("usr");
      await q.query(
        "INSERT INTO users (id, email, email_verified_at, name, created_at, updated_at) VALUES ($1,$2,$3::timestamptz,$4,$3::timestamptz,$3::timestamptz)",
        [userId, email, now.toISOString(), cleanName(identity.name)],
      );
    }
    await q.query("INSERT INTO identities (provider, subject, user_id, email, created_at) VALUES ($1,$2,$3,$4,$5::timestamptz)", [
      identity.provider, identity.subject, userId, email, now.toISOString(),
    ]);
    await becameVerified(q, userId, email);
    return { ...(await issue(q, userId, kind, now)), created };
  });
}

// ---------------------------------------------------------------- development only

/**
 * A brand-new account that may buy at once (verified, legal age confirmed), signed in: what the
 * iPhone app's automated UI tests use instead of a real Apple ID. Never in production: the
 * caller passes `production` and gets 404 `not_found` there, with nothing created.
 */
export async function createDevAccount(
  db: Db,
  body: unknown,
  deps: AuthDeps & { production: boolean },
  kind: SessionKind = "bearer",
): Promise<IssuedSession> {
  if (deps.production) throw new AppError(404, "not_found", "Not found.");
  if (!isPlainObject(body)) throw badRequest("Body must be a JSON object.");
  if (body.name !== undefined && body.name !== null && typeof body.name !== "string") throw badRequest("'name' must be a string.");
  const now = at(deps);
  const userId = newId("usr");
  return db.tx(async (q) => {
    await q.query(
      `INSERT INTO users (id, email, email_verified_at, age_confirmed_at, name, created_at, updated_at)
       VALUES ($1,$2,$3::timestamptz,$3::timestamptz,$4,$3::timestamptz,$3::timestamptz)`,
      [userId, `dev-${randomBytes(8).toString("hex")}@example.test`, now.toISOString(), cleanName(body.name) || "Test Buyer"],
    );
    return issue(q, userId, kind, now);
  });
}
