// Accounts, sessions and the access rules, against an in-memory PGlite database.
// No network and no keys: e-mail, CRM, Stripe and the identity providers are faked.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { gateDecision, openCookie, sealCookie } from "../backend/access";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { hashPassword, verifyPassword } from "../backend/password";
import { changePassword, completeProfile, deleteAccount, listMyTickets, updateProfile } from "../backend/services/account";
import {
  getSessionUser, login, requestPasswordReset, resendVerification, resetPassword, revokeSession, signInWithIdentity, signup, verifyEmail, verifyEmailCode,
  type AuthDeps,
} from "../backend/services/auth";
import { codeIn, linkIn } from "../backend/services/auth-emails";
import { createApplePayOrder, createCheckout, type CheckoutSessionParams, type PaymentIntentParams } from "../backend/services/checkout";
import { scanTicket } from "../backend/services/scan";
import { applySync } from "../backend/services/sync";
import { handleStripeEvent, type TicketEmail } from "../backend/services/tickets";
import { assertSameOrigin, sessionCookies } from "../backend/session-http";
import { loginPath, safeNext } from "../shared/next";
import type { UserDTO } from "../shared/types";

const NOW = new Date("2027-01-16T20:00:00Z");
const PASSWORD = "correct horse battery";

let db: Db;
let ipCounter = 0;
/** A fresh client address per call, so one test's attempts never trip another test's rate limit. */
const ctx = () => ({ ip: `10.0.0.${++ipCounter}` });

function world(over: Partial<AuthDeps> = {}) {
  const sent: TicketEmail[] = [];
  const crm: string[] = [];
  const deps: AuthDeps = {
    sendEmail: async (e) => void sent.push(e),
    siteUrl: "https://site.test",
    crm: {
      upsertOptIn: async (c) => void crm.push(`in:${c.email}:${c.name}`),
      setOptOut: async (email) => void crm.push(`out:${email}`),
    },
    now: NOW,
    ...over,
  };
  return { sent, crm, deps };
}

const tokenIn = (email: TicketEmail) => new URL(linkIn(email)!).searchParams.get("token")!;
const form = (email: string, over: Record<string, unknown> = {}) => ({ email, password: PASSWORD, name: "Ada Test", age_confirmed: true, marketing_opt_in: false, ...over });

/** Sign up and verify: the normal way an account comes to exist. */
async function account(email: string, over: Record<string, unknown> = {}): Promise<{ user: UserDTO; token: string }> {
  const w = world();
  await signup(db, form(email, over), ctx(), w.deps);
  const session = await verifyEmail(db, { token: tokenIn(w.sent[0]), password: PASSWORD }, ctx(), w.deps);
  return { user: session.user, token: session.token };
}

