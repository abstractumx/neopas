// End-to-end tests of the service layer against an in-memory PGlite database.
// No network, no Stripe/HubSpot/Anthropic keys: every integration is faked.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { before, describe, it, mock } from "node:test";
import { authSecret } from "../backend/access";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { requireAdmin } from "../backend/services/admin";
import { createCheckout, type CheckoutSessionParams } from "../backend/services/checkout";
import { getEvent, getFacets, listEvents } from "../backend/services/events";
import { rateLimit } from "../backend/services/ratelimit";
import { makeOwnerToken } from "../backend/services/devboard";
import { checkPin, isStaffToken, makeStaffToken, scanTicket, STAFF_SESSION_SECONDS, staffSignIn } from "../backend/services/scan";
import { applySync } from "../backend/services/sync";
import { buildMap, getMapVenues } from "../backend/services/map";
import { getOrderBySession, handleStripeEvent } from "../backend/services/tickets";
import { unsubscribe, verifyUnsubscribeLink } from "../backend/services/unsubscribe";
import { voiceOrder, type VoiceModelAnswer } from "../backend/services/voice";
import { browsePath, parseBrowsePath } from "../shared/browse";
import { toMinorUnits } from "../shared/money";
import { nightDay, zonedIso } from "../shared/time";
import type { UserDTO } from "../shared/types";

// Saturday 16 Jan 2027, 21:00 in Rome.
const NOW = new Date("2027-01-16T20:00:00Z");
const DEFAULTS = { currency: "eur", timezone: "Europe/Rome" };

const payload = () => ({
  clubs: [
    { slug: "club-a", name: "Club A", city: "Milano", country: "it", address: "Via Uno 1", genres: ["house", "disco"], commission_percent: 10, stripe_account: "acct_TESTA", latitude: 45.4642, longitude: 9.19 },
    { slug: "club-b", name: "Club B", city: "Roma", country: "IT", address: "", genres: "techno", commission_percent: 12.5, stripe_account: null },
    { slug: "fest-tokyo", name: "Fest Tokyo", type: "festival", city: "Tokyo", country: "JP", timezone: "Asia/Tokyo", currency: "JPY", commission_percent: 8, stripe_account: "acct_TESTJ", latitude: 35.6595, longitude: 139.7005 },
  ],
  events: [
    { slug: "tonight-a", club: "club-a", title: "Tonight at A", date: "2027-01-16", doors: "23:00", min_age: 18, lineup: "DJ One", description: "d",
      ticket_types: [{ id: "std", name: "Standard", price: 15.5, capacity: 5 }, { id: "vip", name: "VIP", price: 40, capacity: 2 }] },
    { slug: "future-a", club: "club-a", title: "Future at A", date: "2027-02-20", doors: "23:00", min_age: 18, lineup: "", description: "",
      ticket_types: [{ id: "std", name: "Standard", price: 15, capacity: 100 }] },
    { slug: "past-a", club: "club-a", title: "Past at A", date: "2027-01-10", doors: "23:00", min_age: 18, lineup: "", description: "",
      ticket_types: [{ id: "std", name: "Standard", price: 15, capacity: 100 }] },
    { slug: "future-b", club: "club-b", title: "Future at B", date: "2027-01-30", doors: "", min_age: 21, lineup: "", description: "",
      ticket_types: [{ id: "std", name: "Standard", price: 20, capacity: 50 }] },
    { slug: "fest-running", club: "fest-tokyo", title: "Running Fest", date: "2027-01-15", end_date: "2027-01-17", doors: "14:00", min_age: 18, lineup: "", description: "",
      ticket_types: [{ id: "pass", name: "Pass", price: 12000, capacity: 40000 }] },
  ],
});

const fakeStripe = () => {
  const calls: CheckoutSessionParams[] = [];
  return {
    calls,
    deps: {
      siteUrl: "https://site.test",
      now: NOW,
      createSession: async (p: CheckoutSessionParams) => {
        calls.push(p);
        return { id: `cs_test_${calls.length}`, url: `https://stripe.test/pay/${calls.length}` };
      },
    },
  };
};

const order = (over: Record<string, unknown> = {}) => ({
  event: "tonight-a", ticket_type: "std", quantity: 2, age_confirmed: true, ...over,
});

// A signed-in, verified, age-confirmed account (the account rules are tested in accounts.test.ts).
const BUYER: UserDTO = {
  id: "usr_buyer", email: "buyer@example.com", name: "Test Buyer", email_verified: true, age_confirmed: true,
  marketing_opt_in: true, has_password: true, created_at: "2027-01-01T00:00:00.000Z",
  profile: { genres: [], age_group: null, night_types: [], cities: [], completed: false },
};

