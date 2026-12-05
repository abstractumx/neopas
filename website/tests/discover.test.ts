// "Discover" listings: information-only events that are not sold here. PGlite, no network.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { toUser } from "../backend/services/auth";
import { createCheckout } from "../backend/services/checkout";
import { getDiscover, getDiscoverMarkers, listDiscover, safeOfficialUrl } from "../backend/services/discover";
import { getEvent, listEvents } from "../backend/services/events";
import { buildMap, getMapVenues } from "../backend/services/map";
import { reserveWithPass } from "../backend/services/pass-reservations";
import { applySync } from "../backend/services/sync";
import { handleStripeEvent } from "../backend/services/tickets";
import { DiscoverDetail, DiscoverList } from "../frontend/components/events/Discover";
import { REGION_SQL } from "../backend/services/discover";
import { MAP_REGIONS } from "../backend/services/map";
import { REGION_IDS, regionOf } from "../shared/regions";

const NOW = new Date("2027-01-16T20:00:00Z");
const DEFAULTS = { currency: "eur", timezone: "Europe/Rome" };

const item = (slug: string, over: Record<string, unknown> = {}) => ({
  slug, name: `Name of ${slug}`, type: "festival", city: "Bogotá", country: "co", latitude: 4.711, longitude: -74.0721,
  genres: "techno", date: "2027-02-10", end_date: null, official_url: `https://example.com/${slug}`, verified_on: "2027-01-10", ...over,
});
const list = () => [
  item("d-bogota"),
  item("d-chicago", { city: "Chicago", country: "US", latitude: 41.8781, longitude: -87.6298, type: "club", date: "2027-01-20", verified_on: "" }),
  item("d-seoul", { city: "Seoul", country: "KR", latitude: 37.5665, longitude: 126.978, date: "2027-03-01", end_date: "2027-03-03" }),
  item("d-nowhere", { latitude: null, longitude: null, country: "", city: "" }),
  item("d-over", { date: "2027-01-10", end_date: "2027-01-15" }),
  item("d-ends-today", { date: "2027-01-14", end_date: "2027-01-16" }),
];

let db: Db;
before(async () => {
  db = await createMemoryDb();
  await applySync(db, {
    clubs: [{ slug: "club", name: "Club", city: "Milano", country: "IT", commission_percent: 10, stripe_account: "acct_TEST", latitude: 45.46, longitude: 9.19, pass_accepted: true, pass_fee_percent: 50 }],
    events: [{ slug: "night", club: "club", title: "Night", date: "2027-02-20", doors: "23:00", ticket_types: [{ id: "std", name: "Standard", price: 10, capacity: 50 }], pass_seats: 5, pass_ticket_type: "std" }],
    passes: { enabled: true, currency: "eur", plans: [{ id: "p3", name: "3 months", months: 3, price: 100, events_per_month: 2 }] },
    discover: list(),
  }, DEFAULTS);
});

