// Accounts: sign-up, e-mail verification, sign-in, sessions, password reset and linking of
// Google / Apple identities. No HTTP and no third-party calls in here: e-mail and CRM are
// passed in, which is what lets the tests run every flow against PGlite.
import type { Db, Queryable, Row } from "../db";
import { AppError, badRequest } from "../errors";
import { fakePasswordCheck, hashPassword, verifyPassword } from "../password";
import { newEmailCode, newId, randomToken, safeEqual, sha256Hex } from "../security";
import { authEmail, CODE_MINUTES } from "./auth-emails";
import { rateLimit } from "./ratelimit";
import type { TicketEmail } from "./tickets";
import type { AgeGroup, OAuthProvider, ProfileDTO, SessionDTO, UserDTO, VenueType } from "@shared/types";
import { AGE_GROUPS, cleanName, NIGHT_TYPES, normalizeEmail, parseSignupRequest, passwordProblem } from "@shared/validation";

export const SESSION_DAYS = 30;
const VERIFY_HOURS = 24;
const RESET_MINUTES = 60;

export type SessionKind = "cookie" | "bearer";

export interface CrmDeps {
  /** Create or update the contact with agency_opt_in=true, agency_age_confirmed=true. */
  upsertOptIn(contact: { email: string; name: string }): Promise<void>;
  /** Set agency_opt_in=false if the contact exists. */
  setOptOut(email: string): Promise<void>;
}

export interface AuthDeps {
  sendEmail(email: TicketEmail): Promise<void>;
  siteUrl: string;
  crm: CrmDeps;
  now?: Date;
}