async function rejects(p: Promise<unknown>, code: string, status?: number) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${err}`);
    assert.equal(err.code, code);
    if (status) assert.equal(err.status, status);
    return true;
  });
}

const completed = (id: string, metadata: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  type: "checkout.session.completed",
  data: { object: { id, payment_status: "paid", amount_total: 3100, currency: "eur", customer_details: { email: "Buyer@Example.com" }, metadata, ...extra } },
});

let db: Db;
before(async () => {
  db = await createMemoryDb();
});

describe("admin sync", () => {
  it("rejects a missing, wrong or unconfigured token", () => {
    assert.throws(() => requireAdmin(null, "secret"), { code: "unauthorized" });
    assert.throws(() => requireAdmin("Bearer wrong", "secret"), { code: "unauthorized" });
    assert.throws(() => requireAdmin("Bearer secretx", "secret"), { code: "unauthorized" });
    assert.throws(() => requireAdmin("Bearer secret", undefined), { code: "not_configured" });
    assert.doesNotThrow(() => requireAdmin("Bearer secret", "secret"));
  });

  it("inserts venues, events and ticket types and returns counts", async () => {
    const res = await applySync(db, payload(), DEFAULTS);
    assert.deepEqual(res, { ok: true, clubs: 3, events: 5, ticket_types: 6 });
    const club = (await db.query("SELECT * FROM clubs WHERE slug = 'club-a'"))[0];
    assert.equal(club.genres, "house, disco");
    assert.equal(club.country, "IT");
    assert.equal(club.type, "club");
    assert.equal(club.timezone, "Europe/Rome");
    assert.equal(club.currency, "eur");
    const price = (await db.query("SELECT price_cents FROM ticket_types WHERE event_slug = 'tonight-a' AND id = 'std'"))[0];
    assert.equal(price.price_cents, 1550);
    const yen = (await db.query("SELECT price_cents FROM ticket_types WHERE event_slug = 'fest-running'"))[0];
    assert.equal(yen.price_cents, 12000, "JPY has no minor unit");
  });

  it("upserts without resetting sold and without deleting", async () => {
    await db.query("UPDATE ticket_types SET sold = 3 WHERE event_slug = 'future-a' AND id = 'std'");
    const p = payload();
    p.clubs = [{ ...p.clubs[0], name: "Club A Renamed" }];
    p.events = [{ ...p.events[1], title: "Future at A v2", ticket_types: [{ id: "std", name: "Standard", price: 17, capacity: 120 }] }];
    await applySync(db, p, DEFAULTS);
    const t = (await db.query("SELECT price_cents, capacity, sold FROM ticket_types WHERE event_slug = 'future-a' AND id = 'std'"))[0];
    assert.deepEqual({ ...t }, { price_cents: 1700, capacity: 120, sold: 3 });
    assert.equal((await db.query("SELECT name FROM clubs WHERE slug = 'club-a'"))[0].name, "Club A Renamed");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM events"))[0].n, 5, "events left out of the payload are kept");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM clubs"))[0].n, 3);
    await db.query("UPDATE ticket_types SET sold = 0 WHERE event_slug = 'future-a'");
  });

  it("validates the payload and changes nothing when any item is invalid", async () => {
    const p = payload();
    p.clubs[0].name = "SHOULD NOT BE SAVED";
    (p.events[0] as Record<string, unknown>).date = "16/01/2027";
    await rejects(applySync(db, p, DEFAULTS), "invalid_request", 400);
    assert.equal((await db.query("SELECT name FROM clubs WHERE slug = 'club-a'"))[0].name, "Club A Renamed");
    await rejects(applySync(db, { events: [{ ...payload().events[0], club: "ghost" }] }, DEFAULTS), "invalid_request");
    await rejects(applySync(db, { clubs: [{ ...payload().clubs[0], timezone: "Mars/Olympus" }] }, DEFAULTS), "invalid_request");
    await rejects(applySync(db, { clubs: [{ ...payload().clubs[0], stripe_account: "not-an-account" }] }, DEFAULTS), "invalid_request");
    await rejects(applySync(db, "nope", DEFAULTS), "invalid_request");
  });
});

describe("venue coordinates", () => {
  const club = (over: Record<string, unknown>) => ({ clubs: [{ ...payload().clubs[1], ...over }] });
  const stored = async () => {
    const r = (await db.query("SELECT latitude, longitude FROM clubs WHERE slug = 'club-b'"))[0];
    return [r.latitude, r.longitude];
  };

  it("stores valid coordinates and exposes them as venue.location", async () => {
    assert.deepEqual((await getEvent(db, "tonight-a", NOW))!.venue.location, { latitude: 45.4642, longitude: 9.19 });
    assert.equal((await getEvent(db, "future-b", NOW))!.venue.location, null);
    await applySync(db, club({ latitude: -90, longitude: 180 }), DEFAULTS);
    assert.deepEqual(await stored(), [-90, 180]);
  });

  it("keeps stored coordinates when the payload omits them, clears them on null", async () => {
    await applySync(db, club({ latitude: 41.9, longitude: 12.5 }), DEFAULTS);
    await applySync(db, club({}), DEFAULTS);
    assert.deepEqual(await stored(), [41.9, 12.5]);
    await applySync(db, club({ latitude: null, longitude: null }), DEFAULTS);
    assert.deepEqual(await stored(), [null, null]);
  });

  it("rejects out-of-range, non-numeric or half-given coordinates", async () => {
    for (const bad of [
      { latitude: 90.1, longitude: 0 }, { latitude: -91, longitude: 0 }, { latitude: 0, longitude: 180.5 }, { latitude: 0, longitude: -181 },
      { latitude: "45.4", longitude: 9.1 }, { latitude: 45.4, longitude: "9.1" }, { latitude: NaN, longitude: 9 },
      { latitude: 45.4 }, { longitude: 9.1 }, { latitude: 45.4, longitude: null }, { latitude: null, longitude: 9.1 },
    ]) {
      await rejects(applySync(db, club(bad), DEFAULTS), "invalid_request", 400);
    }
    assert.deepEqual(await stored(), [null, null], "nothing was written");
  });
});

describe("map", () => {
  it("lists venues with upcoming events only, with counts, tonight flag and link target", async () => {
    const venues = await getMapVenues(db, NOW);
    assert.deepEqual(venues.map((v) => [v.slug, v.upcoming, v.tonight]), [
      ["club-a", 2, true], // tonight-a + future-a; past-a is not counted
      ["club-b", 1, false],
      ["fest-tokyo", 1, true],
    ]);
    const byslug = Object.fromEntries(venues.map((v) => [v.slug, v]));
    assert.equal(byslug["club-a"].href, "/browse/clubs/it/milano/any", "several events: filtered listing");
    assert.equal(byslug["fest-tokyo"].href, "/events/fest-running", "one event: straight to it");
    assert.deepEqual(byslug["fest-tokyo"].location, { latitude: 35.6595, longitude: 139.7005 });
    assert.equal(byslug["club-b"].location, null);
    // Monday noon in Tokyo: the festival is over and drops off the map; nothing is on tonight.
    const later = await getMapVenues(db, new Date("2027-01-18T03:00:00Z"));
    assert.deepEqual(later.map((v) => [v.slug, v.upcoming, v.tonight]), [["club-a", 1, false], ["club-b", 1, false]]);
  });

  it("projects only venues with coordinates that fall inside the region", async () => {
    const venues = await getMapVenues(db, NOW);
    const world = buildMap(venues);
    assert.deepEqual(world.markers.map((m) => m.venue.slug).sort(), ["club-a", "fest-tokyo"], "club-b has no coordinates");
    assert.ok(world.landPath.startsWith("M") && world.landPath.length > 5000);
    const milano = world.markers.find((m) => m.venue.slug === "club-a")!;
    const tokyo = world.markers.find((m) => m.venue.slug === "fest-tokyo")!;
    assert.ok(milano.x < tokyo.x, "Tokyo is east of Milan");
    assert.ok(milano.y < tokyo.y, "Tokyo is south of Milan");
    assert.ok(milano.r > tokyo.r, "more upcoming events, slightly larger marker");
    for (const m of world.markers) {
      assert.ok(m.x >= world.viewBox.x && m.x <= world.viewBox.x + world.viewBox.width);
      assert.ok(m.y >= world.viewBox.y && m.y <= world.viewBox.y + world.viewBox.height);
    }
    assert.deepEqual(buildMap(venues, "europe").markers.map((m) => m.venue.slug), ["club-a"]);
    assert.deepEqual(buildMap(venues, "asia-pacific").markers.map((m) => m.venue.slug), ["fest-tokyo"]);
    assert.deepEqual(buildMap(venues, "americas").markers, []);
    assert.ok(buildMap(venues, "europe").unit < world.unit, "zoomed regions keep markers the same size on screen");
  });

  it("fans out venues in the same city so none hides another", () => {
    const v = (slug: string, latitude: number, longitude: number) => ({
      slug, name: slug, type: "club" as const, city: "Milano", country: "IT", kind: "sale" as const, location: { latitude, longitude }, pass_accepted: false, upcoming: 1, tonight: false, href: "/",
    });
    const { markers } = buildMap([v("a", 45.4642, 9.19), v("b", 45.4642, 9.19), v("c", 45.47, 9.2)]);
    for (let i = 0; i < markers.length; i++) {
      for (let j = i + 1; j < markers.length; j++) {
        const d = Math.hypot(markers[i].x - markers[j].x, markers[i].y - markers[j].y);
        assert.ok(d >= markers[i].r + markers[j].r, `markers ${i} and ${j} are ${d.toFixed(1)} apart`);
      }
    }
  });
});

describe("events listing", () => {
  it("lists upcoming events only, with remaining per ticket type", async () => {
    const { events } = await listEvents(db, { now: NOW });
    assert.deepEqual(events.map((e) => e.slug), ["fest-running", "tonight-a", "future-b", "future-a"]);
    const tonight = events.find((e) => e.slug === "tonight-a")!;
    assert.equal(tonight.tonight, true);
    assert.equal(tonight.starts_at, "2027-01-16T23:00:00+01:00");
    assert.deepEqual(tonight.ticket_types.map((t) => [t.id, t.price.amount, t.price.currency, t.remaining]), [
      ["std", 1550, "eur", 5],
      ["vip", 4000, "eur", 2],
    ]);
    assert.equal(events.find((e) => e.slug === "future-b")!.on_sale, false, "venue without Stripe account is not on sale");
    await db.query("UPDATE ticket_types SET sold = 2 WHERE event_slug = 'tonight-a' AND id = 'std'");
    assert.equal((await getEvent(db, "tonight-a", NOW))!.ticket_types[0].remaining, 3);
    await db.query("UPDATE ticket_types SET sold = 0 WHERE event_slug = 'tonight-a'");
  });

  it("uses the venue timezone and end_date for tonight / past", async () => {
    // 16 Jan 20:00 UTC is already 05:00 on 17 Jan in Tokyo: still the night of the 16th there.
    assert.equal(nightDay(NOW, "Asia/Tokyo"), "2027-01-16");
    const fest = (await getEvent(db, "fest-running", NOW))!;
    assert.equal(fest.tonight, true);
    assert.equal(fest.end_date, "2027-01-17");
    assert.equal(fest.currency, "jpy");
    // Monday 18 Jan 03:00 UTC = noon in Tokyo: the festival (ended 17th) is over, Milan's Saturday too.
    const later = new Date("2027-01-18T03:00:00Z");
    assert.equal((await getEvent(db, "fest-running", later))!.past, true);
    const slugs = (await listEvents(db, { now: later })).events.map((e) => e.slug);
    assert.deepEqual(slugs, ["future-b", "future-a"]);
    // 02:00 Rome time on Sunday: Saturday's party is still "tonight" and on sale.
    const lateNight = new Date("2027-01-17T01:00:00Z");
    assert.equal((await getEvent(db, "tonight-a", lateNight))!.tonight, true);
    assert.equal((await getEvent(db, "past-a", NOW))!.past, true);
  });

  it("filters by type, country, city and tonight, and paginates with a cursor", async () => {
    const slugs = async (o: Parameters<typeof listEvents>[1]) => (await listEvents(db, { now: NOW, ...o })).events.map((e) => e.slug);
    assert.deepEqual(await slugs({ type: "festival" }), ["fest-running"]);
    assert.deepEqual(await slugs({ country: "it" }), ["tonight-a", "future-b", "future-a"]);
    assert.deepEqual(await slugs({ country: "IT", city: "roma" }), ["future-b"]);
    assert.deepEqual(await slugs({ tonight: true }), ["fest-running", "tonight-a"]);
    const p1 = await listEvents(db, { now: NOW, limit: 3 });
    assert.equal(p1.events.length, 3);
    assert.ok(p1.next_cursor);
    const p2 = await listEvents(db, { now: NOW, limit: 3, cursor: p1.next_cursor });
    assert.deepEqual(p2.events.map((e) => e.slug), ["future-a"]);
    assert.equal(p2.next_cursor, null);
    await rejects(listEvents(db, { now: NOW, cursor: "garbage" }), "invalid_cursor");
    const facets = await getFacets(db, NOW);
    assert.deepEqual(facets.types, ["club", "festival"]);
    assert.deepEqual(facets.countries.find((c) => c.country === "IT")!.cities, ["Milano", "Roma"]);
  });
});

describe("checkout", () => {
  it("asks for an explicit confirmation when the event is stricter than 18+", async () => {
    const s = fakeStripe();
    // future-b is a 21+ night: the account's 18+ confirmation is not enough.
    await rejects(createCheckout(db, order({ event: "future-b", age_confirmed: false }), BUYER, s.deps), "age_not_confirmed", 400);
    await rejects(createCheckout(db, order({ event: "future-b", age_confirmed: "true" }), BUYER, s.deps), "age_not_confirmed");
    assert.equal(s.calls.length, 0);
  });

  it("refuses invalid input", async () => {
    const s = fakeStripe();
    for (const bad of [order({ quantity: 0 }), order({ quantity: 11 }), order({ quantity: 1.5 }), order({ event: "../x" }), order({ ticket_type: 5 }), null, []]) {
      await rejects(createCheckout(db, bad, BUYER, s.deps), "invalid_request", 400);
    }
    await rejects(createCheckout(db, order({ event: "ghost" }), BUYER, s.deps), "event_not_found", 404);
    await rejects(createCheckout(db, order({ ticket_type: "ghost" }), BUYER, s.deps), "ticket_type_not_found", 404);
    assert.equal(s.calls.length, 0);
  });

  it("refuses a past event", async () => {
    const s = fakeStripe();
    await rejects(createCheckout(db, order({ event: "past-a" }), BUYER, s.deps), "event_past", 409);
    assert.equal(s.calls.length, 0);
  });

  it("refuses a club without stripe_account", async () => {
    const s = fakeStripe();
    await rejects(createCheckout(db, order({ event: "future-b" }), BUYER, s.deps), "venue_not_payable", 409);
    assert.equal(s.calls.length, 0);
  });

  it("refuses when sold out or remaining < quantity", async () => {
    const s = fakeStripe();
    await rejects(createCheckout(db, order({ ticket_type: "vip", quantity: 3 }), BUYER, s.deps), "not_enough_tickets", 409);
    await db.query("UPDATE ticket_types SET sold = capacity WHERE event_slug = 'tonight-a' AND id = 'vip'");
    await rejects(createCheckout(db, order({ ticket_type: "vip", quantity: 1 }), BUYER, s.deps), "not_enough_tickets", 409);
    await db.query("UPDATE ticket_types SET sold = 0 WHERE event_slug = 'tonight-a'");
    assert.equal(s.calls.length, 0);
  });

  it("creates a destination-charge session with fee, metadata and campaign", async () => {
    const s = fakeStripe();
    // age_confirmed omitted: an 18+ event relies on the account. marketing_opt_in in the body is ignored.
    const res = await createCheckout(db, { event: "tonight-a", ticket_type: "std", quantity: 2, campaign: "spring_promo<script>", marketing_opt_in: false }, BUYER, s.deps);
    assert.equal(res.url, "https://stripe.test/pay/1");
    const p = s.calls[0];
    assert.equal(p.mode, "payment");
    assert.equal(p.allow_promotion_codes, true);
    assert.equal("payment_method_types" in p, false);
    assert.deepEqual(p.line_items[0].price_data.unit_amount, 1550);
    assert.equal(p.line_items[0].price_data.currency, "eur");
    assert.equal(p.line_items[0].quantity, 2);
    assert.equal(p.payment_intent_data.application_fee_amount, 310, "10% of 2 x 15.50");
    assert.equal(p.payment_intent_data.transfer_data.destination, "acct_TESTA");
    assert.deepEqual(p.metadata, {
      event: "tonight-a", ticket_type: "std", quantity: "2", campaign: "spring_promoscript", club: "club-a",
      age_confirmed: "true", marketing_opt_in: "true", user_id: "usr_buyer",
    });
    assert.equal(p.customer_email, "buyer@example.com");
    assert.match(p.success_url, /^https:\/\/site\.test\/order\/success\?session_id=\{CHECKOUT_SESSION_ID\}$/);
  });

  it("charges in the venue currency", async () => {
    const s = fakeStripe();
    await createCheckout(db, order({ event: "fest-running", ticket_type: "pass", quantity: 1 }), BUYER, s.deps);
    assert.equal(s.calls[0].line_items[0].price_data.currency, "jpy");
    assert.equal(s.calls[0].line_items[0].price_data.unit_amount, 12000);
    assert.equal(s.calls[0].payment_intent_data.application_fee_amount, 960);
    await db.query("DELETE FROM checkout_holds WHERE event_slug = 'fest-running'");
  });

  it("counts unexpired pending sessions against remaining, and releases them", async () => {
    const s = fakeStripe();
    // One hold of 2 exists from the test above (capacity 5): 3 left.
    assert.equal((await getEvent(db, "tonight-a", NOW))!.ticket_types[0].remaining, 3);
    await rejects(createCheckout(db, order({ quantity: 4 }), BUYER, s.deps), "not_enough_tickets");
    await createCheckout(db, order({ quantity: 3 }), BUYER, s.deps);
    await rejects(createCheckout(db, order({ quantity: 1 }), BUYER, s.deps), "not_enough_tickets");
    // 40 minutes later both holds have expired.
    const later = new Date(NOW.getTime() + 40 * 60_000);
    assert.equal((await getEvent(db, "tonight-a", later))!.ticket_types[0].remaining, 5);
    await createCheckout(db, order({ quantity: 5 }), BUYER, { ...s.deps, now: later });
    // Stripe says that session expired: seats come back at once.
    const expired = { type: "checkout.session.expired", data: { object: { id: `cs_test_${s.calls.length}` } } };
    await handleStripeEvent(db, expired);
    assert.equal((await getEvent(db, "tonight-a", later))!.ticket_types[0].remaining, 5);
  });

  it("drops the hold when Stripe fails", async () => {
    const deps = { siteUrl: "https://site.test", now: NOW, createSession: async () => { throw new Error("stripe down"); } };
    await db.query("DELETE FROM checkout_holds");
    await rejects(createCheckout(db, order(), BUYER, deps), "payment_provider_error", 502);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM checkout_holds"))[0].n, 0);
  });
});

describe("stripe webhook handler", () => {
  const md = { event: "tonight-a", ticket_type: "std", quantity: "2", campaign: "camp1", club: "club-a", age_confirmed: "true", marketing_opt_in: "true" };
  let codes: string[] = [];

  it("creates the order and tickets and increments sold; nothing is e-mailed", async () => {
    const res = await handleStripeEvent(db, completed("cs_test_hook1", md));
    assert.equal(res.status, "created");
    if (res.status !== "created") return;
    codes = res.tickets;
    assert.equal(codes.length, 2);
    assert.notEqual(codes[0], codes[1]);
    for (const c of codes) assert.match(c, /^[0-9A-Z]{32}$/);
    assert.equal(res.oversold, false);
    assert.equal("emailed" in res, false, "there is no e-mail step to report on");
    const o = (await db.query("SELECT * FROM orders WHERE stripe_session_id = 'cs_test_hook1'"))[0];
    assert.equal(o.email, "buyer@example.com");
    assert.equal(o.quantity, 2);
    assert.equal(o.amount_cents, 3100);
    assert.equal(o.campaign, "camp1");
    assert.equal(o.oversold, false);
    assert.equal(o.marketing_opt_in, true);
    assert.equal(o.email_sent_at, null, "no ticket e-mail is sent");
    assert.equal((await db.query("SELECT sold FROM ticket_types WHERE event_slug = 'tonight-a' AND id = 'std'"))[0].sold, 2);
  });

  it("shows the QR codes on the order page the buyer returns to from Stripe", async () => {
    const view = await getOrderBySession(db, "cs_test_hook1");
    assert.ok(view);
    assert.deepEqual(view.tickets.map((t) => t.code), [...codes].sort());
    assert.ok(view.tickets.every((t) => t.qr_svg.startsWith("<svg")));
    assert.deepEqual([view.event.title, view.event.min_age, view.quantity], ["Tonight at A", 18, 2]);
    assert.equal(await getOrderBySession(db, "cs_test_unknown"), null, "not recorded yet: the page waits and reloads");
  });

  it("is idempotent on replay", async () => {
    const res = await handleStripeEvent(db, completed("cs_test_hook1", md));
    assert.equal(res.status, "duplicate");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM orders WHERE stripe_session_id = 'cs_test_hook1'"))[0].n, 1);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM tickets WHERE event_slug = 'tonight-a'"))[0].n, 2);
    assert.equal((await db.query("SELECT sold FROM ticket_types WHERE event_slug = 'tonight-a' AND id = 'std'"))[0].sold, 2);
  });

  it("handles concurrent deliveries of the same event once", async () => {
    const ev = completed("cs_test_hook_race", { ...md, quantity: "1" });
    const results = await Promise.all([handleStripeEvent(db, ev), handleStripeEvent(db, ev), handleStripeEvent(db, ev)]);
    assert.equal(results.filter((r) => r.status === "created").length, 1);
    assert.equal((await db.query("SELECT sold FROM ticket_types WHERE event_slug = 'tonight-a' AND id = 'std'"))[0].sold, 3);
  });

  it("records an oversold order instead of dropping a paid one", async () => {
    const res = await handleStripeEvent(db, completed("cs_test_hook_over", { ...md, quantity: "4" }));
    assert.equal(res.status, "created");
    if (res.status !== "created") return;
    assert.equal(res.oversold, true);
    assert.equal(res.tickets.length, 4);
    assert.equal((await db.query("SELECT oversold FROM orders WHERE stripe_session_id = 'cs_test_hook_over'"))[0].oversold, true);
    assert.equal((await db.query("SELECT sold FROM ticket_types WHERE event_slug = 'tonight-a' AND id = 'std'"))[0].sold, 7);
    assert.equal((await getEvent(db, "tonight-a", NOW))!.ticket_types[0].remaining, 0, "remaining never goes negative");
  });

  it("an order without a customer e-mail is complete too: nothing to send, nothing to retry", async () => {
    const event = completed("cs_test_hook_mail", { ...md, ticket_type: "vip", quantity: "1" }, { customer_details: { email: null } });
    const first = await handleStripeEvent(db, event);
    assert.equal(first.status, "created");
    assert.equal(first.status === "created" && first.tickets.length, 1);
    assert.equal((await handleStripeEvent(db, event)).status, "duplicate");
    assert.equal((await db.query("SELECT sold FROM ticket_types WHERE event_slug = 'tonight-a' AND id = 'vip'"))[0].sold, 1);
  });

  it("the webhook route answers 200 once the order is stored, and refuses a bad signature", async () => {
    const { default: Stripe } = await import("stripe");
    const { POST } = await import("../app/api/stripe/webhook/route");
    (globalThis as unknown as { __siteDb: Promise<Db> }).__siteDb = Promise.resolve(db);
    const saved = { key: process.env.STRIPE_SECRET_KEY, secret: process.env.STRIPE_WEBHOOK_SECRET };
    process.env.STRIPE_SECRET_KEY = "sk_test_not_a_real_key";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";
    try {
      const body = JSON.stringify({ id: "evt_test_1", object: "event", ...completed("cs_test_hook_route", { ...md, quantity: "1" }) });
      const signed = (signature: string) =>
        POST(new Request("https://site.test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": signature }, body }), undefined as never);
      const header = Stripe.webhooks.generateTestHeaderString({ payload: body, secret: "whsec_test_secret" });
      const ok = await signed(header);
      assert.deepEqual([ok.status, await ok.json()], [200, { received: true, status: "created" }]);
      const replay = await signed(header);
      assert.deepEqual([replay.status, (await replay.json()).status], [200, "duplicate"]);
      const forged = await signed(Stripe.webhooks.generateTestHeaderString({ payload: body, secret: "whsec_someone_else" }));
      assert.deepEqual([forged.status, (await forged.json()).error.code], [400, "invalid_signature"]);
      assert.equal((await db.query("SELECT count(*)::int AS n FROM orders WHERE stripe_session_id = 'cs_test_hook_route'"))[0].n, 1);
    } finally {
      if (saved.key === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = saved.key;
      if (saved.secret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = saved.secret;
    }
  });

  it("ignores unpaid sessions, foreign sessions and other event types", async () => {
    const n = async () => (await db.query("SELECT count(*)::int AS n FROM orders"))[0].n;
    const start = await n();
    assert.equal((await handleStripeEvent(db, completed("cs_x1", md, { payment_status: "unpaid" }))).status, "ignored");
    assert.equal((await handleStripeEvent(db, completed("cs_x2", {}))).status, "ignored");
    assert.equal((await handleStripeEvent(db, completed("cs_x3", { ...md, quantity: "99" }))).status, "ignored");
    assert.equal((await handleStripeEvent(db, { type: "payment_intent.succeeded", data: { object: {} } })).status, "ignored");
    assert.equal(await n(), start);
  });

  describe("scan", () => {
    const at = new Date("2027-01-16T23:30:00Z");
    it("accepts a ticket once, then reports when it was used", async () => {
      const first = await scanTicket(db, codes[0], "tonight-a", at);
      assert.deepEqual(first, { result: "valid", used_at: at.toISOString(), ticket_type: "std" });
      const second = await scanTicket(db, codes[0], "tonight-a", new Date(at.getTime() + 60_000));
      assert.deepEqual(second, { result: "already_used", used_at: at.toISOString() });
    });
    it("lets only one of two simultaneous scans through", async () => {
      const both = await Promise.all([scanTicket(db, codes[1], "tonight-a", at), scanTicket(db, codes[1], "tonight-a", at)]);
      assert.deepEqual(both.map((r) => r.result).sort(), ["already_used", "valid"]);
    });
    it("rejects a ticket for another event without using it", async () => {
      const other = await handleStripeEvent(db, completed("cs_test_scan_other", { ...md, quantity: "1" }));
      assert.equal(other.status, "created");
      const code = other.status === "created" ? other.tickets[0] : "";
      assert.deepEqual(await scanTicket(db, code, "future-a", at), { result: "wrong_event", ticket_event: "tonight-a" });
      assert.equal((await db.query("SELECT used_at FROM tickets WHERE code = $1", [code]))[0].used_at, null);
      // Manual entry: lower case with spaces and dashes still matches.
      const typed = code.toLowerCase().replace(/(.{4})/g, "$1 ").trim();
      assert.equal((await scanTicket(db, typed, "tonight-a", at)).result, "valid");
    });
    it("reports unknown codes and validates input", async () => {
      assert.deepEqual(await scanTicket(db, "NOTATICKETCODE123", "tonight-a", at), { result: "unknown" });
      assert.deepEqual(await scanTicket(db, "https://evil.example/?x=1", "tonight-a", at), { result: "unknown" });
      await rejects(scanTicket(db, "", "tonight-a", at), "invalid_request");
      await rejects(scanTicket(db, codes[0], "", at), "invalid_request");
    });
  });
});

describe("door staff session", () => {
  // Made up for these tests: the site's server key (AUTH_SECRET) signs the staff cookie.
  const KEY = "made-up-server-key-0123456789abcdef-0123456789";
  const OTHER_KEY = "another-made-up-key-fedcba9876543210-fedcba98";
  const PIN = "4321";
  const hmac = (key: string, message: string) => createHmac("sha256", key).update(message).digest("hex");
  const exp = String(Math.floor(NOW.getTime() / 1000) + 12 * 3600);
  /** The cookie as it was signed before the server key did it: keyed with the PIN alone. */
  const oldFormat = (pin: string) => `${exp}.${hmac(`staff-session:${pin}`, exp)}`;
  const environment = process.env as Record<string, string | undefined>;
  const setEnv = (values: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete environment[name];
      else environment[name] = value;
    }
  };

  it("checks the staff PIN", () => {
    const logged = mock.method(console, "error", () => {});
    try {
      assert.throws(() => checkPin("0000", PIN), { code: "wrong_pin", status: 401 });
      assert.throws(() => checkPin(4321, PIN), { code: "wrong_pin" });
      assert.throws(() => checkPin("", PIN), { code: "wrong_pin" });
      assert.throws(() => checkPin(PIN, undefined), { code: "not_configured", status: 503 });
      assert.doesNotThrow(() => checkPin(PIN, PIN));
    } finally {
      logged.mock.restore();
    }
  });

  it("signs a 12-hour token with the server key, over the expiry and the PIN", () => {
    const token = makeStaffToken(PIN, KEY, NOW);
    assert.equal(STAFF_SESSION_SECONDS, 12 * 3600);
    assert.equal(token, `${exp}.${hmac(KEY, `staff-session:${exp}:${PIN}`)}`);
    assert.equal(isStaffToken(token, PIN, KEY, NOW), true);
    assert.equal(isStaffToken(token, PIN, KEY, new Date(NOW.getTime() + 12 * 3600_000 - 1000)), true);
    assert.equal(isStaffToken(token, PIN, KEY, new Date(NOW.getTime() + 12 * 3600_000 + 1000)), false, "expires");
    assert.equal(isStaffToken(token, "9999", KEY, NOW), false, "changing the PIN ends every session");
    assert.equal(isStaffToken(token, PIN, OTHER_KEY, NOW), false, "a token signed with another server key is refused");
    assert.equal(isStaffToken(makeStaffToken(PIN, OTHER_KEY, NOW), PIN, KEY, NOW), false);
    assert.equal(isStaffToken(`9999999999.${token.split(".")[1]}`, PIN, KEY, NOW), false, "a later expiry needs a new signature");
    assert.equal(isStaffToken(`9999999999.${"0".repeat(64)}`, PIN, KEY, NOW), false, "forged");
    assert.equal(isStaffToken(`${token}.more`, PIN, KEY, NOW), false);
    assert.equal(isStaffToken(token.replace(".", ""), PIN, KEY, NOW), false);
    assert.equal(isStaffToken("", PIN, KEY, NOW), false);
    assert.equal(isStaffToken(undefined, PIN, KEY, NOW), false);
    assert.equal(isStaffToken(token, undefined, KEY, NOW), false, "no PIN configured, no session");
    // An owner's session on /development is not a staff session, even with the same text and the same key.
    assert.equal(isStaffToken(makeOwnerToken(PIN, KEY, NOW), PIN, KEY, NOW), false);
  });

  it("refuses a token made with the PIN alone, and never takes the PIN as the key", () => {
    // The format this replaced: staff sign in again, there is nothing to migrate.
    assert.equal(isStaffToken(oldFormat(PIN), PIN, KEY, NOW), false);
    assert.equal(isStaffToken(oldFormat(PIN), PIN, PIN, NOW), false);
    assert.equal(isStaffToken(oldFormat(PIN), PIN, `staff-session:${PIN}`, NOW), false);
    // No server key, or one too short to be a key: no token is a session, not even one made
    // with that same missing or short key, or with the PIN in the key's place.
    const token = makeStaffToken(PIN, KEY, NOW);
    for (const noKey of [undefined, "", PIN, "a-key-of-thirty-one-characters-"]) {
      assert.equal(isStaffToken(token, PIN, noKey, NOW), false, String(noKey));
      assert.equal(isStaffToken(makeStaffToken(PIN, noKey ?? "", NOW), PIN, noKey, NOW), false, String(noKey));
      assert.equal(isStaffToken(makeStaffToken(PIN, PIN, NOW), PIN, noKey, NOW), false, String(noKey));
    }
    assert.equal(isStaffToken(makeStaffToken(PIN, "a-key-of-thirty-two-characters--", NOW), PIN, "a-key-of-thirty-two-characters--", NOW), true);
  });

  it("a copied cookie does not give the PIN away: no four-digit PIN can be checked against it without the server key", () => {
    const signature = makeStaffToken(PIN, KEY, NOW).split(".")[1];
    let checkable = 0;
    for (let n = 0; n < 10_000; n++) {
      const pin = String(n).padStart(4, "0");
      // What someone holding only the cookie could compute for each PIN they try.
      const keyless = [hmac(`staff-session:${pin}`, exp), hmac(pin, exp), hmac(pin, `staff-session:${exp}:${pin}`), hmac("", `staff-session:${exp}:${pin}`)];
      if (keyless.includes(signature)) checkable++;
    }
    assert.equal(checkable, 0);
    assert.notEqual(makeStaffToken(PIN, OTHER_KEY, NOW).split(".")[1], signature, "the same PIN signs differently under another key");
  });

  it("signs in with the right PIN only, and with nobody while the PIN or the server key is missing", () => {
    const logged = mock.method(console, "error", () => {});
    const refusal = (fn: () => unknown): AppError => {
      try {
        fn();
      } catch (err) {
        if (err instanceof AppError) return err;
        throw err;
      }
      throw new Error("expected a refusal");
    };
    try {
      assert.equal(staffSignIn(PIN, PIN, KEY, NOW), makeStaffToken(PIN, KEY, NOW));
      for (const wrong of ["0000", "43210", "", 4321, null, undefined, [PIN], KEY]) {
        assert.throws(() => staffSignIn(wrong, PIN, KEY, NOW), { code: "wrong_pin", status: 401 });
      }
      assert.equal(logged.mock.callCount(), 0, "a wrong PIN is not a configuration problem");

      // No PIN configured (as before): switched off, with a line in the server log.
      const noPin = refusal(() => staffSignIn(PIN, undefined, KEY, NOW));
      assert.deepEqual([noPin.status, noPin.code], [503, "not_configured"]);
      assert.equal(logged.mock.calls.at(-1)?.arguments[0], "[config] STAFF_PIN is not set, so door scanning is switched off.");

      // No usable server key (production without AUTH_SECRET): the same answer for the staff
      // member, right PIN or wrong, and the log names the variable. The PIN never signs instead.
      for (const noKey of [undefined, "", PIN, "a-key-of-thirty-one-characters-"]) {
        for (const typed of [PIN, "0000", ""]) {
          const before = logged.mock.callCount();
          const noServerKey = refusal(() => staffSignIn(typed, PIN, noKey, NOW));
          assert.deepEqual([noServerKey.status, noServerKey.code, noServerKey.message], [503, "not_configured", noPin.message], `${noKey} / ${typed}`);
          const line = String(logged.mock.calls.at(-1)?.arguments[0]);
          assert.ok(logged.mock.callCount() === before + 1 && line.startsWith("[config] AUTH_SECRET (32 or more characters") && line.endsWith("so door scanning is switched off."), line);
          assert.ok(!line.includes(PIN), "the log never holds the PIN");
        }
      }
      assert.equal(noPin.message, "Door scanning is not available yet. Please try again later.");
    } finally {
      logged.mock.restore();
    }
  });

  it("production without AUTH_SECRET: the sign-in route refuses, and no cookie is a session", async () => {
    const { POST } = await import("../app/api/scan/login/route");
    (globalThis as unknown as { __siteDb: Promise<Db> }).__siteDb = Promise.resolve(db);
    const saved = { NODE_ENV: environment.NODE_ENV, STAFF_PIN: environment.STAFF_PIN, AUTH_SECRET: environment.AUTH_SECRET };
    const logged = mock.method(console, "error", () => {});
    let address = 0;
    const signIn = async (pin: string) => {
      const res = await POST(new Request("https://site.test/api/scan/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${++address}` },
        body: JSON.stringify({ pin }),
      }), undefined as never);
      return { status: res.status, code: (await res.json()).error?.code, cookie: res.headers.get("set-cookie") };
    };
    try {
      for (const key of [undefined, "", "only-thirty-one-characters-long"]) {
        setEnv({ NODE_ENV: "production", STAFF_PIN: PIN, AUTH_SECRET: key });
        assert.equal(authSecret(), undefined);
        assert.deepEqual(await signIn(PIN), { status: 503, code: "not_configured", cookie: null }, `right PIN, key ${key}`);
        assert.deepEqual(await signIn("0000"), { status: 503, code: "not_configured", cookie: null }, `wrong PIN, key ${key}`);
        assert.ok(String(logged.mock.calls.at(-1)?.arguments[0]).startsWith("[config] AUTH_SECRET"));
        // Nothing is scannable either: with no key, no cookie passes the check the page and the scan route make.
        for (const cookie of [makeStaffToken(PIN, KEY), oldFormat(PIN), makeStaffToken(PIN, PIN), makeStaffToken(PIN, key ?? "")]) {
          assert.equal(isStaffToken(cookie, environment.STAFF_PIN, authSecret()), false);
        }
      }
      // With the key back, a wrong PIN is a wrong PIN again (the right one goes on to set the cookie).
      setEnv({ NODE_ENV: "production", STAFF_PIN: PIN, AUTH_SECRET: KEY });
      assert.deepEqual(await signIn("0000"), { status: 401, code: "wrong_pin", cookie: null });
      assert.equal(isStaffToken(staffSignIn(PIN, environment.STAFF_PIN, authSecret()), PIN, KEY), true);
      // No PIN configured reads the same as no key.
      setEnv({ NODE_ENV: "production", STAFF_PIN: undefined, AUTH_SECRET: KEY });
      assert.deepEqual(await signIn(PIN), { status: 503, code: "not_configured", cookie: null });
    } finally {
      logged.mock.restore();
      setEnv(saved);
    }
  });

  it("the scanner page and both scan routes hand the server key to the session check", async () => {
    const { readFileSync } = await import("node:fs");
    const read = (file: string) => readFileSync(file, "utf8");
    const check = 'env("STAFF_PIN"), authSecret())';
    assert.ok(read("app/scan/page.tsx").includes(`isStaffToken((await cookies()).get(STAFF_COOKIE)?.value, ${check}`));
    assert.ok(read("app/api/scan/route.ts").includes(`if (!isStaffToken(token, ${check}) throw new AppError(401, "staff_login_required"`));
    const login = read("app/api/scan/login/route.ts");
    assert.ok(login.includes(`staffSignIn(isPlainObject(body) ? body.pin : undefined, ${check}`));
    // Attempts are still counted, per address, before the PIN is looked at; the cookie keeps its name and attributes.
    assert.ok(login.indexOf("rateLimit(await getDb(), `pin:${clientIp(req)}`, 10, 900)") > 0 && login.indexOf("rateLimit(") < login.indexOf("staffSignIn("));
    for (const part of ["cookies()).set(STAFF_COOKIE, token, {", "httpOnly: true", 'secure: process.env.NODE_ENV === "production"', 'sameSite: "strict"', 'path: "/"', "maxAge: STAFF_SESSION_SECONDS"]) {
      assert.ok(login.includes(part), part);
    }
    // Nothing outside the service makes a token, and the service never signs with the PIN as the key.
    for (const file of ["app/scan/page.tsx", "app/api/scan/route.ts", "app/api/scan/login/route.ts"]) assert.ok(!read(file).includes("makeStaffToken"), file);
    const service = read("backend/services/scan.ts");
    assert.ok(!/hmacHex\(\s*`staff-session|hmacHex\(staffPin/.test(service));
    assert.equal(service.split("hmacHex(").length, 2, "one place signs: staffSignature, keyed with the server key");
  });
});

describe("unsubscribe", () => {
  const secret = "unsub-secret";
  const sig = (email: string) => createHmac("sha256", secret).update(email.toLowerCase()).digest("hex");

  it("accepts only hex HMAC-SHA256(secret, lowercased email)", () => {
    assert.equal(verifyUnsubscribeLink("Ann@Example.com", sig("ann@example.com"), secret), "ann@example.com");
    assert.equal(verifyUnsubscribeLink("ann@example.com", sig("ann@example.com").toUpperCase(), secret), "ann@example.com");
    assert.equal(verifyUnsubscribeLink("bob@example.com", sig("ann@example.com"), secret), null);
    assert.equal(verifyUnsubscribeLink("ann@example.com", "deadbeef", secret), null);
    assert.equal(verifyUnsubscribeLink("ann@example.com", sig("ann@example.com"), "other-secret"), null);
    assert.equal(verifyUnsubscribeLink("ann@example.com", sig("ann@example.com"), undefined), null);
    assert.equal(verifyUnsubscribeLink(undefined, undefined, secret), null);
  });

  it("opts the contact out only with a valid signature", async () => {
    const calls: string[] = [];
    const deps = { secret, setOptOut: async (email: string) => (calls.push(email), true) };
    await rejects(unsubscribe("ann@example.com", "0".repeat(64), deps), "invalid_signature", 403);
    assert.equal(calls.length, 0);
    assert.deepEqual(await unsubscribe("ANN@example.com", sig("ann@example.com"), deps), { email: "ann@example.com", contact_found: true });
    assert.deepEqual(calls, ["ann@example.com"]);
    await rejects(unsubscribe("ann@example.com", sig("ann@example.com"), { ...deps, secret: undefined }), "not_configured", 503);
  });
});

describe("voice order", () => {
  const ask = (answer: Partial<VoiceModelAnswer>) => {
    const seen: { system: string }[] = [];
    return {
      seen,
      deps: {
        now: NOW,
        defaultTimezone: "Europe/Rome",
        askModel: async (input: { system: string }) => {
          seen.push(input);
          return { status: "match", event: null, ticket_type: null, quantity: null, message: "ok", ...answer } as VoiceModelAnswer;
        },
      },
    };
  };

  it("gives the model today's date, the timezone and only upcoming events", async () => {
    const a = ask({ status: "none", message: "Nothing fits." });
    const res = await voiceOrder(db, { transcript: "tickets please" }, a.deps);
    assert.deepEqual(res, { status: "none", message: "Nothing fits." });
    assert.match(a.seen[0].system, /Saturday 2027-01-16 \(timezone Europe\/Rome\)/);
    assert.ok(a.seen[0].system.includes('slug "future-a"'));
    assert.ok(!a.seen[0].system.includes("past-a"));
  });

  it("returns a validated match with server-side prices", async () => {
    const res = await voiceOrder(db, { transcript: "two for future a" }, ask({ event: "future-a", ticket_type: "std", quantity: 2, message: "Two standard tickets." }).deps);
    assert.equal(res.status, "match");
    if (res.status !== "match") return;
    assert.deepEqual([res.event, res.ticket_type, res.quantity, res.summary], ["future-a", "std", 2, "Two standard tickets."]);
    assert.deepEqual(res.details.total, { amount: 3400, currency: "eur" });
  });

  it("never trusts the model: invented events, types, quantities and sold-out types are not a match", async () => {
    const run = (a: Partial<VoiceModelAnswer>) => voiceOrder(db, { transcript: "x" }, ask(a).deps);
    assert.equal((await run({ event: "invented", ticket_type: "std", quantity: 1 })).status, "clarify");
    assert.equal((await run({ event: "past-a", ticket_type: "std", quantity: 1 })).status, "clarify");
    assert.equal((await run({ event: "future-a", ticket_type: "gold", quantity: 1 })).status, "clarify");
    assert.equal((await run({ event: "future-a", ticket_type: "std", quantity: 50 })).status, "clarify");
    assert.equal((await run({ event: "future-a", ticket_type: "std", quantity: 0 })).status, "clarify");
    assert.equal((await run({ event: "tonight-a", ticket_type: "std", quantity: 1 })).status, "none", "sold out");
    assert.equal((await run({ event: "future-b", ticket_type: "std", quantity: 1 })).status, "none", "venue not payable");
    assert.equal((await run({ status: "clarify", message: "Which night?" })).status, "clarify");
  });

  it("validates input before calling the model", async () => {
    const a = ask({});
    await rejects(voiceOrder(db, { transcript: "" }, a.deps), "invalid_request");
    await rejects(voiceOrder(db, { transcript: "x".repeat(501) }, a.deps), "invalid_request");
    await rejects(voiceOrder(db, { transcript: "x", history: [{ role: "system", content: "hi" }] }, a.deps), "invalid_request");
    await rejects(voiceOrder(db, { transcript: "x", timezone: "Nowhere/City" }, a.deps), "invalid_request");
    assert.equal(a.seen.length, 0);
  });
});

describe("helpers", () => {
  it("converts decimal prices to minor units", () => {
    assert.equal(toMinorUnits(15, "eur"), 1500);
    assert.equal(toMinorUnits(15.5, "eur"), 1550);
    assert.equal(toMinorUnits(19.99, "usd"), 1999);
    assert.equal(toMinorUnits(3500, "jpy"), 3500);
    assert.equal(toMinorUnits(15.555, "eur"), null);
    assert.equal(toMinorUnits(10.5, "jpy"), null);
    assert.equal(toMinorUnits(0, "eur"), null);
    assert.equal(toMinorUnits("15", "eur"), null);
  });
  it("formats venue-local times with the right offset", () => {
    assert.equal(zonedIso("2027-07-10", "23:00", "Europe/Rome"), "2027-07-10T23:00:00+02:00");
    assert.equal(zonedIso("2027-01-10", "22:00", "America/New_York"), "2027-01-10T22:00:00-05:00");
  });
  it("round-trips filter paths", () => {
    assert.equal(browsePath({}), "/");
    const path = browsePath({ type: "festival", country: "IT", city: "Reggio Emilia", tonight: true });
    assert.equal(path, "/browse/festivals/it/reggio%20emilia/tonight");
    assert.deepEqual(parseBrowsePath(["festivals", "it", "reggio%20emilia", "tonight"]), { type: "festival", country: "IT", city: "reggio emilia", tonight: true });
    assert.equal(parseBrowsePath(["nope", "all", "all", "any"]), null);
  });
  it("rate limits per key and window", async () => {
    for (let i = 0; i < 3; i++) await rateLimit(db, "t:1", 3, 60, NOW);
    await rejects(rateLimit(db, "t:1", 3, 60, NOW), "rate_limited", 429);
    await rateLimit(db, "t:2", 3, 60, NOW);
    await rateLimit(db, "t:1", 3, 60, new Date(NOW.getTime() + 61_000));
  });
});
