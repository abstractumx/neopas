// Lifetime passes, the holder's personal live QR at the door, and the name that Sign in with
// Apple shares only once. In-memory PGlite; Stripe and the CRM are faked.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { authSecret } from "../backend/access";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { updateProfile } from "../backend/services/account";
import { signInWithIdentity, toUser, type AuthDeps } from "../backend/services/auth";
import { ENTRY_CODE_SECONDS, issueHolderCode, makeHolderCode } from "../backend/services/pass-entry-code";
import { reserveWithPass } from "../backend/services/pass-reservations";
import { createPassCheckout, getActivePassRow, getMyPass, getPassOffer, LIFETIME_MONTHS, type PassSessionParams } from "../backend/services/passes";
import { scanTicket } from "../backend/services/scan";
import { applySync } from "../backend/services/sync";
import { handleStripeEvent } from "../backend/services/tickets";
import { addMonths } from "../shared/time";
import type { UserDTO } from "../shared/types";

// Saturday 16 Jan 2027, 21:00 in Rome.
const NOW = new Date("2027-01-16T20:00:00Z");
const DOOR = new Date("2027-01-20T22:00:00Z");
const DEFAULTS = { currency: "eur", timezone: "Europe/Rome" };
const CANCEL = { cancelHours: 24 };
const hook = { sendEmail: async () => {}, siteUrl: "https://site.test" };

const PLANS = [
  { id: "pass-3m", name: "3-month pass", months: 3, price: 199, events_per_month: 4 },
  { id: "pass-lifetime", name: "Lifetime pass", lifetime: true, price: 5000, events_per_month: 4 },
];
const night = (slug: string, date: string) => ({
  slug, club: "alpha", title: slug, date, doors: "23:00", min_age: 18,
  ticket_types: [{ id: "std", name: "Standard", price: 20, capacity: 100 }], pass_seats: 5, pass_ticket_type: "std",
});