describe("sync: discover", () => {
  it("validates strictly and changes nothing on any error", async () => {
    const fresh = await createMemoryDb();
    const bad = async (over: Record<string, unknown>, hint: RegExp) => {
      await assert.rejects(applySync(fresh, { discover: [item("ok-one"), item("d-bad", over)] }, DEFAULTS), (err: unknown) => {
        assert.ok(err instanceof AppError && err.code === "invalid_request", String(err));
        assert.match(err.message, hint);
        return true;
      });
    };
    for (const url of ["http://example.com/x", "javascript:alert(1)", "//example.com", "example.com", "https://user:pw@example.com/", "https://localhost/", "data:text/html,x",
      "https://example.com/a b", "https://example.com/\"onclick=", `https://example.com/${"a".repeat(500)}`, "", null, 5]) {
      await bad({ official_url: url }, /official_url/);
    }
    await bad({ latitude: 91 }, /latitude/);
    await bad({ longitude: -181 }, /longitude/);
    await bad({ latitude: null }, /given together/);
    await bad({ longitude: null }, /given together/);
    await bad({ latitude: "4.7" }, /latitude/);
    await bad({ date: "10/02/2027" }, /'date'/);
    await bad({ end_date: "2027-02-01" }, /end_date/);
    await bad({ verified_on: "yesterday" }, /verified_on/);
    await bad({ type: "concert" }, /type/);
    await bad({ country: "Colombia" }, /country/);
    await bad({ name: "x".repeat(201) }, /name/);
    await bad({ name: "" }, /name/);
    await bad({ name: "line\nbreak" }, /name/);
    await bad({ genres: ["techno"] }, /genres/);
    await bad({ slug: "Bad Slug" }, /slug/);
    await bad({ slug: "ok-one" }, /duplicated/);
    await assert.rejects(applySync(fresh, { discover: "all" }, DEFAULTS), /discover: must be an array/);
    assert.equal((await fresh.query("SELECT 1 FROM discover_listings")).length, 0);
    await fresh.close();
  });

  it("stores the listing, normalised", async () => {
    const row = (await db.query("SELECT * FROM discover_listings WHERE slug = 'd-bogota'"))[0];
    assert.deepEqual(
      [row.country, row.last_date, row.official_url, row.verified_on, row.latitude],
      ["CO", "2027-02-10", "https://example.com/d-bogota", "2027-01-10", 4.711],
    );
  });

  it("treats the array as the complete list: upserts, removes the rest; no key leaves everything", async () => {
    const fresh = await createMemoryDb();
    assert.equal((await applySync(fresh, { discover: list() }, DEFAULTS)).discover, 6);
    const untouched = await applySync(fresh, { clubs: [], events: [] }, DEFAULTS);
    assert.equal("discover" in untouched, false);
    assert.equal((await fresh.query("SELECT 1 FROM discover_listings")).length, 6, "omitted key: stored listings stay");

    await applySync(fresh, { discover: [item("d-bogota", { name: "Renamed" }), item("d-new")] }, DEFAULTS);
    const rows = await fresh.query<{ slug: string; name: string }>("SELECT slug, name FROM discover_listings ORDER BY slug");
    assert.deepEqual(rows, [{ slug: "d-bogota", name: "Renamed" }, { slug: "d-new", name: "Name of d-new" }]);
    assert.equal((await applySync(fresh, { discover: [] }, DEFAULTS)).discover, 0);
    assert.equal((await fresh.query("SELECT 1 FROM discover_listings")).length, 0, "an empty list clears them");
    await fresh.close();
  });
});