export interface RequestContext {
  /** Client address, used only as a rate-limit key. */
  ip: string;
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

export async function revokeAllSessions(q: Queryable, userId: string): Promise<void> {
  await q.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
}

async function issue(q: Queryable, userId: string, kind: SessionKind, now: Date): Promise<IssuedSession> {
  await q.query("DELETE FROM sessions WHERE expires_at <= $1::timestamptz", [now.toISOString()]);
  const session = await createSession(q, userId, kind, now);
  return { ...session, user: toUser(await userRow(q, userId)) };
}

// ---------------------------------------------------------------- one-time tokens

async function newToken(q: Queryable, userId: string, kind: "verify" | "reset", ttlMs: number, now: Date): Promise<string> {
  const token = randomToken();
  // A new link replaces any earlier one of the same kind.
  await q.query("DELETE FROM auth_tokens WHERE user_id = $1 AND kind = $2", [userId, kind]);
  await q.query("INSERT INTO auth_tokens (id, user_id, kind, token_hash, expires_at) VALUES ($1,$2,$3,$4,$5::timestamptz)", [
    newId("tok"), userId, kind, sha256Hex(token), new Date(now.getTime() + ttlMs).toISOString(),
  ]);
  return token;
}

/** Atomically spends a token: of two concurrent requests with the same link only one wins. */
async function consumeToken(q: Queryable, token: unknown, kind: "verify" | "reset", now: Date): Promise<string | null> {
  if (typeof token !== "string" || !token || token.length > 200) return null;
  const rows = await q.query<{ user_id: string }>(
    `UPDATE auth_tokens SET used_at = $3::timestamptz
      WHERE token_hash = $1 AND kind = $2 AND used_at IS NULL AND expires_at > $3::timestamptz RETURNING user_id`,
    [sha256Hex(token), kind, now.toISOString()],
  );
  return rows[0]?.user_id ?? null;
}

const MAX_CODE_ATTEMPTS = 5;
// Six digits are guessable on their own, so the stored hash is bound to the account and a
// code is locked after MAX_CODE_ATTEMPTS wrong tries.
const codeHash = (userId: string, code: string) => sha256Hex(`verify_code:${userId}:${code}`);

/** A fresh confirmation code and link for this user; earlier ones stop working. */
async function newVerification(q: Queryable, userId: string, now: Date): Promise<{ code: string; token: string }> {
  const token = await newToken(q, userId, "verify", VERIFY_HOURS * 3600_000, now);
  const code = newEmailCode();
  await q.query("DELETE FROM auth_tokens WHERE user_id = $1 AND kind = 'verify_code'", [userId]);
  await q.query("INSERT INTO auth_tokens (id, user_id, kind, token_hash, expires_at) VALUES ($1,$2,'verify_code',$3,$4::timestamptz)", [
    newId("tok"), userId, codeHash(userId, code), new Date(now.getTime() + CODE_MINUTES * 60_000).toISOString(),
  ]);
  return { code, token };
}

const verifyUrl = (siteUrl: string, token: string) => `${siteUrl}/verify?token=${encodeURIComponent(token)}`;

const invalidLink = () => new AppError(400, "invalid_token", "This link is not valid any more. Request a new one.");
const invalidCredentials = () => new AppError(401, "invalid_credentials", "E-mail or password is not correct.");

// ---------------------------------------------------------------- CRM

/** Only verified users who opted in are sent to the CRM. A CRM failure never blocks the user. */
export async function syncMarketing(user: UserDTO, deps: { crm: CrmDeps }, previouslyOptedIn = false): Promise<void> {
  try {
    if (user.email_verified && user.marketing_opt_in) await deps.crm.upsertOptIn({ email: user.email, name: user.name });
    else if (previouslyOptedIn && !user.marketing_opt_in) await deps.crm.setOptOut(user.email);
  } catch (err) {
    console.error(`[auth] CRM sync skipped for user ${user.id}: ${err instanceof Error ? err.message : err}`);
  }
}

/** Once an e-mail address is proven, earlier guest orders paid with it belong to the account. */
async function becameVerified(q: Queryable, userId: string, email: string): Promise<void> {
  await q.query("UPDATE orders SET user_id = $1 WHERE user_id IS NULL AND email = $2", [userId, email]);
}

async function deliver(deps: AuthDeps, email: TicketEmail): Promise<void> {
  try {
    await deps.sendEmail(email);
  } catch (err) {
    // The caller's response must not depend on whether an address exists or mail works.
    console.error(`[auth] could not send "${email.subject}": ${err instanceof Error ? err.message : err}`);
  }
}

// ---------------------------------------------------------------- sign-up and verification

/** Who the browser that just signed up is waiting to confirm. Not proof of anything by itself. */
export interface PendingSignup {
  userId: string;
  email: string;
}

/**
 * Creates the account (unverified) and e-mails a confirmation code and link. The outcome is
 * the same whether or not the address already has an account, so sign-up cannot be used to
 * probe: for an existing account the returned id is a decoy that no code will ever match.
 */
export async function signup(db: Db, body: unknown, ctx: RequestContext, deps: AuthDeps): Promise<PendingSignup> {
  const parsed = parseSignupRequest(body);
  if (!parsed.ok) throw badRequest(parsed.message);
  const input = parsed.value;
  const now = at(deps);
  await rateLimit(db, `signup:ip:${ctx.ip}`, 10, 3600, now);
  await rateLimit(db, `signup:email:${input.email}`, 5, 3600, now);

  const passwordHash = await hashPassword(input.password);
  const existing = (await db.query("SELECT * FROM users WHERE email = $1", [input.email]))[0];
  if (existing?.email_verified_at) {
    await deliver(deps, authEmail.alreadyRegistered(input.email, deps.siteUrl));
    return { userId: newId("usr"), email: input.email };
  }
  const issued = await db.tx(async (q) => {
    let userId: string;
    if (existing) {
      // Never verified: the latest sign-up replaces it (and can only be completed with its own password).
      userId = existing.id;
      await q.query(
        `UPDATE users SET password_hash = $2, name = $3, age_confirmed_at = $4::timestamptz, marketing_opt_in = $5,
                          marketing_changed_at = $4::timestamptz, updated_at = $4::timestamptz WHERE id = $1`,
        [userId, passwordHash, input.name, now.toISOString(), input.marketing_opt_in],
      );
      await q.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
    } else {
      userId = newId("usr");
      await q.query(
        `INSERT INTO users (id, email, password_hash, name, age_confirmed_at, marketing_opt_in, marketing_changed_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5::timestamptz,$6,$5::timestamptz,$5::timestamptz,$5::timestamptz)`,
        [userId, input.email, passwordHash, input.name, now.toISOString(), input.marketing_opt_in],
      );
    }
    return { userId, ...(await newVerification(q, userId, now)) };
  });
  await deliver(deps, authEmail.verify(input.email, input.name, issued.code, verifyUrl(deps.siteUrl, issued.token)));
  return { userId: issued.userId, email: input.email };
}

/**
 * Sends a fresh code and link to a not yet verified account: the signed-in user, or the one
 * the browser signed up as. Silent for an unknown or already confirmed account.
 */
export async function resendVerification(db: Db, who: { id: string }, deps: AuthDeps): Promise<void> {
  const now = at(deps);
  await rateLimit(db, `verify-resend:${who.id}`, 3, 3600, now);
  const row = (await db.query("SELECT * FROM users WHERE id = $1", [who.id]))[0];
  if (!row || row.email_verified_at) return;
  const issued = await db.tx((q) => newVerification(q, row.id, now));
  await deliver(deps, authEmail.verify(row.email, row.name, issued.code, verifyUrl(deps.siteUrl, issued.token)));
}

/**
 * Confirms the e-mail address with the six-digit code. `userId` must come from something the
 * browser already holds for that account (its session, or the signed pending-sign-up cookie
 * set when it submitted the sign-up form with the password): the code proves the mailbox,
 * that proves it is the same person who chose the password.
 */
export async function verifyEmailCode(db: Db, input: { userId: string; code: unknown }, ctx: RequestContext, deps: AuthDeps, kind: SessionKind = "cookie"): Promise<IssuedSession> {
  const now = at(deps);
  await rateLimit(db, `verify:ip:${ctx.ip}`, 20, 900, now);
  const code = typeof input.code === "string" ? input.code.replace(/\s/g, "") : "";
  if (!/^\d{6}$/.test(code)) throw new AppError(400, "invalid_code", "Enter the 6-digit code from the e-mail.");
  // Count the attempt first, atomically: parallel guesses cannot get more than the allowance.
  const live = (
    await db.query<{ id: string; token_hash: string }>(
      `UPDATE auth_tokens SET attempts = attempts + 1
        WHERE user_id = $1 AND kind = 'verify_code' AND used_at IS NULL AND expires_at > $2::timestamptz AND attempts < $3
        RETURNING id, token_hash`,
      [input.userId, now.toISOString(), MAX_CODE_ATTEMPTS],
    )
  )[0];
  if (!live) throw new AppError(400, "code_expired", "This code does not work any more. Request a new one.");
  if (!safeEqual(live.token_hash, codeHash(input.userId, code))) throw new AppError(400, "invalid_code", "That code is not correct.");

  const session = await db.tx(async (q) => {
    const spent = await q.query("UPDATE auth_tokens SET used_at = $2::timestamptz WHERE id = $1 AND used_at IS NULL RETURNING id", [live.id, now.toISOString()]);
    if (!spent.length) throw new AppError(400, "code_expired", "This code does not work any more. Request a new one.");
    const user = (await q.query("UPDATE users SET email_verified_at = COALESCE(email_verified_at, $2::timestamptz), updated_at = $2::timestamptz WHERE id = $1 RETURNING email", [
      input.userId, now.toISOString(),
    ]))[0];
    await q.query("DELETE FROM auth_tokens WHERE user_id = $1 AND kind = 'verify'", [input.userId]); // the link is no longer needed
    await becameVerified(q, input.userId, user.email);
    return issue(q, input.userId, kind, now);
  });
  await syncMarketing(session.user, deps);
  return session;
}

/**
 * Confirms the e-mail address. The link alone is not enough: the password chosen at sign-up
 * is required too, so an account someone else created with your address cannot be activated
 * by you clicking a link (you would use "forgot password" and take it over instead).
 */
export async function verifyEmail(db: Db, input: { token: unknown; password: unknown }, ctx: RequestContext, deps: AuthDeps): Promise<IssuedSession> {
  const now = at(deps);
  await rateLimit(db, `verify:ip:${ctx.ip}`, 20, 900, now);
  if (typeof input.token !== "string" || !input.token || input.token.length > 200) throw invalidLink();
  const pending = (
    await db.query(
      `SELECT u.* FROM auth_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = $1 AND t.kind = 'verify' AND t.used_at IS NULL AND t.expires_at > $2::timestamptz`,
      [sha256Hex(input.token), now.toISOString()],
    )
  )[0];
  if (!pending) throw invalidLink();
  if (typeof input.password !== "string" || !(await verifyPassword(input.password, pending.password_hash))) throw invalidCredentials();

  const session = await db.tx(async (q) => {
    if ((await consumeToken(q, input.token, "verify", now)) !== pending.id) throw invalidLink();
    await q.query("UPDATE users SET email_verified_at = COALESCE(email_verified_at, $2::timestamptz), updated_at = $2::timestamptz WHERE id = $1", [
      pending.id, now.toISOString(),
    ]);
    await q.query("DELETE FROM auth_tokens WHERE user_id = $1 AND kind = 'verify_code'", [pending.id]); // the code is no longer needed
    await becameVerified(q, pending.id, pending.email);
    return issue(q, pending.id, "cookie", now);
  });
  await syncMarketing(session.user, deps);
  return session;
}

// ---------------------------------------------------------------- sign-in

/** Same error and (roughly) the same work for an unknown address and a wrong password. */
export async function login(db: Db, body: { email?: unknown; password?: unknown }, ctx: RequestContext, kind: SessionKind, deps: { now?: Date } = {}): Promise<IssuedSession> {
  const now = at(deps);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" && body.password.length <= 200 ? body.password : "";
  await rateLimit(db, `login:ip:${ctx.ip}`, 20, 900, now);
  if (email) await rateLimit(db, `login:email:${email}`, 10, 900, now);
  const row = email ? (await db.query("SELECT * FROM users WHERE email = $1", [email]))[0] : undefined;
  if (!row?.password_hash) {
    await fakePasswordCheck(password);
    throw invalidCredentials();
  }
  if (!(await verifyPassword(password, row.password_hash))) throw invalidCredentials();
  return issue(db, row.id, kind, now);
}

// ---------------------------------------------------------------- password reset

/** Always resolves the same way; an e-mail goes out only if the account exists. */
export async function requestPasswordReset(db: Db, rawEmail: unknown, ctx: RequestContext, deps: AuthDeps): Promise<void> {
  const now = at(deps);
  await rateLimit(db, `reset:ip:${ctx.ip}`, 5, 900, now);
  const email = normalizeEmail(rawEmail);
  if (!email) return;
  await rateLimit(db, `reset:email:${email}`, 3, 3600, now);
  const row = (await db.query("SELECT id, name FROM users WHERE email = $1", [email]))[0];
  if (!row) return;
  const token = await newToken(db, row.id, "reset", RESET_MINUTES * 60_000, now);
  await deliver(deps, authEmail.reset(email, row.name, `${deps.siteUrl}/reset?token=${encodeURIComponent(token)}`));
}

/** Sets a new password with a reset link. Proves the mailbox, so it also verifies the address. Signs every device out. */
export async function resetPassword(db: Db, input: { token: unknown; password: unknown }, ctx: RequestContext, deps: AuthDeps): Promise<void> {
  const now = at(deps);
  await rateLimit(db, `reset-use:ip:${ctx.ip}`, 20, 900, now);
  const problem = passwordProblem(input.password);
  if (problem) throw badRequest(problem, "weak_password");
  const passwordHash = await hashPassword(input.password as string);
  const user = await db.tx(async (q) => {
    const userId = await consumeToken(q, input.token, "reset", now);
    if (!userId) throw invalidLink();
    await q.query(
      "UPDATE users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, $3::timestamptz), updated_at = $3::timestamptz WHERE id = $1",
      [userId, passwordHash, now.toISOString()],
    );
    await q.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
    await q.query("DELETE FROM auth_tokens WHERE user_id = $1", [userId]);
    const row = await userRow(q, userId);
    await becameVerified(q, userId, row.email);
    return toUser(row);
  });
  await syncMarketing(user, deps);
}

// ---------------------------------------------------------------- Google / Apple

/**
 * Signs in with an identity a provider has vouched for.
 *  1. Known (provider, subject): that account.
 *  2. Otherwise the provider must assert a verified e-mail. An account with that e-mail is
 *     linked rather than duplicated. If that account was never verified, whoever created it
 *     did not prove the address, so its password and sessions are dropped before linking.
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
  const result = await db.tx(async (q) => {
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
  await syncMarketing(result.user, deps);
  return result;
}