let db: Db;
let n = 0;
async function user(over: { verified?: boolean } = {}): Promise<UserDTO> {
  const id = `usr_h${++n}`;
  await db.query(
    "INSERT INTO users (id, email, name, email_verified_at, age_confirmed_at) VALUES ($1,$2,$3,$4::timestamptz,$5::timestamptz)",
    [id, `${id}@example.com`, `User ${n}`, over.verified === false ? null : NOW.toISOString(), NOW.toISOString()],
  );
  return toUser((await db.query("SELECT * FROM users WHERE id = $1", [id]))[0]);
}
const paid = (userId: string, plan: string, session: string, amount = 500000) => ({
  type: "checkout.session.completed",
  created: Math.floor(NOW.getTime() / 1000),
  data: { object: { id: session, payment_status: "paid", amount_total: amount, currency: "eur", metadata: { kind: "pass", plan, user_id: userId } } },
});
async function holder(plan = "pass-lifetime"): Promise<UserDTO> {
  const u = await user();
  assert.equal((await handleStripeEvent(db, paid(u.id, plan, `cs_test_${u.id}`), hook)).status, "pass_created");
  return u;
}
const stripe = () => {
  const calls: PassSessionParams[] = [];
  return { calls, deps: { siteUrl: "https://site.test", now: NOW, createSession: async (p: PassSessionParams) => (calls.push(p), { id: `cs_test_pass_${calls.length}`, url: "https://stripe.test/pass" }) } };
};
async function rejects(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${err}`);
    assert.equal(err.code, code, err.message);
    return true;
  });
}

before(async () => {
  db = await createMemoryDb();
  await applySync(db, {
    clubs: [{ slug: "alpha", name: "Alpha", city: "Milano", country: "IT", commission_percent: 10, stripe_account: "acct_ALPHA", pass_accepted: true, pass_fee_percent: 50 }],
    events: [night("a-wed", "2027-01-20"), night("a-thu", "2027-01-21")],
    passes: { enabled: true, currency: "eur", plans: PLANS },
  }, DEFAULTS);
});

describe("lifetime pass", () => {
  it("is synced and offered as a plan that never expires", async () => {
    const offer = await getPassOffer(db, { now: NOW, ...CANCEL });
    const life = offer.plans.find((p) => p.id === "pass-lifetime")!;
    assert.deepEqual([life.lifetime, life.months, life.price, life.purchasable], [true, LIFETIME_MONTHS, { amount: 500000, currency: "eur" }, true]);
    assert.equal(offer.plans.find((p) => p.id === "pass-3m")!.lifetime, false);
  });

  it("refuses a lifetime plan with a length, or a lifetime flag that is not a boolean", async () => {
    const fresh = await createMemoryDb();
    const bad = (plan: Record<string, unknown>) => applySync(fresh, { passes: { enabled: true, currency: "eur", plans: [plan] } }, DEFAULTS);
    await assert.rejects(bad({ id: "x", name: "X", lifetime: true, months: 12, price: 10, events_per_month: 1 }), /months must be left out/);
    await assert.rejects(bad({ id: "x", name: "X", lifetime: "yes", price: 10, events_per_month: 1 }), /lifetime must be true or false/);
    await assert.rejects(bad({ id: "x", name: "X", price: 10, events_per_month: 1 }), /months must be an integer/);
    await fresh.close();
  });

  it("is bought once, says 'for life' everywhere, and stays valid", async () => {
    const buyer = await user();
    const s = stripe();
    await createPassCheckout(db, { plan: "pass-lifetime" }, buyer, s.deps);
    assert.match(s.calls[0].line_items[0].price_data.product_data.description!, /^Valid for life, no expiry, up to 4 events/);
    assert.equal(s.calls[0].line_items[0].price_data.unit_amount, 500000);

    const u = await holder();
    const row = (await db.query("SELECT * FROM passes WHERE user_id = $1", [u.id]))[0];
    assert.equal(row.lifetime, true);
    assert.equal(new Date(row.valid_until).toISOString(), addMonths(NOW, LIFETIME_MONTHS).toISOString());
    assert.ok(await getActivePassRow(db, u.id, new Date("2100-06-01T00:00:00Z")), "still valid in 2100");

    const mine = (await getMyPass(db, u.id, { now: NOW, ...CANCEL }))!;
    assert.deepEqual(mine.plan, { id: "pass-lifetime", name: "Lifetime pass", months: LIFETIME_MONTHS, lifetime: true });
    assert.equal(mine.usage.length, 12, "this month and the eleven after it");
    assert.equal(mine.usage[0].month, "2027-01");

    await rejects(createPassCheckout(db, { plan: "pass-3m" }, u, stripe().deps), "pass_already_active");
  });
});

describe("personal pass QR at the door", () => {
  it("admits the holder's reservation for the event being scanned, once", async () => {
    const u = await holder();
    await reserveWithPass(db, u, "a-wed", {}, { now: NOW });
    const issued = await issueHolderCode(db, u, { now: DOOR });
    assert.ok(issued.code.startsWith("M1.") && issued.qr_svg.startsWith("<svg"));
    assert.equal(issued.valid_seconds, ENTRY_CODE_SECONDS);
    assert.deepEqual(issued.pass && [issued.pass.name, issued.pass.lifetime], ["Lifetime pass", true]);

    const first = await scanTicket(db, issued.code, "a-wed", DOOR);
    assert.equal(first.result, "valid");
    assert.ok(first.result === "valid" && first.pass);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM pass_entries WHERE event_slug = 'a-wed'"))[0].n, 1, "the venue fee is recorded");
    const again = await issueHolderCode(db, u, { now: new Date(DOOR.getTime() + 60_000) });
    assert.equal((await scanTicket(db, again.code, "a-wed", new Date(DOOR.getTime() + 60_000))).result, "already_used");

    // Same person at an event they did not reserve.
    assert.deepEqual(await scanTicket(db, again.code, "a-thu", new Date(DOOR.getTime() + 60_000)), { result: "no_reservation" });
  });

  it("refuses screenshots, forged codes and people without a valid pass", async () => {
    const u = await holder();
    await reserveWithPass(db, u, "a-thu", {}, { now: NOW });
    const issued = await issueHolderCode(db, u, { now: DOOR });
    const late = new Date(DOOR.getTime() + (ENTRY_CODE_SECONDS + 1) * 1000);
    assert.deepEqual(await scanTicket(db, issued.code, "a-thu", late), { result: "expired_code" });
    const [p, id, exp, sig] = issued.code.split(".");
    assert.deepEqual(await scanTicket(db, [p, id, Number(exp) + 3600, sig].join("."), "a-thu", late), { result: "unknown" });
    const other = await user();
    assert.deepEqual(await scanTicket(db, [p, other.id, exp, sig].join("."), "a-thu", DOOR), { result: "unknown" }, "a signature is tied to its account");

    // No pass: the code is issued (the account is registered) but the door says so.
    const noPass = await issueHolderCode(db, other, { now: DOOR });
    assert.equal(noPass.pass, null);
    assert.deepEqual(await scanTicket(db, noPass.code, "a-thu", DOOR), { result: "no_pass" });
    assert.deepEqual(await scanTicket(db, makeHolderCode(other.id, DOOR, "wrong-secret").code, "a-thu", DOOR), { result: "unknown" });
    assert.ok(authSecret(), "tests run with the development secret");

    await rejects(issueHolderCode(db, await user({ verified: false }), { now: DOOR }), "email_not_verified");
    await rejects(issueHolderCode(db, null, { now: DOOR }), "auth_required");
  });
});

describe("account name", () => {
  const deps: AuthDeps = { sendEmail: async () => {}, siteUrl: "https://site.test", crm: { upsertOptIn: async () => {}, setOptOut: async () => {} }, now: NOW };
  const apple = (name: string) => ({ provider: "apple" as const, subject: "apple-sub-1", email: "relay@privaterelay.appleid.com", emailVerified: true, name });
  const nameOf = async (id: string) => (await db.query("SELECT name FROM users WHERE id = $1", [id]))[0].name as string;

  it("keeps the name Apple shares later, never overwrites one, and can be set by the person", async () => {
    const first = await signInWithIdentity(db, apple(""), deps, "bearer");
    assert.equal(await nameOf(first.user.id), "");
    await signInWithIdentity(db, apple("Ada Lovelace"), deps, "bearer");
    assert.equal(await nameOf(first.user.id), "Ada Lovelace", "filled for a returning Apple account");
    await signInWithIdentity(db, apple("Someone Else"), deps, "bearer");
    assert.equal(await nameOf(first.user.id), "Ada Lovelace", "a stored name is never replaced");

    const me = toUser((await db.query("SELECT * FROM users WHERE id = $1", [first.user.id]))[0]);
    assert.equal((await updateProfile(db, me, { name: "  Ada King  " }, deps)).name, "Ada King");
    await rejects(updateProfile(db, me, { name: "   " }, deps), "invalid_request");
  });
});