describe("reading discover listings", () => {
  it("hides past listings even though they are still stored", async () => {
    const { listings } = await listDiscover(db, { now: NOW });
    assert.deepEqual(listings.map((d) => d.slug), ["d-ends-today", "d-chicago", "d-bogota", "d-nowhere", "d-seoul"]);
    assert.equal(await getDiscover(db, "d-over", NOW), null);
    assert.equal((await db.query("SELECT 1 FROM discover_listings WHERE slug = 'd-over'")).length, 1);
    assert.equal((await listDiscover(db, { now: new Date("2027-01-17T00:00:01Z") })).listings.some((d) => d.slug === "d-ends-today"), false);
    const one = (await getDiscover(db, "d-chicago", NOW))!;
    assert.deepEqual([one.url, one.official_url, one.verified_on, one.type], ["/discover/d-chicago", "https://example.com/d-chicago", null, "club"]);
  });

  it("filters by type, country and region, and paginates", async () => {
    const slugs = async (o: Parameters<typeof listDiscover>[1]) => (await listDiscover(db, { ...o, now: NOW })).listings.map((d) => d.slug);
    assert.deepEqual(await slugs({ country: "us" }), ["d-chicago"]);
    assert.deepEqual(await slugs({ type: "club" }), ["d-chicago"]);
    assert.deepEqual(await slugs({ region: "americas" }), ["d-ends-today", "d-chicago", "d-bogota"]);
    assert.deepEqual(await slugs({ region: "asia-pacific" }), ["d-seoul"]);
    assert.deepEqual(await slugs({ region: "europe" }), []);
    const first = await listDiscover(db, { limit: 2, now: NOW });
    assert.equal(first.listings.length, 2);
    const second = await listDiscover(db, { limit: 2, cursor: first.next_cursor, now: NOW });
    assert.deepEqual(second.listings.map((d) => d.slug), ["d-bogota", "d-nowhere"]);
    await assert.rejects(listDiscover(db, { cursor: "garbage", now: NOW }), { code: "invalid_cursor" });
  });

  it("serves the same through the API", async () => {
    (globalThis as unknown as { __siteDb: Promise<Db> }).__siteDb = Promise.resolve(db);
    await db.query("UPDATE discover_listings SET date = '2999-01-01', last_date = '2999-01-02' WHERE slug = 'd-seoul'"); // the route uses the real clock
    const { GET } = await import("../app/api/v1/discover/route");
    const ok = await GET(new Request("https://site.test/api/v1/discover?region=asia-pacific&limit=5"), undefined as never);
    const body = await ok.json();
    assert.equal(ok.status, 200);
    assert.deepEqual(body.data.map((d: { slug: string }) => d.slug), ["d-seoul"]);
    assert.deepEqual(body.pagination, { next_cursor: null, has_more: false });
    assert.match(ok.headers.get("cache-control") ?? "", /s-maxage/);
    assert.equal((await GET(new Request("https://site.test/api/v1/discover?region=mars"), undefined as never)).status, 400);
    await db.query("UPDATE discover_listings SET date = '2027-03-01', last_date = '2027-03-03' WHERE slug = 'd-seoul'");
  });
});

describe("discover on the map", () => {
  it("adds markers of their own kind that link to the listing page, never off-site", async () => {
    const [venues, discover] = [await getMapVenues(db, NOW), await getDiscoverMarkers(db, NOW)];
    assert.deepEqual(venues.map((v) => v.kind), ["sale"]);
    assert.equal(discover.length, 5);
    assert.ok(discover.every((d) => d.kind === "discover" && d.href.startsWith("/discover/") && !d.pass_accepted && !d.tonight));
    const world = buildMap([...venues, ...discover]);
    assert.deepEqual(world.markers.map((x) => x.venue.kind).sort(), ["discover", "discover", "discover", "discover", "sale"], "the one without coordinates is list-only");
    const americas = buildMap([...venues, ...discover], "americas");
    assert.deepEqual(americas.markers.map((x) => x.venue.name).sort(), ["Name of d-bogota", "Name of d-chicago", "Name of d-ends-today"]);
    assert.ok(americas.markers.every((x) => x.venue.kind === "discover"));
  });
});

describe("discover listings cannot be bought or reserved", () => {
  it("are invisible to events, checkout and pass reservations", async () => {
    assert.equal(await getEvent(db, "d-bogota", NOW), null);
    assert.equal((await listEvents(db, { now: NOW })).events.some((e) => e.slug.startsWith("d-")), false);

    await db.query("INSERT INTO users (id, email, name, email_verified_at, age_confirmed_at) VALUES ('usr_d', 'd@example.com', 'D', now(), now())");
    const buyer = toUser((await db.query("SELECT * FROM users WHERE id = 'usr_d'"))[0]);
    const calls: unknown[] = [];
    const deps = { siteUrl: "https://site.test", now: NOW, createSession: async (p: unknown) => (calls.push(p), { id: "cs_x", url: "https://stripe.test" }) };
    for (const ticket_type of ["std", "d-bogota"]) {
      await assert.rejects(createCheckout(db, { event: "d-bogota", ticket_type, quantity: 1 }, buyer, deps), { code: "event_not_found", status: 404 });
    }
    assert.equal(calls.length, 0);

    await handleStripeEvent(db, {
      type: "checkout.session.completed", created: Math.floor(NOW.getTime() / 1000),
      data: { object: { id: "cs_test_d_pass", payment_status: "paid", amount_total: 10000, currency: "eur", metadata: { kind: "pass", plan: "p3", user_id: "usr_d" } } },
    }, { sendEmail: async () => {}, siteUrl: "https://site.test" });
    await reserveWithPass(db, buyer, "night", {}, { now: NOW }); // the pass itself works
    await assert.rejects(reserveWithPass(db, buyer, "d-bogota", {}, { now: NOW }), { code: "event_not_found", status: 404 });
    assert.equal((await db.query("SELECT 1 FROM orders WHERE event_slug LIKE 'd-%'")).length, 0);
    assert.equal((await db.query("SELECT 1 FROM tickets WHERE event_slug LIKE 'd-%'")).length, 0);
  });
});

