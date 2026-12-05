// Accounts, sessions and the access rules, against an in-memory PGlite database.
// No network and no keys: the CRM, Stripe and the identity providers are faked. Since
// 2026-12-05 accounts come only from Apple / Google; the e-mail + password routes answer 410.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { gateDecision, openCookie, sealCookie } from "../backend/access";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { completeProfile, deleteAccount, listMyTickets, updateProfile } from "../backend/services/account";
import { createDevAccount, createSession, getSessionUser, revokeSession, signInWithIdentity, toUser } from "../backend/services/auth";
import { createApplePayOrder, createCheckout, type CheckoutSessionParams, type PaymentIntentParams } from "../backend/services/checkout";
import { scanTicket } from "../backend/services/scan";
import { applySync } from "../backend/services/sync";
import { handleStripeEvent } from "../backend/services/tickets";
import { sha256Hex } from "../backend/security";
import { assertSameOrigin, sessionCookies } from "../backend/session-http";
import { authError, AuthShell } from "../frontend/components/account/AuthForms";
import { m } from "../frontend/messages";
import { loginPath, safeNext } from "../shared/next";
import type { UserDTO } from "../shared/types";

const NOW = new Date("2027-01-16T20:00:00Z");

let db: Db;
let serial = 0;

/** The CRM fake: the account services only ever tell it about an opt-out (account deletion). */
function world() {
  const crm: string[] = [];
  return { crm, deps: { crm: { setOptOut: async (email: string) => void crm.push(`out:${email}`) }, now: NOW } };
}

const google = (subject: string, email: string | null, emailVerified = true) => ({ provider: "google" as const, subject, email, emailVerified, name: "Grace Provider" });

/** The normal way an account comes to exist: Google (or Apple) sign-in, then the 18+ confirmation. */
async function account(email: string): Promise<{ user: UserDTO; token: string }> {
  const s = await signInWithIdentity(db, google(`g-${++serial}`, email), { now: NOW });
  return { user: await completeProfile(db, s.user, { age_confirmed: true }, { now: NOW }), token: s.token };
}