async function rejects(p: Promise<unknown>, code: string, status?: number) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${err}`);
    assert.equal(err.code, code);
    if (status) assert.equal(err.status, status);
    return true;
  });
}

const fakeStripe = () => {
  const calls: CheckoutSessionParams[] = [];
  return {
    calls,
    deps: { siteUrl: "https://site.test", now: NOW, createSession: async (p: CheckoutSessionParams) => (calls.push(p), { id: `cs_test_acc_${calls.length}`, url: "https://stripe.test/pay" }) },
  };
};
const ORDER = { event: "night", ticket_type: "std", quantity: 1 };

const paid = (id: string, email: string, userId?: string) => ({
  type: "checkout.session.completed",
  data: {
    object: {
      id, payment_status: "paid", amount_total: 2000, currency: "eur", customer_details: { email },
      metadata: { event: "night", ticket_type: "std", quantity: "2", club: "club", age_confirmed: "true", marketing_opt_in: "false", ...(userId ? { user_id: userId } : {}) },
    },
  },
});
const hookDeps = { sendEmail: async () => {}, siteUrl: "https://site.test" };

before(async () => {
  db = await createMemoryDb();
  await applySync(
    db,
    {
      clubs: [{ slug: "club", name: "Club", city: "Milano", country: "IT", commission_percent: 10, stripe_account: "acct_TEST" }],
      events: [{ slug: "night", club: "club", title: "Night", date: "2027-02-20", doors: "23:00", min_age: 18, ticket_types: [{ id: "std", name: "Standard", price: 10, capacity: 500 }] }],
    },
    { currency: "eur", timezone: "Europe/Rome" },
  );
});

describe("passwords", () => {
  it("are hashed with scrypt, salted, and verified in constant time", async () => {
    const a = await hashPassword(PASSWORD);
    const b = await hashPassword(PASSWORD);
    assert.match(a, /^scrypt\$131072\$8\$1\$/);
    assert.notEqual(a, b);
    assert.equal(await verifyPassword(PASSWORD, a), true);
    assert.equal(await verifyPassword(PASSWORD + "x", a), false);
    assert.equal(await verifyPassword(PASSWORD, "not-a-hash"), false);
  });
});

describe("sign-up, verification, sign-in, sign-out", () => {
  it("runs the whole flow and stores nothing in clear", async () => {
    const w = world();
    await signup(db, form("Ada@Example.com", { marketing_opt_in: true }), ctx(), w.deps);
    const row = (await db.query("SELECT * FROM users WHERE email = 'ada@example.com'"))[0];
    assert.ok(row, "e-mail is stored lower-case");
    assert.equal(row.email_verified_at, null);
    assert.ok(row.age_confirmed_at && row.marketing_changed_at, "both consents carry a timestamp");
    assert.equal(row.marketing_opt_in, true);
    assert.notEqual(row.password_hash, PASSWORD);
    assert.equal(w.sent.length, 1);
    assert.equal(w.sent[0].to, "ada@example.com");
    assert.equal(w.crm.length, 0, "an unverified address is never sent to the CRM");

    const token = tokenIn(w.sent[0]);
    assert.match(linkIn(w.sent[0])!, /^https:\/\/site\.test\/verify\?token=/);
    assert.equal((await db.query("SELECT 1 FROM auth_tokens WHERE token_hash = $1", [token])).length, 0, "only a hash of the link token is stored");

    // The link alone does not activate the account: the sign-up password is needed too.
    await rejects(verifyEmail(db, { token, password: "someone else's guess" }, ctx(), w.deps), "invalid_credentials", 401);
    const first = await verifyEmail(db, { token, password: PASSWORD }, ctx(), w.deps);
    assert.equal(first.user.email_verified, true);
    assert.deepEqual(w.crm, ["in:ada@example.com:Ada Test"], "verified + opted in: now the CRM hears about it");
    await rejects(verifyEmail(db, { token, password: PASSWORD }, ctx(), w.deps), "invalid_token", 400);

    const second = await login(db, { email: " ADA@example.com ", password: PASSWORD }, ctx(), "cookie", { now: NOW });
    assert.notEqual(second.token, first.token, "every sign-in gets a new session token");
    assert.equal((await db.query("SELECT 1 FROM sessions WHERE token_hash = $1", [second.token])).length, 0, "only a hash of the session token is stored");
    assert.equal((await getSessionUser(db, second.token, NOW))?.email, "ada@example.com");

    await revokeSession(db, second.token);
    assert.equal(await getSessionUser(db, second.token, NOW), null, "signing out revokes the session on the server");
    assert.ok(await getSessionUser(db, first.token, NOW), "other sessions are untouched");
    assert.equal(await getSessionUser(db, first.token, new Date(NOW.getTime() + 31 * 86_400_000)), null, "sessions expire");
  });

  it("validates the form: e-mail, 10+ character password without composition rules, name, age", async () => {
    const w = world();
    const c = ctx();
    await rejects(signup(db, form("not-an-email"), c, w.deps), "invalid_request", 400);
    await rejects(signup(db, form("v@example.com", { password: "short" }), c, w.deps), "invalid_request");
    await rejects(signup(db, form("v@example.com", { name: "  " }), c, w.deps), "invalid_request");
    await rejects(signup(db, form("v@example.com", { age_confirmed: false }), c, w.deps), "invalid_request");
    await signup(db, form("v@example.com", { password: "aaaaaaaaaa" }), c, w.deps); // long enough is enough
    assert.equal(w.sent.length, 1);
  });

  it("answers the same for a new address and for one that already has an account", async () => {
    await account("taken@example.com");
    const w = world();
    await signup(db, form("taken@example.com", { password: "attacker password", name: "Mallory" }), ctx(), w.deps);
    assert.equal(w.sent.length, 1);
    assert.equal(linkIn(w.sent[0])?.includes("token="), false, "the owner is told, no new link is issued");
    const row = (await db.query("SELECT name, password_hash FROM users WHERE email = 'taken@example.com'"))[0];
    assert.equal(row.name, "Ada Test");
    assert.equal(await verifyPassword(PASSWORD, row.password_hash), true, "the existing account is not modified");
  });

  it("gives the same error for a wrong password and an unknown e-mail", async () => {
    await account("known@example.com");
    const failure = async (email: string) => {
      try {
        await login(db, { email, password: "wrong password" }, ctx(), "cookie", { now: NOW });
      } catch (err) {
        assert.ok(err instanceof AppError);
        return { status: err.status, code: err.code, message: err.message };
      }
      assert.fail("login should have failed");
    };
    const wrong = await failure("known@example.com");
    assert.deepEqual(wrong, await failure("nobody@example.com"));
    assert.deepEqual(wrong, await failure("not an e-mail"));
    assert.equal(wrong.status, 401);
    assert.equal(wrong.code, "invalid_credentials");
  });

  it("re-sends a verification link, which replaces the old one", async () => {
    const w = world();
    await signup(db, form("again@example.com"), ctx(), w.deps);
    const session = await login(db, { email: "again@example.com", password: PASSWORD }, ctx(), "cookie", { now: NOW });
    assert.equal(session.user.email_verified, false, "an unverified user can sign in (to ask for a new link), not buy");
    await resendVerification(db, session.user, w.deps);
    assert.equal(w.sent.length, 2);
    await rejects(verifyEmail(db, { token: tokenIn(w.sent[0]), password: PASSWORD }, ctx(), w.deps), "invalid_token");
    await verifyEmail(db, { token: tokenIn(w.sent[1]), password: PASSWORD }, ctx(), w.deps);
  });

  it("expires verification links", async () => {
    const w = world();
    await signup(db, form("late@example.com"), ctx(), w.deps);
    const later = { ...w.deps, now: new Date(NOW.getTime() + 25 * 3600_000) };
    await rejects(verifyEmail(db, { token: tokenIn(w.sent[0]), password: PASSWORD }, ctx(), later), "invalid_token");
  });
});

describe("rate limiting", () => {
  it("stops repeated sign-in attempts on one account, whatever address they come from", async () => {
    await account("target@example.com");
    for (let i = 0; i < 10; i++) await rejects(login(db, { email: "target@example.com", password: `guess number ${i}` }, ctx(), "cookie", { now: NOW }), "invalid_credentials");
    await rejects(login(db, { email: "target@example.com", password: PASSWORD }, ctx(), "cookie", { now: NOW }), "rate_limited", 429);
    // ...and the window passes.
    await login(db, { email: "target@example.com", password: PASSWORD }, ctx(), "cookie", { now: new Date(NOW.getTime() + 16 * 60_000) });
  });

  it("stops repeated sign-in attempts from one address", async () => {
    const c = ctx();
    for (let i = 0; i < 20; i++) await rejects(login(db, { email: `spray${i}@example.com`, password: "x" }, c, "cookie", { now: NOW }), "invalid_credentials");
    await rejects(login(db, { email: "spray@example.com", password: "x" }, c, "cookie", { now: NOW }), "rate_limited", 429);
  });

  it("limits sign-up, reset requests and verification attempts", async () => {
    const w = world();
    const c = ctx();
    for (let i = 0; i < 5; i++) await signup(db, form("flood@example.com"), ctx(), w.deps);
    await rejects(signup(db, form("flood@example.com"), ctx(), w.deps), "rate_limited", 429);

    for (let i = 0; i < 5; i++) await requestPasswordReset(db, `r${i}@example.com`, c, w.deps);
    await rejects(requestPasswordReset(db, "r@example.com", c, w.deps), "rate_limited", 429);
    for (let i = 0; i < 3; i++) await requestPasswordReset(db, "flood@example.com", ctx(), w.deps);
    await rejects(requestPasswordReset(db, "flood@example.com", ctx(), w.deps), "rate_limited", 429);

    const v = ctx();
    for (let i = 0; i < 20; i++) await rejects(verifyEmail(db, { token: `guess-${i}`, password: PASSWORD }, v, w.deps), "invalid_token");
    await rejects(verifyEmail(db, { token: "guess", password: PASSWORD }, v, w.deps), "rate_limited", 429);
  });
});

describe("password reset", () => {
  it("does not reveal whether an address exists", async () => {
    const w = world();
    await requestPasswordReset(db, "ghost@example.com", ctx(), w.deps);
    await requestPasswordReset(db, "not an e-mail", ctx(), w.deps);
    assert.equal(w.sent.length, 0);
  });

  it("issues a single-use, expiring, hashed token and signs every device out", async () => {
    const { token: oldSession } = await account("reset@example.com");
    const w = world();
    await requestPasswordReset(db, "reset@example.com", ctx(), w.deps);
    const token = tokenIn(w.sent[0]);
    assert.match(linkIn(w.sent[0])!, /^https:\/\/site\.test\/reset\?token=/);
    assert.equal((await db.query("SELECT 1 FROM auth_tokens WHERE token_hash = $1", [token])).length, 0);

    await rejects(resetPassword(db, { token, password: "short" }, ctx(), w.deps), "weak_password", 400);
    await rejects(resetPassword(db, { token: "made-up", password: "a brand new password" }, ctx(), w.deps), "invalid_token", 400);
    await resetPassword(db, { token, password: "a brand new password" }, ctx(), w.deps);
    await rejects(resetPassword(db, { token, password: "another new password" }, ctx(), w.deps), "invalid_token", 400);

    assert.equal(await getSessionUser(db, oldSession, NOW), null, "existing sessions are revoked");
    await rejects(login(db, { email: "reset@example.com", password: PASSWORD }, ctx(), "cookie", { now: NOW }), "invalid_credentials");
    await login(db, { email: "reset@example.com", password: "a brand new password" }, ctx(), "cookie", { now: NOW });
  });

  it("refuses an expired token", async () => {
    await account("slow@example.com");
    const w = world();
    await requestPasswordReset(db, "slow@example.com", ctx(), w.deps);
    const later = { ...w.deps, now: new Date(NOW.getTime() + 61 * 60_000) };
    await rejects(resetPassword(db, { token: tokenIn(w.sent[0]), password: "a brand new password" }, ctx(), later), "invalid_token");
    await login(db, { email: "slow@example.com", password: PASSWORD }, ctx(), "cookie", { now: NOW });
  });
});

describe("password change", () => {
  it("needs the current password and revokes every existing session", async () => {
    const { user, token: phone } = await account("change@example.com");
    const laptop = (await login(db, { email: "change@example.com", password: PASSWORD }, ctx(), "cookie", { now: NOW })).token;
    await rejects(changePassword(db, user, { current: "not it", next: "the next password" }, { now: NOW }), "wrong_password", 403);
    await rejects(changePassword(db, user, { current: PASSWORD, next: "short" }, { now: NOW }), "weak_password", 400);
    assert.ok(await getSessionUser(db, phone, NOW), "a failed change revokes nothing");

    const fresh = await changePassword(db, user, { current: PASSWORD, next: "the next password" }, { now: NOW });
    assert.equal(await getSessionUser(db, phone, NOW), null);
    assert.equal(await getSessionUser(db, laptop, NOW), null);
    assert.equal((await getSessionUser(db, fresh.token, NOW))?.id, user.id, "the device that changed it stays signed in with a new session");
    await rejects(login(db, { email: "change@example.com", password: PASSWORD }, ctx(), "cookie", { now: NOW }), "invalid_credentials");
  });
});

describe("Google / Apple sign-in", () => {
  const google = (subject: string, email: string | null, emailVerified = true) => ({ provider: "google" as const, subject, email, emailVerified, name: "Grace Provider" });

  it("links a verified provider e-mail to the existing account instead of duplicating it", async () => {
    const { user } = await account("grace@example.com");
    const w = world();
    const viaGoogle = await signInWithIdentity(db, google("g-123", "Grace@Example.com"), w.deps);
    assert.equal(viaGoogle.user.id, user.id);
    assert.equal(viaGoogle.created, false);
    assert.equal((await db.query("SELECT 1 FROM users WHERE email = 'grace@example.com'")).length, 1);
    assert.equal(viaGoogle.user.has_password, true, "the password of a verified account still works");

    // A second provider, and coming back later with the first one (even if its e-mail changed).
    const viaApple = await signInWithIdentity(db, { provider: "apple", subject: "a-9", email: "grace@example.com", emailVerified: true, name: "" }, w.deps);
    assert.equal(viaApple.user.id, user.id);
    const again = await signInWithIdentity(db, google("g-123", "new-address@example.com"), w.deps);
    assert.equal(again.user.id, user.id);
    assert.equal((await db.query("SELECT 1 FROM identities WHERE user_id = $1", [user.id])).length, 2);
  });

  it("does not link or create on an unverified provider e-mail", async () => {
    await account("victim@example.com");
    const w = world();
    await rejects(signInWithIdentity(db, google("g-evil", "victim@example.com", false), w.deps), "oauth_email_unverified", 403);
    await rejects(signInWithIdentity(db, google("g-none", null), w.deps), "oauth_email_unverified", 403);
    assert.equal((await db.query("SELECT 1 FROM identities WHERE subject IN ('g-evil','g-none')")).length, 0);
  });

  it("creates a verified account that still has to confirm its age before buying", async () => {
    const w = world();
    const s = await signInWithIdentity(db, google("g-new", "newcomer@example.com"), w.deps);
    assert.equal(s.created, true);
    assert.deepEqual(
      { verified: s.user.email_verified, age: s.user.age_confirmed, optIn: s.user.marketing_opt_in, password: s.user.has_password, name: s.user.name },
      { verified: true, age: false, optIn: false, password: false, name: "Grace Provider" },
    );
    assert.equal(w.crm.length, 0);
    const stripe = fakeStripe();
    await rejects(createCheckout(db, ORDER, s.user, stripe.deps), "account_age_unconfirmed", 403);
    await rejects(completeProfile(db, s.user, { age_confirmed: false }, w.deps), "age_not_confirmed", 400);
    const done = await completeProfile(db, s.user, { age_confirmed: true, marketing_opt_in: true }, w.deps);
    assert.equal(done.age_confirmed, true);
    assert.deepEqual(w.crm, ["in:newcomer@example.com:Grace Provider"]);
    await createCheckout(db, ORDER, done, stripe.deps);
    assert.equal(stripe.calls.length, 1);
  });

  it("takes over a never-verified password account: its password and sessions are dropped", async () => {
    const w = world();
    await signup(db, form("squatted@example.com", { password: "the squatter's password" }), ctx(), w.deps);
    const squatter = await login(db, { email: "squatted@example.com", password: "the squatter's password" }, ctx(), "cookie", { now: NOW });
    const owner = await signInWithIdentity(db, google("g-owner", "squatted@example.com"), w.deps);
    assert.equal(owner.user.has_password, false);
    assert.equal(await getSessionUser(db, squatter.token, NOW), null);
    await rejects(login(db, { email: "squatted@example.com", password: "the squatter's password" }, ctx(), "cookie", { now: NOW }), "invalid_credentials");
    await rejects(verifyEmail(db, { token: tokenIn(w.sent[0]), password: "the squatter's password" }, ctx(), w.deps), "invalid_token");
  });
});

describe("buying needs an account", () => {
  it("refuses nobody (401), an unverified e-mail (403), and lets a verified account through", async () => {
    const stripe = fakeStripe();
    await rejects(createCheckout(db, ORDER, null, stripe.deps), "auth_required", 401);

    const w = world();
    await signup(db, form("buyer@example.com", { marketing_opt_in: true }), ctx(), w.deps);
    const unverified = await login(db, { email: "buyer@example.com", password: PASSWORD }, ctx(), "cookie", { now: NOW });
    await rejects(createCheckout(db, ORDER, unverified.user, stripe.deps), "email_not_verified", 403);
    assert.equal(stripe.calls.length, 0);

    const verified = await verifyEmail(db, { token: tokenIn(w.sent[0]), password: PASSWORD }, ctx(), w.deps);
    await createCheckout(db, { ...ORDER, marketing_opt_in: false }, verified.user, stripe.deps);
    const p = stripe.calls[0];
    assert.equal(p.customer_email, "buyer@example.com", "Stripe gets the account's e-mail");
    assert.equal(p.metadata.user_id, verified.user.id);
    assert.equal(p.metadata.age_confirmed, "true");
    assert.equal(p.metadata.marketing_opt_in, "true", "consent comes from the account, not from the request");
  });
});

describe("my tickets", () => {
  it("attaches paid orders to the buyer and never shows another user's tickets", async () => {
    const a = await account("anna@example.com");
    const b = await account("ben@example.com");
    const ra = await handleStripeEvent(db, paid("cs_test_anna_1", "anna@example.com", a.user.id), hookDeps);
    const rb = await handleStripeEvent(db, paid("cs_test_ben_1", "ben@example.com", b.user.id), hookDeps);
    // Paid with a different e-mail at Stripe: still the signed-in buyer's order.
    await handleStripeEvent(db, paid("cs_test_anna_2", "someone.else@example.com", a.user.id), hookDeps);
    // An account that no longer exists does not break fulfilment.
    const orphan = await handleStripeEvent(db, paid("cs_test_orphan", "x@example.com", "usr_gone"), hookDeps);
    assert.equal(orphan.status, "created");
    assert.equal((await db.query("SELECT user_id FROM orders WHERE stripe_session_id = 'cs_test_orphan'"))[0].user_id, null);
    assert.ok(ra.status === "created" && rb.status === "created");
    if (ra.status !== "created" || rb.status !== "created") return;

    const mineA = await listMyTickets(db, a.user.id, { withQr: true, now: NOW });
    const mineB = await listMyTickets(db, b.user.id, { now: NOW });
    const codesA = mineA.flatMap((o) => o.tickets.map((t) => t.code));
    const codesB = mineB.flatMap((o) => o.tickets.map((t) => t.code));
    assert.equal(mineA.length, 2);
    assert.equal(codesA.length, 4);
    assert.deepEqual(codesB.sort(), [...rb.tickets].sort());
    assert.equal(codesA.some((c) => codesB.includes(c)), false);
    assert.equal(mineA[0].event.title, "Night");
    assert.ok(mineA[0].tickets[0].qr_svg?.startsWith("<svg"));
    assert.equal(mineB[0].tickets[0].qr_svg, undefined);
    assert.deepEqual(await listMyTickets(db, "usr_nobody"), []);

    // Used / valid state follows the door scanner.
    assert.ok(mineB[0].tickets.every((t) => t.status === "valid"));
    await scanTicket(db, rb.tickets[0], "night", NOW);
    const after = (await listMyTickets(db, b.user.id, { now: NOW }))[0].tickets;
    assert.equal(after.find((t) => t.code === rb.tickets[0])?.status, "used");
    assert.equal(after.find((t) => t.code === rb.tickets[1])?.status, "valid");
  });

  it("adopts earlier guest orders once the same e-mail address is verified", async () => {
    await handleStripeEvent(db, paid("cs_test_guest", "guest@example.com"), hookDeps);
    const g = await account("guest@example.com");
    assert.equal((await listMyTickets(db, g.user.id, { now: NOW })).length, 1);
  });
});

describe("marketing consent and the CRM", () => {
  it("only sends verified, opted-in users; turning it off opts out", async () => {
    const { user } = await account("quiet@example.com");
    const w = world();
    const renamed = await updateProfile(db, user, { name: "Quiet One" }, w.deps);
    assert.equal(w.crm.length, 0, "never opted in: the CRM is not told anything");
    const on = await updateProfile(db, renamed, { marketing_opt_in: true }, w.deps);
    assert.deepEqual(w.crm, ["in:quiet@example.com:Quiet One"]);
    const off = await updateProfile(db, on, { marketing_opt_in: false }, w.deps);
    assert.equal(off.marketing_opt_in, false);
    assert.deepEqual(w.crm.at(-1), "out:quiet@example.com");
    await rejects(updateProfile(db, off, { name: "" }, w.deps), "invalid_request", 400);
  });

  it("a CRM or e-mail outage never blocks sign-up or verification", async () => {
    const failing = world({
      crm: { upsertOptIn: async () => { throw new Error("CRM down"); }, setOptOut: async () => { throw new Error("CRM down"); } },
    });
    await signup(db, form("resilient@example.com", { marketing_opt_in: true }), ctx(), failing.deps);
    const s = await verifyEmail(db, { token: tokenIn(failing.sent[0]), password: PASSWORD }, ctx(), failing.deps);
    assert.equal(s.user.email_verified, true);
    await signup(db, form("nomail@example.com"), ctx(), world({ sendEmail: async () => { throw new Error("mail down"); } }).deps);
    assert.equal((await db.query("SELECT 1 FROM users WHERE email = 'nomail@example.com'")).length, 1);
  });
});

describe("account deletion", () => {
  it("removes the user, sessions and identities, anonymises orders and opts out", async () => {
    const { user, token } = await account("leaver@example.com", { marketing_opt_in: true });
    const w = world();
    await signInWithIdentity(db, { provider: "google", subject: "g-leaver", email: "leaver@example.com", emailVerified: true, name: "" }, w.deps);
    const order = await handleStripeEvent(db, paid("cs_test_leaver", "leaver@example.com", user.id), hookDeps);
    assert.ok(order.status === "created");

    await rejects(deleteAccount(db, user, { password: "wrong password" }, w.deps), "wrong_password", 403);
    assert.ok(await getSessionUser(db, token, NOW));
    await deleteAccount(db, user, { password: PASSWORD }, w.deps);

    assert.equal((await db.query("SELECT 1 FROM users WHERE id = $1", [user.id])).length, 0);
    assert.equal((await db.query("SELECT 1 FROM sessions WHERE user_id = $1", [user.id])).length, 0);
    assert.equal((await db.query("SELECT 1 FROM identities WHERE user_id = $1", [user.id])).length, 0);
    assert.equal((await db.query("SELECT 1 FROM auth_tokens WHERE user_id = $1", [user.id])).length, 0);
    assert.equal(await getSessionUser(db, token, NOW), null);
    const kept = (await db.query("SELECT user_id, email, quantity, amount_cents FROM orders WHERE stripe_session_id = 'cs_test_leaver'"))[0];
    assert.deepEqual(kept, { user_id: null, email: "", quantity: 2, amount_cents: 2000 }, "the order stays for the books, without the person");
    assert.equal((await db.query("SELECT 1 FROM tickets t JOIN orders o ON o.id = t.order_id WHERE o.stripe_session_id = 'cs_test_leaver'")).length, 2);
    assert.equal((await db.query("SELECT 1 FROM orders WHERE email = 'leaver@example.com'")).length, 0);
    assert.deepEqual(w.crm.at(-1), "out:leaver@example.com");
    await rejects(login(db, { email: "leaver@example.com", password: PASSWORD }, ctx(), "cookie", { now: NOW }), "invalid_credentials");
  });

  it("asks an account without a password for an explicit confirmation", async () => {
    const w = world();
    const s = await signInWithIdentity(db, { provider: "apple", subject: "a-leaver", email: "apple.leaver@example.com", emailVerified: true, name: "" }, w.deps);
    await rejects(deleteAccount(db, s.user, {}, w.deps), "confirmation_required", 400);
    await deleteAccount(db, s.user, { confirm: true }, w.deps);
    assert.equal((await db.query("SELECT 1 FROM users WHERE id = $1", [s.user.id])).length, 0);
  });
});

describe("REQUIRE_LOGIN_TO_BROWSE gate", () => {
  it("is off by default and, when on, only lets sign-in, legal and machine endpoints through", () => {
    const decide = (pathname: string, enabled = true, hasPass = false) => gateDecision({ pathname, enabled, hasPass });
    for (const p of ["/", "/events/x", "/map", "/api/events", "/account"]) assert.equal(decide(p, false), "allow");
    for (const p of ["/", "/events/x", "/map/europe", "/browse/clubs", "/account/tickets", "/order/success", "/loginx", "/legalese"]) assert.equal(decide(p), "redirect", p);
    for (const p of ["/api/events", "/api/v1/events/x", "/api/checkout", "/api/v1/me", "/api/voice-order"]) assert.equal(decide(p), "unauthorized", p);
    for (const p of ["/login", "/signup", "/forgot", "/reset", "/verify", "/legal", "/legal/privacy", "/api/auth/login", "/api/auth/oauth/google/callback",
      "/api/v1/auth/login", "/unsubscribe", "/api/stripe/webhook", "/api/admin/sync", "/scan", "/api/scan", "/_next/static/chunk.js"]) {
      assert.equal(decide(p), "allow", p);
    }
    for (const p of ["/", "/api/events"]) assert.equal(decide(p, true, true), "allow");
  });

  it("signs its pass: tampered, expired or foreign-key cookies are worthless", () => {
    const secret = "s".repeat(32);
    const pass = sealCookie({ uid: "usr_1" }, secret, 60, NOW);
    assert.equal(openCookie(pass, secret, NOW)?.uid, "usr_1");
    assert.equal(openCookie(pass, "t".repeat(32), NOW), null);
    assert.equal(openCookie(pass, secret, new Date(NOW.getTime() + 61_000)), null);
    const [payload, sig] = pass.split(".");
    const forged = Buffer.from(JSON.stringify({ uid: "usr_2", exp: 9999999999 })).toString("base64url");
    assert.equal(openCookie(`${forged}.${sig}`, secret, NOW), null);
    assert.equal(openCookie(payload, secret, NOW), null);
    assert.equal(openCookie(undefined, secret, NOW), null);
    assert.equal(openCookie(pass, undefined, NOW), null);
  });

  it("is enforced by the proxy", async () => {
    const { proxy } = await import("../proxy");
    const saved = { gate: process.env.REQUIRE_LOGIN_TO_BROWSE, secret: process.env.AUTH_SECRET };
    process.env.AUTH_SECRET = "k".repeat(40);
    try {
      delete process.env.REQUIRE_LOGIN_TO_BROWSE;
      assert.equal(proxy(new NextRequest("https://site.test/events/x")).headers.get("x-middleware-next"), "1", "default: browsing is public");

      process.env.REQUIRE_LOGIN_TO_BROWSE = "true";
      const page = proxy(new NextRequest("https://site.test/events/x?campaign=c1"));
      assert.equal(page.status, 307);
      assert.equal(page.headers.get("location"), "https://site.test/login?next=%2Fevents%2Fx%3Fcampaign%3Dc1");
      const api = proxy(new NextRequest("https://site.test/api/v1/events"));
      assert.equal(api.status, 401);
      assert.equal((await api.json()).error.code, "auth_required");
      assert.equal(proxy(new NextRequest("https://site.test/signup")).headers.get("x-middleware-next"), "1");

      const user = { id: "usr_1" } as UserDTO;
      const cookies = sessionCookies({ token: "tok", expiresAt: new Date(Date.now() + 3600_000), user });
      const header = cookies.map((c) => c.split(";")[0]).join("; ");
      const signedIn = proxy(new NextRequest("https://site.test/events/x", { headers: { cookie: header } }));
      assert.equal(signedIn.headers.get("x-middleware-next"), "1");
      const forged = proxy(new NextRequest("https://site.test/events/x", { headers: { cookie: "browse_pass=abc.def; signed_in=1" } }));
      assert.equal(forged.status, 307);
    } finally {
      if (saved.gate === undefined) delete process.env.REQUIRE_LOGIN_TO_BROWSE; else process.env.REQUIRE_LOGIN_TO_BROWSE = saved.gate;
      if (saved.secret === undefined) delete process.env.AUTH_SECRET; else process.env.AUTH_SECRET = saved.secret;
    }
  });
});

describe("cookies, CSRF and redirects", () => {
  it("sets the session cookie httpOnly and SameSite=Lax; only the display hint is readable by scripts", () => {
    const [session, hint] = sessionCookies({ token: "tok", expiresAt: new Date(Date.now() + 3600_000), user: { id: "u" } as UserDTO });
    assert.match(session, /^session=tok; Path=\/; Max-Age=\d+; SameSite=Lax; HttpOnly$/);
    assert.match(hint, /^signed_in=1; .*SameSite=Lax$/);
    assert.equal(hint.includes("tok"), false);
  });

  it("accepts same-origin posts and refuses cross-site or unattributable ones", () => {
    const post = (headers: Record<string, string>) => new Request("https://site.test/api/auth/login", { method: "POST", headers });
    assert.doesNotThrow(() => assertSameOrigin(post({ origin: "https://site.test", "sec-fetch-site": "same-origin" })));
    assert.doesNotThrow(() => assertSameOrigin(post({ referer: "https://site.test/login?next=/x" })));
    for (const bad of [{ origin: "https://evil.test" }, { origin: "https://site.test", "sec-fetch-site": "cross-site" }, { origin: "null" }, { referer: "https://site.test.evil.test/" }, {}]) {
      assert.throws(() => assertSameOrigin(post(bad as Record<string, string>)), { code: "cross_site_request" });
    }
  });

  it("only returns to same-site paths after signing in", () => {
    assert.equal(safeNext("/events/x?campaign=c"), "/events/x?campaign=c");
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "javascript:alert(1)", "events/x", "", null, 5, "/a\nb"]) assert.equal(safeNext(bad), "/");
    assert.equal(loginPath("/events/x"), "/login?next=%2Fevents%2Fx");
    assert.equal(loginPath("//evil.test"), "/login");
  });
});

describe("HTTP API with a bearer session", () => {
  const call = async (handler: (req: Request, ctx: never) => Promise<Response>, path: string, init: RequestInit = {}) => {
    const res = await handler(new Request(`https://site.test${path}`, init), undefined as never);
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  const post = (body: unknown, headers: Record<string, string> = {}) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  before(() => {
    // Route handlers reach the database through getDb(): hand them the test database.
    (globalThis as unknown as { __siteDb: Promise<Db> }).__siteDb = Promise.resolve(db);
  });

  it("checkout answers 401 auth_required without a session, on both routes", async () => {
    const v1 = await import("../app/api/v1/checkout/route");
    const legacy = await import("../app/api/checkout/route");
    for (const handler of [v1.POST, legacy.POST]) {
      const res = await call(handler, "/api/v1/checkout", post(ORDER));
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, "auth_required");
      const stale = await call(handler, "/api/v1/checkout", post(ORDER, { authorization: "Bearer not-a-session" }));
      assert.equal(stale.status, 401);
    }
  });

  it("signs up, signs in, reads /me and /me/tickets, and signs out", async () => {
    const signupRoute = await import("../app/api/v1/auth/signup/route");
    const loginRoute = await import("../app/api/v1/auth/login/route");
    const logoutRoute = await import("../app/api/v1/auth/logout/route");
    const me = await import("../app/api/v1/me/route");
    const tickets = await import("../app/api/v1/me/tickets/route");
    const checkout = await import("../app/api/v1/checkout/route");

    const created = await call(signupRoute.POST, "/api/v1/auth/signup", post(form("api@example.com")));
    assert.equal(created.status, 202);
    // No e-mail provider in tests, so the development-only preview code comes back too.
    assert.equal(created.body.data.status, "verification_sent");
    assert.match(created.body.data.preview_code, /^\d{6}$/);
    const duplicate = await call(signupRoute.POST, "/api/v1/auth/signup", post(form("api@example.com")));
    assert.deepEqual([duplicate.status, duplicate.body.data.status], [created.status, created.body.data.status]);

    const bad = await call(loginRoute.POST, "/api/v1/auth/login", post({ email: "api@example.com", password: "wrong password" }));
    const unknown = await call(loginRoute.POST, "/api/v1/auth/login", post({ email: "nobody-api@example.com", password: "wrong password" }));
    assert.equal(bad.status, 401);
    assert.deepEqual(bad.body, unknown.body);

    const ok = await call(loginRoute.POST, "/api/v1/auth/login", post({ email: "api@example.com", password: PASSWORD }));
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("set-cookie"), null, "API sign-in returns a token, not a cookie");
    assert.equal(ok.headers.get("cache-control"), "no-store");
    const auth = { authorization: `Bearer ${ok.body.data.token}` };
    assert.equal(ok.body.data.user.email, "api@example.com");
    assert.equal("password_hash" in ok.body.data.user, false);

    assert.equal((await call(me.GET, "/api/v1/me")).status, 401);
    const profile = await call(me.GET, "/api/v1/me", { headers: auth });
    assert.equal(profile.body.data.email_verified, false);

    const refused = await call(checkout.POST, "/api/v1/checkout", post(ORDER, auth));
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error.code, "email_not_verified");

    await db.query("UPDATE users SET email_verified_at = now() WHERE email = 'api@example.com'");
    await handleStripeEvent(db, paid("cs_test_api_1", "api@example.com", ok.body.data.user.id), hookDeps);
    const mine = await call(tickets.GET, "/api/v1/me/tickets", { headers: auth });
    assert.equal(mine.status, 200);
    assert.equal(mine.body.data.length, 1);
    assert.equal(mine.body.data[0].tickets.length, 2);
    assert.deepEqual(mine.body.data[0].amount, { amount: 2000, currency: "eur" });
    assert.equal((await call(tickets.GET, "/api/v1/me/tickets")).status, 401);

    const out = await call(logoutRoute.POST, "/api/v1/auth/logout", { method: "POST", headers: auth });
    assert.equal(out.status, 200);
    assert.equal((await call(me.GET, "/api/v1/me", { headers: auth })).status, 401, "the token is revoked on the server");
  });

  it("the website's form posts set and clear the session cookie, and refuse other origins", async () => {
    await account("forms@example.com");
    const loginRoute = await import("../app/api/auth/login/route");
    const logoutRoute = await import("../app/api/auth/logout/route");
    const me = await import("../app/api/v1/me/route");
    const formPost = (path: string, fields: Record<string, string>, headers: Record<string, string> = { origin: "https://site.test" }) =>
      new Request(`https://site.test${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields) });

    const wrong = await loginRoute.POST(formPost("/api/auth/login", { email: "forms@example.com", password: "wrong password", next: "/events/night" }));
    assert.equal(wrong.status, 303);
    assert.equal(wrong.headers.get("location"), "/login?error=invalid_credentials&next=%2Fevents%2Fnight");
    assert.equal(wrong.headers.get("set-cookie"), null);

    const foreign = await loginRoute.POST(formPost("/api/auth/login", { email: "forms@example.com", password: PASSWORD }, { origin: "https://evil.test" }));
    assert.equal(foreign.headers.get("location"), "/login?error=cross_site_request");
    assert.equal(foreign.headers.get("set-cookie"), null);

    const ok = await loginRoute.POST(formPost("/api/auth/login", { email: "forms@example.com", password: PASSWORD, next: "https://evil.test/x" }));
    assert.equal(ok.headers.get("location"), "/", "an off-site return address is ignored");
    const cookie = ok.headers.getSetCookie().find((c) => c.startsWith("session="))!;
    assert.match(cookie, /HttpOnly/);
    const pair = cookie.split(";")[0];
    assert.equal((await me.GET(new Request("https://site.test/api/v1/me", { headers: { cookie: pair } }), undefined as never)).status, 200);

    const out = await logoutRoute.POST(formPost("/api/auth/logout", {}, { origin: "https://site.test", cookie: pair }));
    assert.equal(out.status, 303);
    assert.ok(out.headers.getSetCookie().some((c) => c.startsWith("session=;") && c.includes("Max-Age=0")));
    assert.equal((await me.GET(new Request("https://site.test/api/v1/me", { headers: { cookie: pair } }), undefined as never)).status, 401);
  });

  it("a cookie session cannot be used from another site", async () => {
    const { token } = await account("cookie@example.com");
    const checkout = await import("../app/api/v1/checkout/route");
    const res = await call(checkout.POST, "/api/v1/checkout", post(ORDER, { cookie: `session=${token}`, origin: "https://evil.test" }));
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, "cross_site_request");
  });

  it("sign up, sign in, wrong code, resend, right code: a confirmed bearer session", async () => {
    const signupRoute = await import("../app/api/v1/auth/signup/route");
    const loginRoute = await import("../app/api/v1/auth/login/route");
    const verifyRoute = await import("../app/api/v1/auth/verify-code/route");
    const resendRoute = await import("../app/api/v1/auth/resend-code/route");
    const me = await import("../app/api/v1/me/route");

    await call(signupRoute.POST, "/api/v1/auth/signup", post(form("api-code@example.com")));
    const session = await call(loginRoute.POST, "/api/v1/auth/login", post({ email: "api-code@example.com", password: PASSWORD }));
    const auth = { authorization: `Bearer ${session.body.data.token}` };
    assert.equal((await call(verifyRoute.POST, "/api/v1/auth/verify-code", post({ code: "000000" }))).status, 401, "needs a session");

    const resent = await call(resendRoute.POST, "/api/v1/auth/resend-code", post({}, auth));
    assert.equal(resent.status, 202);
    const code: string = resent.body.data.preview_code;
    const wrong = await call(verifyRoute.POST, "/api/v1/auth/verify-code", post({ code: code === "000000" ? "000001" : "000000" }, auth));
    assert.deepEqual([wrong.status, wrong.body.error.code], [400, "invalid_code"]);

    const done = await call(verifyRoute.POST, "/api/v1/auth/verify-code", post({ code }, auth));
    assert.equal(done.status, 200);
    assert.equal(done.body.data.user.email_verified, true);
    assert.equal((await call(me.GET, "/api/v1/me", { headers: auth })).status, 401, "the unconfirmed session is replaced");
    assert.equal((await call(me.GET, "/api/v1/me", { headers: { authorization: `Bearer ${done.body.data.token}` } })).body.data.email_verified, true);
  });
});

describe("confirmation code", () => {
  const later = (w: ReturnType<typeof world>, minutes: number) => ({ ...w.deps, now: new Date(NOW.getTime() + minutes * 60_000) });

  it("the e-mail carries a six-digit code; entering it confirms the account and signs in", async () => {
    const w = world();
    const pending = await signup(db, form("code@example.com", { marketing_opt_in: true }), ctx(), w.deps);
    assert.equal(pending.email, "code@example.com");
    const code = codeIn(w.sent[0])!;
    assert.match(code, /^\d{6}$/);
    assert.ok(w.sent[0].html.includes(code) && linkIn(w.sent[0])!.includes("/verify?token="), "code and fallback link in the same e-mail");
    assert.equal((await db.query("SELECT 1 FROM auth_tokens WHERE token_hash = $1", [code])).length, 0, "only a hash of the code is stored");

    const session = await verifyEmailCode(db, { userId: pending.userId, code: ` ${code.slice(0, 3)} ${code.slice(3)} ` }, ctx(), w.deps);
    assert.equal(session.user.email_verified, true);
    assert.equal((await getSessionUser(db, session.token, NOW))?.email, "code@example.com");
    assert.deepEqual(w.crm, ["in:code@example.com:Ada Test"]);
    // Spent: neither the code nor the link from the same e-mail works again.
    await rejects(verifyEmailCode(db, { userId: pending.userId, code }, ctx(), w.deps), "code_expired", 400);
    await rejects(verifyEmail(db, { token: tokenIn(w.sent[0]), password: PASSWORD }, ctx(), w.deps), "invalid_token");
  });

  it("a wrong code is refused and five wrong tries lock the code", async () => {
    const w = world();
    const { userId } = await signup(db, form("guess@example.com"), ctx(), w.deps);
    const code = codeIn(w.sent[0])!;
    const wrong = code === "000000" ? "000001" : "000000";
    await rejects(verifyEmailCode(db, { userId, code: "12ab" }, ctx(), w.deps), "invalid_code", 400);
    for (let i = 0; i < 5; i++) await rejects(verifyEmailCode(db, { userId, code: wrong }, ctx(), w.deps), "invalid_code", 400);
    await rejects(verifyEmailCode(db, { userId, code }, ctx(), w.deps), "code_expired", 400);
    assert.equal((await db.query("SELECT email_verified_at FROM users WHERE id = $1", [userId]))[0].email_verified_at, null);

    // A new code unlocks; the old one stays dead.
    await resendVerification(db, { id: userId }, w.deps);
    assert.notEqual(w.sent.length, 1);
    const fresh = codeIn(w.sent[1])!;
    const session = await verifyEmailCode(db, { userId, code: fresh }, ctx(), w.deps);
    assert.equal(session.user.email_verified, true);
  });

  it("expires after 30 minutes and belongs to one account only", async () => {
    const w = world();
    const a = await signup(db, form("exp-a@example.com"), ctx(), w.deps);
    const b = await signup(db, form("exp-b@example.com"), ctx(), w.deps);
    const codeA = codeIn(w.sent[0])!;
    await rejects(verifyEmailCode(db, { userId: b.userId, code: codeA }, ctx(), w.deps), codeA === codeIn(w.sent[1]) ? "never" : "invalid_code");
    await rejects(verifyEmailCode(db, { userId: a.userId, code: codeA }, ctx(), later(w, 31)), "code_expired");
    await verifyEmailCode(db, { userId: a.userId, code: codeA }, ctx(), later(w, 29));
  });

  it("signing up with an address that already has an account gives a decoy nobody can confirm", async () => {
    await account("owner@example.com");
    const w = world();
    const pending = await signup(db, form("owner@example.com", { password: "attacker password" }), ctx(), w.deps);
    assert.equal(codeIn(w.sent[0]), null, "the owner is told; no code is issued");
    assert.equal((await db.query("SELECT 1 FROM users WHERE id = $1", [pending.userId])).length, 0);
    await rejects(verifyEmailCode(db, { userId: pending.userId, code: "123456" }, ctx(), w.deps), "code_expired");
    await resendVerification(db, { id: pending.userId }, w.deps);
    assert.equal(w.sent.length, 1, "asking again sends nothing");
  });

  it("guessing codes is rate limited per address", async () => {
    const w = world();
    // Explicit addresses: the shared counter can land on one an earlier test has used up.
    const { userId } = await signup(db, form("code-flood@example.com"), { ip: "10.9.9.1" }, w.deps);
    const from = { ip: "10.9.9.2" };
    for (let i = 0; i < 20; i++) await assert.rejects(verifyEmailCode(db, { userId, code: "111111" }, from, w.deps));
    await rejects(verifyEmailCode(db, { userId, code: "111111" }, from, w.deps), "rate_limited", 429);
  });
});

describe("Sign in with Apple from the app", () => {
  it("accepts only a token Apple signed for our app and this request; the private relay address becomes the account", async () => {
    const { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } = await import("jose");
    const { verifyAppleIdentityToken } = await import("../backend/integrations/apple-native");
    const { sha256Hex } = await import("../backend/security");
    const apple = await generateKeyPair("RS256");
    const stranger = await generateKeyPair("RS256");
    const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(apple.publicKey)), kid: "k1", alg: "RS256" }] });
    const nonce = "a-random-value-made-on-the-phone";
    const token = (over: Record<string, unknown> = {}, key = apple.privateKey, aud = "com.neopas.tickets") =>
      new SignJWT({ email: "x7k2@privaterelay.appleid.com", email_verified: "true", is_private_email: "true", nonce: sha256Hex(nonce), ...over })
        .setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer("https://appleid.apple.com").setAudience(aud).setSubject("apple-user-1")
        .setIssuedAt(Math.floor(NOW.getTime() / 1000)).setExpirationTime(Math.floor(NOW.getTime() / 1000) + 600).sign(key);
    const deps = { keys, audiences: ["com.neopas.tickets"], now: NOW };

    const identity = await verifyAppleIdentityToken({ identityToken: await token(), nonce, name: "Ada" }, deps);
    assert.deepEqual(identity, { provider: "apple", subject: "apple-user-1", email: "x7k2@privaterelay.appleid.com", emailVerified: true, name: "Ada" });

    await rejects(verifyAppleIdentityToken({ identityToken: await token(), nonce: "another-nonce-entirely" }, deps), "oauth_failed", 401);
    await rejects(verifyAppleIdentityToken({ identityToken: await token({}, stranger.privateKey), nonce }, deps), "oauth_failed");
    await rejects(verifyAppleIdentityToken({ identityToken: await token({}, apple.privateKey, "com.someone.else"), nonce }, deps), "oauth_failed");
    await rejects(verifyAppleIdentityToken({ identityToken: await token(), nonce }, { ...deps, now: new Date(NOW.getTime() + 3600_000) }), "oauth_failed");
    await rejects(verifyAppleIdentityToken({ identityToken: await token(), nonce }, { ...deps, audiences: [] }), "not_configured", 503);

    // First use creates a confirmed account that still owes the age confirmation; later uses return to it.
    const w = world();
    const first = await signInWithIdentity(db, identity, w.deps, "bearer");
    assert.deepEqual([first.created, first.user.email_verified, first.user.age_confirmed, first.user.has_password], [true, true, false, false]);
    const again = await signInWithIdentity(db, { ...identity, email: null, name: "" }, w.deps, "bearer");
    assert.deepEqual([again.created, again.user.id], [false, first.user.id]);
    assert.equal((await getSessionUser(db, again.token, NOW))?.email, "x7k2@privaterelay.appleid.com");
  });
});

describe("Apple Pay in the app", () => {
  const config = { publishableKey: "pk_test_x", merchantId: "merchant.test.tickets", country: "IT" };
  const fake = () => {
    const calls: { params: PaymentIntentParams; key: string }[] = [];
    return { calls, createIntent: async (params: PaymentIntentParams, key: string) => (calls.push({ params, key }), { id: `pi_test_${calls.length}_${key}`, client_secret: "pi_secret" }) };
  };
  const sent: TicketEmail[] = [];
  const hook = { sendEmail: async (e: TicketEmail) => void sent.push(e), siteUrl: "https://site.test" };

  it("is off until Stripe and the merchant identifier are set, and needs an account that may buy", async () => {
    const buyer = await account("pay-off@example.com");
    const stripe = fake();
    await rejects(createApplePayOrder(db, ORDER, buyer.user, { ...stripe, config: null, now: NOW }), "not_configured", 503);
    await rejects(createApplePayOrder(db, ORDER, null, { ...stripe, config, now: NOW }), "auth_required", 401);
    assert.equal(stripe.calls.length, 0);
  });

  it("holds the seats, asks Stripe for a destination charge, and the paid intent becomes tickets once", async () => {
    const buyer = await account("pay@example.com");
    const stripe = fake();
    const type = (await db.query("SELECT price_cents, sold FROM ticket_types WHERE event_slug = 'night' AND id = 'std'"))[0];
    const order = await createApplePayOrder(db, { ...ORDER, quantity: 2 }, buyer.user, { ...stripe, config, now: NOW });
    const { params } = stripe.calls[0];
    assert.deepEqual([order.amount.amount, params.amount], [type.price_cents * 2, type.price_cents * 2], "the server sets the amount, never the app");
    assert.deepEqual([order.merchant_id, order.merchant_country, order.publishable_key, order.client_secret], ["merchant.test.tickets", "IT", "pk_test_x", "pi_secret"]);
    assert.ok(params.transfer_data.destination && params.application_fee_amount <= params.amount);
    assert.deepEqual([params.metadata.source, params.metadata.user_id, params.receipt_email], ["apple_pay", buyer.user.id, "pay@example.com"]);
    assert.equal((await db.query("SELECT quantity FROM checkout_holds WHERE stripe_session_id = $1", [order.payment_intent]))[0].quantity, 2);

    const intent = { id: order.payment_intent, amount_received: params.amount, currency: params.currency, receipt_email: params.receipt_email, metadata: params.metadata };
    // The intent behind a web Checkout Session carries the same metadata but not our mark: it is fulfilled through its session only.
    const foreign = await handleStripeEvent(db, { type: "payment_intent.succeeded", data: { object: { ...intent, id: "pi_from_checkout", metadata: { ...params.metadata, source: "" } } } }, hook);
    assert.equal(foreign.status, "ignored");
    const first = await handleStripeEvent(db, { type: "payment_intent.succeeded", data: { object: intent } }, hook);
    const again = await handleStripeEvent(db, { type: "payment_intent.succeeded", data: { object: intent } }, hook);
    assert.deepEqual([first.status, again.status], ["created", "duplicate"]);
    assert.equal((await db.query("SELECT sold FROM ticket_types WHERE event_slug = 'night' AND id = 'std'"))[0].sold, type.sold + 2);
    assert.equal((await db.query("SELECT 1 FROM checkout_holds WHERE stripe_session_id = $1", [order.payment_intent])).length, 0);
    const mine = await listMyTickets(db, buyer.user.id, { now: NOW });
    assert.deepEqual([mine[0].quantity, mine[0].tickets.length, mine[0].amount.amount], [2, 2, params.amount]);
    assert.equal(sent.length, 1, "one e-mail with the QR codes");
  });

  it("a cancelled payment frees the seats; a refusal by Stripe leaves no hold behind", async () => {
    const buyer = await account("pay-cancel@example.com");
    const stripe = fake();
    const order = await createApplePayOrder(db, ORDER, buyer.user, { ...stripe, config, now: NOW });
    await handleStripeEvent(db, { type: "payment_intent.canceled", data: { object: { id: order.payment_intent, metadata: stripe.calls[0].params.metadata } } }, hook);
    assert.equal((await db.query("SELECT 1 FROM checkout_holds WHERE stripe_session_id = $1", [order.payment_intent])).length, 0);
    const before = (await db.query("SELECT count(*)::int AS n FROM checkout_holds"))[0].n;
    await rejects(createApplePayOrder(db, ORDER, buyer.user, { createIntent: async () => { throw new Error("stripe down"); }, config, now: NOW }), "payment_provider_error", 502);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM checkout_holds"))[0].n, before);
  });
});