describe("rendering untrusted listing text", () => {
  const hostile = {
    slug: "d-hostile", name: `<script>alert("x")</script><img src=x onerror=alert(1)>`, type: "festival" as const, city: `"><svg onload=alert(1)>`, country: "CO",
    location: null, genres: `</dd><a href="javascript:alert(1)">techno</a>`, date: "2027-02-10", end_date: null,
    official_url: "https://example.com/path?a=1&b=<2>", verified_on: "2027-01-10", url: "/discover/d-hostile",
  };

  it("escapes names, places and genres on the page and in the list", () => {
    for (const html of [renderToStaticMarkup(createElement(DiscoverDetail, { listing: hostile })), renderToStaticMarkup(createElement(DiscoverList, { listings: [hostile] }))]) {
      assert.equal(/<script|<img|<svg|onerror=alert\(1\)>|href="javascript:/i.test(html), false, html);
      assert.ok(html.includes("&lt;script&gt;"));
    }
  });

  it("renders one outbound link: new tab, no opener, no referrer, nofollow, and says it is not sold here", () => {
    const html = renderToStaticMarkup(createElement(DiscoverDetail, { listing: hostile }));
    const links = [...html.matchAll(/<a [^>]*href="https:[^>]*>/g)].map((x) => x[0]);
    assert.equal(links.length, 1);
    assert.match(links[0], /target="_blank"/);
    assert.match(links[0], /rel="noopener noreferrer nofollow"/);
    assert.match(links[0], /href="https:\/\/example\.com\/path\?a=1&amp;b=&lt;2&gt;"/);
    assert.ok(html.includes("Not sold here. Tickets on the official site."));
    assert.equal(/buy|pass accepted|€|\$/i.test(html.replace(/<[^>]+>/g, " ")), false, "no price, no buying words, no pass mark");
    const none = renderToStaticMarkup(createElement(DiscoverDetail, { listing: { ...hostile, official_url: "" } }));
    assert.equal(/target="_blank"/.test(none), false, "no usable address: no button at all");
  });

  it("only ever hands out https addresses", () => {
    assert.equal(safeOfficialUrl("https://example.com/a"), "https://example.com/a");
    for (const bad of ["http://example.com", "javascript:alert(1)", "https://u:p@example.com", "https://localhost", "/relative", "", null, 7]) assert.equal(safeOfficialUrl(bad), null);
  });
});

describe("regions", () => {
  const PLACES: [string, number, number, string][] = [
    ["Cape Town", -33.9249, 18.4241, "africa-middle-east"],
    ["Marrakech", 31.6295, -7.9811, "africa-middle-east"],
    ["Cairo", 30.0444, 31.2357, "africa-middle-east"],
    ["Dubai", 25.2048, 55.2708, "africa-middle-east"],
    ["Istanbul", 41.0082, 28.9784, "africa-middle-east"],
    ["Tbilisi", 41.7151, 44.8271, "africa-middle-east"],
    ["Sharm el-Sheikh", 27.9158, 34.33, "africa-middle-east"],
    ["Tel Aviv", 32.0853, 34.7818, "africa-middle-east"],
    ["Tunis", 36.8065, 10.1815, "africa-middle-east"],
    ["Male", 4.1755, 73.5093, "asia-pacific"],
    ["Auckland", -36.8509, 174.7645, "asia-pacific"],
    ["Almaty", 43.222, 76.8512, "asia-pacific"],
    ["Vladivostok", 43.1155, 131.8855, "asia-pacific"],
    ["Reykjavik", 64.1466, -21.9426, "europe"],
    ["Moscow", 55.7558, 37.6173, "europe"],
    ["Sochi", 43.6028, 39.7342, "europe"],
    ["Ayia Napa", 34.9887, 34.0005, "europe"],
    ["Rhodes", 36.4341, 28.2176, "europe"],
    ["Heraklion", 35.3387, 25.1442, "europe"],
    ["Valletta", 35.8989, 14.5146, "europe"],
    ["Tarifa", 36.0143, -5.6044, "europe"],
    ["Las Palmas", 28.1235, -15.4363, "europe"],
    ["Honolulu", 21.3069, -157.8583, "americas"],
    ["Nuuk", 64.1814, -51.6941, "americas"],
    ["Recife", -8.0476, -34.877, "americas"],
  ];

  it("puts well-known places where a visitor would look for them", () => {
    for (const [name, lat, lon, region] of PLACES) assert.equal(regionOf(lat, lon), region, name);
  });

  it("gives every coordinate exactly one region, the same in SQL as in code", async () => {
    // A 2.5-degree grid of the whole globe, edges included, plus the places above.
    const rows = await db.query<{ latitude: number; longitude: number; region: string }>(
      `SELECT latitude::float8 AS latitude, longitude::float8 AS longitude, ${REGION_SQL} AS region
         FROM generate_series(-90, 90, 2.5) AS latitude, generate_series(-180, 180, 2.5) AS longitude`,
    );
    assert.equal(rows.length, 73 * 145);
    const seen = new Set<string>();
    for (const r of rows) {
      assert.ok((REGION_IDS as string[]).includes(r.region), `${r.latitude},${r.longitude} has no region`);
      assert.equal(regionOf(r.latitude, r.longitude), r.region, `${r.latitude},${r.longitude}`);
      seen.add(r.region);
    }
    assert.equal(seen.size, 4);
    assert.deepEqual([...MAP_REGIONS].sort(), ["world", ...REGION_IDS].sort(), "each region has a map");
  });

  it("filters listings by that one region", async () => {
    const fresh = await createMemoryDb();
    await applySync(fresh, { discover: PLACES.map(([, latitude, longitude], i) => item(`place-${i}`, { latitude, longitude })).concat(item("no-coordinates", { latitude: null, longitude: null })) }, DEFAULTS);
    const found = new Map<string, string[]>();
    for (const region of REGION_IDS) {
      for (const d of (await listDiscover(fresh, { region, limit: 100, now: NOW })).listings) found.set(d.slug, [...(found.get(d.slug) ?? []), region]);
    }
    PLACES.forEach(([name, , , region], i) => assert.deepEqual(found.get(`place-${i}`), [region], name));
    assert.equal(found.has("no-coordinates"), false);
    await fresh.close();
  });

  it("draws the Africa and Middle East map", async () => {
    const mk = (slug: string, latitude: number, longitude: number) => ({ kind: "discover" as const, slug, name: slug, type: "festival" as const, city: "", country: "", location: { latitude, longitude }, pass_accepted: false, upcoming: 1, tonight: false, href: `/discover/${slug}` });
    const model = buildMap([mk("cape-town", -33.92, 18.42), mk("marrakech", 31.63, -7.98), mk("dubai", 25.2, 55.27), mk("istanbul", 41.01, 28.98), mk("tbilisi", 41.72, 44.83), mk("bogota", 4.71, -74.07), mk("seoul", 37.57, 126.98)], "africa-middle-east");
    assert.deepEqual(model.markers.map((x) => x.venue.slug).sort(), ["cape-town", "dubai", "istanbul", "marrakech", "tbilisi"]);
    assert.ok(model.viewBox.height > model.viewBox.width, "taller than wide");
  });
});