/** An account made with e-mail + password before those closed: such rows are still in the database. */
async function legacyAccount(email: string, opts: { verified?: boolean; optedIn?: boolean } = {}): Promise<UserDTO> {
  const id = `usr_legacy_${++serial}`;
  await db.query(
    `INSERT INTO users (id, email, password_hash, name, email_verified_at, age_confirmed_at, marketing_opt_in, created_at, updated_at)
     VALUES ($1, $2, 'scrypt$131072$8$1$c2FsdA==$a2V5', 'Old Account', $3::timestamptz, $4::timestamptz, $5, $4::timestamptz, $4::timestamptz)`,
    [id, email, opts.verified === false ? null : NOW.toISOString(), NOW.toISOString(), opts.optedIn ?? false],
  );
  return toUser((await db.query("SELECT * FROM users WHERE id = $1", [id]))[0]);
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

describe("sessions", () => {
  it("are random tokens stored only as a hash, rotated on every sign-in, revocable and expiring", async () => {
    const first = await signInWithIdentity(db, google("g-sessions", "Ada@Example.com"), { now: NOW });
    assert.equal(first.user.email, "ada@example.com", "e-mail is stored lower-case");
    assert.equal((await db.query("SELECT 1 FROM sessions WHERE token_hash = $1", [first.token])).length, 0, "the token itself is never stored");
    assert.equal((await db.query("SELECT 1 FROM sessions WHERE token_hash = $1", [sha256Hex(first.token)])).length, 1);

    const second = await signInWithIdentity(db, google("g-sessions", "ada@example.com"), { now: NOW });
    assert.notEqual(second.token, first.token, "every sign-in gets a new session token");
    assert.equal((await getSessionUser(db, second.token, NOW))?.email, "ada@example.com");

    await revokeSession(db, second.token);
    assert.equal(await getSessionUser(db, second.token, NOW), null, "signing out revokes the session on the server");
    assert.ok(await getSessionUser(db, first.token, NOW), "other sessions are untouched");
    assert.equal(await getSessionUser(db, first.token, new Date(NOW.getTime() + 31 * 86_400_000)), null, "sessions expire");
    assert.equal(await getSessionUser(db, "x".repeat(201), NOW), null);
  });
});

describe("Google / Apple sign-in", () => {
  it("links a verified provider e-mail to the existing account instead of duplicating it", async () => {
    const { user } = await account("grace@example.com");
    const viaApple = await signInWithIdentity(db, { provider: "apple", subject: "a-9", email: "Grace@Example.com", emailVerified: true, name: "" }, { now: NOW });
    assert.equal(viaApple.user.id, user.id);
    assert.equal(viaApple.created, false);
    assert.equal((await db.query("SELECT 1 FROM users WHERE email = 'grace@example.com'")).length, 1);
    // Coming back later with a known identity works even if its e-mail changed.
    const subject = (await db.query("SELECT subject FROM identities WHERE user_id = $1 AND provider = 'google'", [user.id]))[0].subject;
    const again = await signInWithIdentity(db, google(subject, "new-address@example.com"), { now: NOW });
    assert.equal(again.user.id, user.id);
    assert.equal((await db.query("SELECT 1 FROM identities WHERE user_id = $1", [user.id])).length, 2);
  });

  it("lets an account made with e-mail + password before they closed back in, with its tickets", async () => {
    const old = await legacyAccount("veteran@example.com");
    await handleStripeEvent(db, paid("cs_test_veteran", "veteran@example.com", old.id));
    const back = await signInWithIdentity(db, { provider: "apple", subject: "a-veteran", email: "veteran@example.com", emailVerified: true, name: "Vera" }, { now: NOW });
    assert.deepEqual([back.user.id, back.created, back.user.age_confirmed], [old.id, false, true]);
    assert.equal((await listMyTickets(db, back.user.id, { now: NOW }))[0].payment_ref, "cs_test_veteran");
  });

  it("does not link or create on an unverified provider e-mail", async () => {
    await account("victim@example.com");
    await rejects(signInWithIdentity(db, google("g-evil", "victim@example.com", false), { now: NOW }), "oauth_email_unverified", 403);
    await rejects(signInWithIdentity(db, google("g-none", null), { now: NOW }), "oauth_email_unverified", 403);
    assert.equal((await db.query("SELECT 1 FROM identities WHERE subject IN ('g-evil','g-none')")).length, 0);
  });

  it("creates a verified account that still has to confirm its age before buying; a marketing choice is ignored", async () => {
    const s = await signInWithIdentity(db, google("g-new", "newcomer@example.com"), { now: NOW });
    assert.equal(s.created, true);
    assert.deepEqual(
      { verified: s.user.email_verified, age: s.user.age_confirmed, optIn: s.user.marketing_opt_in, password: s.user.has_password, name: s.user.name },
      { verified: true, age: false, optIn: false, password: false, name: "Grace Provider" },
    );
    const stripe = fakeStripe();
    await rejects(createCheckout(db, ORDER, s.user, stripe.deps), "account_age_unconfirmed", 403);
    await rejects(completeProfile(db, s.user, { age_confirmed: false }, { now: NOW }), "age_not_confirmed", 400);
    // Old app builds still send marketing_opt_in with the age confirmation: it changes nothing.
    const done = await completeProfile(db, s.user, { age_confirmed: true, marketing_opt_in: true } as { age_confirmed: true }, { now: NOW });
    assert.deepEqual([done.age_confirmed, done.marketing_opt_in], [true, false]);
    assert.equal((await db.query("SELECT marketing_changed_at FROM users WHERE id = $1", [s.user.id]))[0].marketing_changed_at, null);
    await createCheckout(db, ORDER, done, stripe.deps);
    assert.equal(stripe.calls.length, 1);
  });

  it("takes over a never-verified password account: its password and sessions are dropped", async () => {
    const squatter = await legacyAccount("squatted@example.com", { verified: false });
    const squatterSession = await createSession(db, squatter.id, "cookie", NOW);
    const owner = await signInWithIdentity(db, google("g-owner", "squatted@example.com"), { now: NOW });
    assert.equal(owner.user.id, squatter.id);
    assert.deepEqual([owner.user.has_password, owner.user.email_verified], [false, true]);
    assert.equal(await getSessionUser(db, squatterSession.token, NOW), null);
  });
});

describe("buying needs an account", () => {
  it("refuses nobody (401), an unverified e-mail (403), and lets a verified account through", async () => {
    const stripe = fakeStripe();
    await rejects(createCheckout(db, ORDER, null, stripe.deps), "auth_required", 401);

    const unverified = await legacyAccount("buyer-unverified@example.com", { verified: false });
    await assert.rejects(createCheckout(db, ORDER, unverified, stripe.deps), (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.deepEqual([err.status, err.code], [403, "email_not_verified"]);
      assert.doesNotMatch(err.message, /link|sent|code/i, "no message points to an e-mail we sent");
      assert.match(err.message, /Apple or Google/);
      return true;
    });
    assert.equal(stripe.calls.length, 0);

    const legacy = await legacyAccount("buyer@example.com", { optedIn: true });
    await createCheckout(db, { ...ORDER, marketing_opt_in: false }, legacy, stripe.deps);
    const p = stripe.calls[0];
    assert.equal(p.customer_email, "buyer@example.com", "Stripe gets the account's e-mail");
    assert.equal(p.metadata.user_id, legacy.id);
    assert.equal(p.metadata.age_confirmed, "true");
    assert.equal(p.metadata.marketing_opt_in, "true", "the recorded consent comes from the account, not from the request");
  });
});

describe("my tickets", () => {
  it("attaches paid orders to the buyer, says which payment each came from, and never shows another user's tickets", async () => {
    const a = await account("anna@example.com");
    const b = await account("ben@example.com");
    const ra = await handleStripeEvent(db, paid("cs_test_anna_1", "anna@example.com", a.user.id));
    const rb = await handleStripeEvent(db, paid("cs_test_ben_1", "ben@example.com", b.user.id));
    // Paid with a different e-mail at Stripe: still the signed-in buyer's order.
    await handleStripeEvent(db, paid("cs_test_anna_2", "someone.else@example.com", a.user.id));
    // An account that no longer exists does not break fulfilment.
    const orphan = await handleStripeEvent(db, paid("cs_test_orphan", "x@example.com", "usr_gone"));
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
    assert.deepEqual(mineA.map((o) => o.payment_ref).sort(), ["cs_test_anna_1", "cs_test_anna_2"]);
    assert.deepEqual(codesB.sort(), [...rb.tickets].sort());
    assert.equal(codesA.some((c) => codesB.includes(c)), false);
    assert.equal(mineA[0].event.title, "Night");
    assert.ok(mineA[0].tickets[0].qr_svg?.startsWith("<svg"), "the website draws the QR on the account page");
    assert.equal(mineB[0].tickets[0].qr_svg, undefined);
    assert.deepEqual(await listMyTickets(db, "usr_nobody"), []);

    // A pass reservation is an order too, but not a payment: no payment_ref.
    await db.query(
      `INSERT INTO orders (id, stripe_session_id, email, event_slug, ticket_type_id, quantity, amount_cents, currency, age_confirmed, user_id, kind)
       VALUES ('ord_pass_b', 'pass_reservation:pres_b', 'ben@example.com', 'night', 'std', 1, 0, 'eur', TRUE, $1, 'pass')`,
      [b.user.id],
    );
    const refs = (await listMyTickets(db, b.user.id, { now: NOW })).map((o) => [o.order_id === "ord_pass_b", o.payment_ref]);
    assert.deepEqual(refs.sort(), [[false, "cs_test_ben_1"], [true, null]]);

    // Used / valid state follows the door scanner.
    assert.ok(mineB[0].tickets.every((t) => t.status === "valid"));
    await scanTicket(db, rb.tickets[0], "night", NOW);
    const after = (await listMyTickets(db, b.user.id, { now: NOW })).flatMap((o) => o.tickets);
    assert.equal(after.find((t) => t.code === rb.tickets[0])?.status, "used");
    assert.equal(after.find((t) => t.code === rb.tickets[1])?.status, "valid");
  });

  it("adopts earlier guest orders once the same e-mail address is verified by Apple or Google", async () => {
    await handleStripeEvent(db, paid("cs_test_guest", "guest@example.com"));
    const g = await account("guest@example.com");
    assert.equal((await listMyTickets(db, g.user.id, { now: NOW })).length, 1);
  });
});

describe("profile and marketing consent", () => {
  it("only the name can be changed; no marketing choice is taken any more", async () => {
    const legacy = await legacyAccount("quiet@example.com", { optedIn: true });
    const renamed = await updateProfile(db, legacy, { name: "  Quiet One  ", marketing_opt_in: false } as { name: string }, { now: NOW });
    assert.equal(renamed.name, "Quiet One");
    assert.equal(renamed.marketing_opt_in, true, "a recorded choice is neither changed nor re-asked");
    await rejects(updateProfile(db, renamed, { name: "" }, { now: NOW }), "invalid_request", 400);
  });
});

describe("account deletion", () => {
  it("needs only the confirmation box; removes the user, sessions and identities, anonymises orders and opts out", async () => {
    const { user, token } = await account("leaver@example.com");
    const w = world();
    const order = await handleStripeEvent(db, paid("cs_test_leaver", "leaver@example.com", user.id));
    assert.ok(order.status === "created");

    await rejects(deleteAccount(db, user, {}, w.deps), "confirmation_required", 400);
    await rejects(deleteAccount(db, user, { confirm: "yes" }, w.deps), "confirmation_required", 400);
    assert.ok(await getSessionUser(db, token, NOW));
    await deleteAccount(db, user, { confirm: true }, w.deps);

    assert.equal((await db.query("SELECT 1 FROM users WHERE id = $1", [user.id])).length, 0);
    assert.equal((await db.query("SELECT 1 FROM sessions WHERE user_id = $1", [user.id])).length, 0);
    assert.equal((await db.query("SELECT 1 FROM identities WHERE user_id = $1", [user.id])).length, 0);
    assert.equal(await getSessionUser(db, token, NOW), null);
    const kept = (await db.query("SELECT user_id, email, quantity, amount_cents FROM orders WHERE stripe_session_id = 'cs_test_leaver'"))[0];
    assert.deepEqual(kept, { user_id: null, email: "", quantity: 2, amount_cents: 2000 }, "the order stays for the books, without the person");
    assert.equal((await db.query("SELECT 1 FROM tickets t JOIN orders o ON o.id = t.order_id WHERE o.stripe_session_id = 'cs_test_leaver'")).length, 2);
    assert.deepEqual(w.crm, ["out:leaver@example.com"]);
  });

  it("an old password account is deleted the same way, without its password", async () => {
    const legacy = await legacyAccount("old.leaver@example.com");
    await deleteAccount(db, legacy, { confirm: true }, world().deps);
    assert.equal((await db.query("SELECT 1 FROM users WHERE id = $1", [legacy.id])).length, 0);
  });
});

describe("REQUIRE_LOGIN_TO_BROWSE gate", () => {
  it("is off by default and, when on, only lets sign-in, legal and machine endpoints through", () => {
    const decide = (pathname: string, enabled = true, hasPass = false) => gateDecision({ pathname, enabled, hasPass });
    for (const p of ["/", "/events/x", "/map", "/api/events", "/account"]) assert.equal(decide(p, false), "allow");
    // The old e-mail pages are redirected to /login by next.config.ts before the gate runs; here they are ordinary pages.
    for (const p of ["/", "/events/x", "/map/europe", "/browse/clubs", "/account/tickets", "/order/success", "/loginx", "/legalese", "/forgot", "/reset", "/verify"]) {
      assert.equal(decide(p), "redirect", p);
    }
    for (const p of ["/api/events", "/api/v1/events/x", "/api/checkout", "/api/v1/me", "/api/voice-order"]) assert.equal(decide(p), "unauthorized", p);
    for (const p of ["/login", "/signup", "/legal", "/legal/privacy", "/api/auth/logout", "/api/auth/oauth/google/callback",
      "/api/v1/auth/login", "/api/v1/auth/apple", "/api/v1/auth/dev", "/unsubscribe", "/api/stripe/webhook", "/api/admin/sync", "/scan", "/api/scan", "/_next/static/chunk.js"]) {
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
    const post = (headers: Record<string, string>) => new Request("https://site.test/api/account/profile", { method: "POST", headers });
    assert.doesNotThrow(() => assertSameOrigin(post({ origin: "https://site.test", "sec-fetch-site": "same-origin" })));
    assert.doesNotThrow(() => assertSameOrigin(post({ referer: "https://site.test/account?saved=profile" })));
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

  it("shows one of our own messages for an error code in the address, whatever the code", () => {
    assert.equal(authError("oauth_failed"), m.auth.errors.oauth_failed);
    assert.equal(authError("rate_limited"), m.auth.errors.rate_limited);
    // Names every object inherits are not messages: /login?error=__proto__ gets the generic line, not a crash.
    for (const code of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "no_such_code", ""]) {
      assert.equal(authError(code), m.auth.errors.generic, code);
    }
    const page = renderToStaticMarkup(createElement(AuthShell, { title: m.auth.signInTitle, error: "__proto__" }));
    assert.ok(page.includes(`<p class="notice notice--error" role="alert">${m.auth.errors.generic}</p>`));
  });
});

describe("HTTP API with a bearer session", () => {
  const call = async (handler: (req: Request, ctx: never) => Promise<Response>, path: string, init: RequestInit = {}) => {
    const res = await handler(new Request(`https://site.test${path}`, init), undefined as never);
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  const post = (body: unknown, headers: Record<string, string> = {}) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const setNodeEnv = (value: string | undefined) => {
    const env = process.env as Record<string, string | undefined>;
    if (value === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = value;
  };
  const userCount = async () => (await db.query("SELECT count(*)::int AS n FROM users"))[0].n as number;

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

  it("the closed e-mail routes answer 410 email_accounts_closed to everyone and create nothing", async () => {
    const { token } = await account("closed-routes@example.com");
    const before = await userCount();
    const routes = {
      "/api/v1/auth/signup": (await import("../app/api/v1/auth/signup/route")).POST,
      "/api/v1/auth/verify-code": (await import("../app/api/v1/auth/verify-code/route")).POST,
      "/api/v1/auth/resend-code": (await import("../app/api/v1/auth/resend-code/route")).POST,
      "/api/v1/auth/login": (await import("../app/api/v1/auth/login/route")).POST,
    };
    const requests = [
      () => post({ email: "new@example.com", password: "a long enough password", name: "New", age_confirmed: true }),
      () => post({ code: "123456" }, { authorization: `Bearer ${token}` }),
      () => ({ method: "POST" }),
      () => ({ method: "POST", body: "not json" }),
    ];
    for (const [path, handler] of Object.entries(routes)) {
      for (const init of requests) {
        const res = await call(handler, path, init());
        assert.equal(res.status, 410, path);
        assert.deepEqual(res.body, { error: { code: "email_accounts_closed", message: "E-mail accounts are closed: sign in with Apple." } }, path);
        assert.equal(res.headers.get("set-cookie"), null);
      }
    }
    assert.equal(await userCount(), before);
  });

  it("development sign-in: a new verified, age-confirmed bearer account that can buy, read its tickets and sign out", async () => {
    const dev = await import("../app/api/v1/auth/dev/route");
    const me = await import("../app/api/v1/me/route");
    const tickets = await import("../app/api/v1/me/tickets/route");
    const logoutRoute = await import("../app/api/v1/auth/logout/route");

    const named = await call(dev.POST, "/api/v1/auth/dev", post({ name: "UI Robot" }));
    assert.equal(named.status, 201);
    assert.equal(named.headers.get("set-cookie"), null, "a token, not a cookie");
    assert.equal(named.headers.get("cache-control"), "no-store");
    const user: UserDTO = named.body.data.user;
    assert.match(user.email, /^dev-[0-9a-f]{16}@example\.test$/);
    assert.deepEqual([user.name, user.email_verified, user.age_confirmed, user.marketing_opt_in, user.has_password], ["UI Robot", true, true, false, false]);
    assert.ok(Date.parse(named.body.data.expires_at) > Date.now());

    const anonymous = await call(dev.POST, "/api/v1/auth/dev", { method: "POST" }); // no body at all
    assert.equal(anonymous.status, 201);
    assert.equal(anonymous.body.data.user.name, "Test Buyer");
    assert.notEqual(anonymous.body.data.user.email, user.email, "a brand-new account every time");
    assert.equal((await call(dev.POST, "/api/v1/auth/dev", post({ name: 42 }))).status, 400);

    const auth = { authorization: `Bearer ${named.body.data.token}` };
    assert.equal((await call(me.GET, "/api/v1/me", { headers: auth })).body.data.id, user.id);
    // It may buy straight away; the paid order shows with the Checkout Session it came from.
    const stripe = fakeStripe();
    const checkout = await createCheckout(db, ORDER, user, stripe.deps);
    await handleStripeEvent(db, paid(checkout.session_id, user.email, user.id));
    const mine = await call(tickets.GET, "/api/v1/me/tickets", { headers: auth });
    assert.equal(mine.status, 200);
    assert.deepEqual([mine.body.data.length, mine.body.data[0].payment_ref, mine.body.data[0].tickets.length], [1, checkout.session_id, 2]);
    assert.deepEqual(mine.body.data[0].amount, { amount: 2000, currency: "eur" });
    assert.equal((await call(tickets.GET, "/api/v1/me/tickets")).status, 401);

    const out = await call(logoutRoute.POST, "/api/v1/auth/logout", { method: "POST", headers: auth });
    assert.equal(out.status, 200);
    assert.equal((await call(me.GET, "/api/v1/me", { headers: auth })).status, 401, "the token is revoked on the server");
  });

  it("development sign-in answers 404 not_found in production and creates nothing", async () => {
    const dev = await import("../app/api/v1/auth/dev/route");
    const before = await userCount();
    const saved = process.env.NODE_ENV;
    setNodeEnv("production");
    try {
      for (const init of [post({ name: "Intruder" }), { method: "POST" }]) {
        const res = await call(dev.POST, "/api/v1/auth/dev", init);
        assert.deepEqual([res.status, res.body.error.code], [404, "not_found"]);
        assert.equal("data" in res.body, false);
      }
    } finally {
      setNodeEnv(saved);
    }
    await rejects(createDevAccount(db, { name: "Intruder" }, { production: true }), "not_found", 404);
    assert.equal(await userCount(), before);
  });

  it("POST /api/v1/me/complete confirms the age and ignores marketing_opt_in from old app builds", async () => {
    const complete = await import("../app/api/v1/me/complete/route");
    const s = await signInWithIdentity(db, google("g-complete", "complete@example.com"), { now: NOW }, "bearer");
    const auth = { authorization: `Bearer ${s.token}` };
    const refused = await call(complete.POST, "/api/v1/me/complete", post({ age_confirmed: false, marketing_opt_in: true }, auth));
    assert.deepEqual([refused.status, refused.body.error.code], [400, "age_not_confirmed"]);
    const done = await call(complete.POST, "/api/v1/me/complete", post({ age_confirmed: true, marketing_opt_in: true }, auth));
    assert.equal(done.status, 200);
    assert.deepEqual([done.body.data.age_confirmed, done.body.data.marketing_opt_in], [true, false]);
  });

  it("the website's account forms use the session cookie, refuse other origins, and sign out", async () => {
    const { user, token } = await account("forms@example.com");
    const profile = await import("../app/api/account/profile/route");
    const remove = await import("../app/api/account/delete/route");
    const logoutRoute = await import("../app/api/auth/logout/route");
    const me = await import("../app/api/v1/me/route");
    const cookie = `session=${token}`;
    const formPost = (path: string, fields: Record<string, string>, headers: Record<string, string> = { origin: "https://site.test", cookie }) =>
      new Request(`https://site.test${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields) });

    const foreign = await profile.POST(formPost("/api/account/profile", { name: "Mallory" }, { origin: "https://evil.test", cookie }));
    assert.equal(foreign.headers.get("location"), "/account?error=cross_site_request");
    const saved = await profile.POST(formPost("/api/account/profile", { name: "Forms Person", marketing_opt_in: "on" }));
    assert.equal(saved.headers.get("location"), "/account?saved=profile");
    const row = (await db.query("SELECT name, marketing_opt_in FROM users WHERE id = $1", [user.id]))[0];
    assert.deepEqual(row, { name: "Forms Person", marketing_opt_in: false }, "a ticked box from an old page is ignored");

    const unconfirmed = await remove.POST(formPost("/api/account/delete", {}));
    assert.equal(unconfirmed.headers.get("location"), "/account?error=confirmation_required");
    assert.equal((await me.GET(new Request("https://site.test/api/v1/me", { headers: { cookie } }), undefined as never)).status, 200);

    const out = await logoutRoute.POST(formPost("/api/auth/logout", {}));
    assert.equal(out.status, 303);
    assert.ok(out.headers.getSetCookie().some((c) => c.startsWith("session=;") && c.includes("Max-Age=0")));
    assert.equal((await me.GET(new Request("https://site.test/api/v1/me", { headers: { cookie } }), undefined as never)).status, 401);
  });

  it("a cookie session cannot be used from another site", async () => {
    const { token } = await account("cookie@example.com");
    const checkout = await import("../app/api/v1/checkout/route");
    const res = await call(checkout.POST, "/api/v1/checkout", post(ORDER, { cookie: `session=${token}`, origin: "https://evil.test" }));
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, "cross_site_request");
  });
});

describe("old e-mail links", () => {
  it("/verify, /forgot and /reset land on the sign-in page", async () => {
    const { default: config } = await import("../next.config");
    const redirects = await config.redirects!();
    for (const source of ["/verify", "/forgot", "/reset"]) {
      assert.deepEqual(redirects.find((r) => r.source === source), { source, destination: "/login", permanent: false });
    }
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
    const first = await signInWithIdentity(db, identity, { now: NOW }, "bearer");
    assert.deepEqual([first.created, first.user.email_verified, first.user.age_confirmed, first.user.has_password], [true, true, false, false]);
    const again = await signInWithIdentity(db, { ...identity, email: null, name: "" }, { now: NOW }, "bearer");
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
    const foreign = await handleStripeEvent(db, { type: "payment_intent.succeeded", data: { object: { ...intent, id: "pi_from_checkout", metadata: { ...params.metadata, source: "" } } } });
    assert.equal(foreign.status, "ignored");
    const first = await handleStripeEvent(db, { type: "payment_intent.succeeded", data: { object: intent } });
    const again = await handleStripeEvent(db, { type: "payment_intent.succeeded", data: { object: intent } });
    assert.deepEqual([first.status, again.status], ["created", "duplicate"]);
    assert.equal((await db.query("SELECT sold FROM ticket_types WHERE event_slug = 'night' AND id = 'std'"))[0].sold, type.sold + 2);
    assert.equal((await db.query("SELECT 1 FROM checkout_holds WHERE stripe_session_id = $1", [order.payment_intent])).length, 0);
    const mine = await listMyTickets(db, buyer.user.id, { now: NOW });
    assert.deepEqual([mine[0].quantity, mine[0].tickets.length, mine[0].amount.amount], [2, 2, params.amount]);
    assert.equal(mine[0].payment_ref, order.payment_intent, "the app finds the new tickets by the intent it paid");
  });

  it("a cancelled payment frees the seats; a refusal by Stripe leaves no hold behind", async () => {
    const buyer = await account("pay-cancel@example.com");
    const stripe = fake();
    const order = await createApplePayOrder(db, ORDER, buyer.user, { ...stripe, config, now: NOW });
    await handleStripeEvent(db, { type: "payment_intent.canceled", data: { object: { id: order.payment_intent, metadata: stripe.calls[0].params.metadata } } });
    assert.equal((await db.query("SELECT 1 FROM checkout_holds WHERE stripe_session_id = $1", [order.payment_intent])).length, 0);
    const before = (await db.query("SELECT count(*)::int AS n FROM checkout_holds"))[0].n;
    await rejects(createApplePayOrder(db, ORDER, buyer.user, { createIntent: async () => { throw new Error("stripe down"); }, config, now: NOW }), "payment_provider_error", 502);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM checkout_holds"))[0].n, before);
  });
});
