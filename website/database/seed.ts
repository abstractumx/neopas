// Loads FICTIONAL sample venues and events into the local PGlite database (./.pglite), so
// `npm run dev` has something to show. Every name here is invented; do not replace them with
// real clubs, festivals or artists unless a reseller agreement exists.
//
//   npm run seed          (stop `npm run dev` first: PGlite allows one process at a time)
//
// Dates are relative to today, so re-run it whenever the sample data has gone stale.
import { getDb } from "../backend/db";
import { applySync } from "../backend/services/sync";
import { nightDay } from "../shared/time";

if (process.env.DATABASE_URL && process.env.SEED_ALLOW_REMOTE !== "1") {
  console.error("DATABASE_URL is set. Refusing to write sample data into a real database (set SEED_ALLOW_REMOTE=1 to override).");
  process.exit(1);
}

const now = new Date();
/** Venue-local day, `offset` days from today. */
function day(tz: string, offset: number): string {
  const d = new Date(`${nightDay(now, tz)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}
/** The instant `offset` days from now, as the sync takes it (ISO-8601, UTC). */
function instant(offset: number): string {
  return new Date(now.getTime() + offset * 86_400_000).toISOString();
}
/** Days until the next given weekday (0 = Sunday), never today. */
function next(tz: string, weekday: number): number {
  const today = new Date(`${nightDay(now, tz)}T12:00:00Z`).getUTCDay();
  return ((weekday - today + 7) % 7) || 7;
}

// Placeholder, not a real Stripe account: payments to it fail. To try payments in Stripe's test
// mode, create a test payout account (`python3 tools/pay.py demo-venue`) and seed with it:
//   SEED_STRIPE_ACCOUNT=acct_... npm run seed
const DEMO_ACCOUNT = process.env.SEED_STRIPE_ACCOUNT?.trim() || "acct_SEEDDEMO000001";

const clubs = [
  { slug: "club-meridian", latitude: 45.4642, longitude: 9.19, name: "Club Meridian", type: "club", city: "Milano", country: "IT", timezone: "Europe/Rome", currency: "eur",
    address: "Via dei Fonditori 12", genres: "techno, house", commission_percent: 10, stripe_account: DEMO_ACCOUNT },
  { slug: "velvet-static", latitude: 52.52, longitude: 13.405, name: "Velvet Static", type: "club", city: "Berlin", country: "DE", timezone: "Europe/Berlin", currency: "eur",
    address: "Kesselhof 4", genres: "hard techno, industrial", commission_percent: 12, stripe_account: DEMO_ACCOUNT },
  { slug: "the-undertow", latitude: 51.5072, longitude: -0.1276, name: "The Undertow", type: "club", city: "London", country: "GB", timezone: "Europe/London", currency: "gbp",
    address: "Arch 77, Tidewell Lane", genres: "drum & bass, garage", commission_percent: 10, stripe_account: DEMO_ACCOUNT },
  { slug: "kiln-room", latitude: 40.6782, longitude: -73.9442, name: "Kiln Room", type: "club", city: "New York", country: "US", timezone: "America/New_York", currency: "usd",
    address: "218 Brickmaker St, Brooklyn", genres: "house, disco", commission_percent: 10, stripe_account: DEMO_ACCOUNT },
  { slug: "hachi-loop", latitude: 35.6595, longitude: 139.7005, name: "Hachi Loop", type: "club", city: "Tokyo", country: "JP", timezone: "Asia/Tokyo", currency: "jpy",
    address: "B2, 3-9 Kagerou-dori, Shibuya", genres: "minimal, electro", commission_percent: 10, stripe_account: DEMO_ACCOUNT },
  { slug: "sala-aurora", latitude: 41.9028, longitude: 12.4964, name: "Sala Aurora", type: "club", city: "Roma", country: "IT", timezone: "Europe/Rome", currency: "eur",
    address: "Lungotevere dei Vetrai 8", genres: "italo disco, house", commission_percent: 10, stripe_account: null }, // not onboarded yet
  { slug: "solstice-grid", latitude: 43.5081, longitude: 16.4402, name: "Solstice Grid Festival", type: "festival", city: "Split", country: "HR", timezone: "Europe/Zagreb", currency: "eur",
    address: "Old Shipyard Peninsula", genres: "techno, trance, ambient", commission_percent: 8, stripe_account: DEMO_ACCOUNT },
  { slug: "dune-signal", latitude: 38.7223, longitude: -9.1393, name: "Dune Signal", type: "festival", city: "Lisboa", country: "PT", timezone: "Europe/Lisbon", currency: "eur",
    address: "Praia da Antena, Costa Norte", genres: "house, afro, downtempo", commission_percent: 8, stripe_account: DEMO_ACCOUNT },
  { slug: "glasshouse-weekender", latitude: -37.8136, longitude: 144.9631, name: "Glasshouse Weekender", type: "festival", city: "Melbourne", country: "AU", timezone: "Australia/Melbourne", currency: "aud",
    address: "Royal Fernery Grounds", genres: "disco, house, live electronics", commission_percent: 9, stripe_account: DEMO_ACCOUNT },
];

// Venues that accept the pass (all sell in EUR, the pass currency) and what they are paid per entry.
const PASS_VENUES: Record<string, number> = { "club-meridian": 55, "velvet-static": 50, "dune-signal": 40, "solstice-grid": 35 };
for (const c of clubs) Object.assign(c, { pass_accepted: c.slug in PASS_VENUES, pass_fee_percent: PASS_VENUES[c.slug] ?? 0 });
// Pass places per event: [event, ticket type the holder takes a seat of, places].
const PASS_EVENTS: [string, string, number][] = [
  ["meridian-voltage-tonight", "standard", 20],
  ["meridian-mirrorball-saturday", "standard", 25],
  ["static-concrete-tonight", "standard", 30],
  ["static-machine-friday", "standard", 30],
  ["dune-signal-winter-edition", "weekend", 100],
  ["solstice-grid-2027", "ga-4day", 150],
];
// EXAMPLE plans and prices, for the local demo only. Real plans come from the agency tools.
const passes = {
  enabled: true,
  currency: "eur",
  plans: [
    { id: "pass-3", name: "3-month pass", months: 3, price: 149, events_per_month: 4 },
    { id: "pass-6", name: "6-month pass", months: 6, price: 269, events_per_month: 4 },
    { id: "pass-12", name: "12-month pass", months: 12, price: 479, events_per_month: 5 },
  ],
};

// "Discover" listings: events we do not sell, shown for information. INVENTED for the demo
// (names and example.com links); real ones arrive through admin sync.
const disc = (slug: string, name: string, type: string, city: string, country: string, latitude: number, longitude: number, genres: string, offset: number, days = 0) => ({
  slug, name, type, city, country, latitude, longitude, genres,
  date: day("UTC", offset), end_date: days ? day("UTC", offset + days) : null,
  official_url: `https://example.com/${slug}`, verified_on: day("UTC", -3),
});
const discover = [
  disc("disc-ceiba-nights", "Ceiba Nights", "festival", "Tulum", "MX", 20.2114, -87.4654, "house, organic", 12, 2),
  disc("disc-altiplano-pulse", "Altiplano Pulse", "festival", "Bogotá", "CO", 4.711, -74.0721, "techno", 30, 1),
  disc("disc-marea-baja", "Marea Baja Club Week", "club", "Buenos Aires", "AR", -34.6037, -58.3816, "minimal, house", 18),
  disc("disc-serra-sonora", "Serra Sonora", "festival", "São Paulo", "BR", -23.5505, -46.6333, "techno, bass", 40, 2),
  disc("disc-lakefront-frequencies", "Lakefront Frequencies", "festival", "Chicago", "US", 41.8781, -87.6298, "house", 55, 1),
  disc("disc-cascadia-low", "Cascadia Low", "club", "Vancouver", "CA", 49.2827, -123.1207, "drum & bass", 9),
  disc("disc-harmattan-sessions", "Harmattan Sessions", "festival", "Accra", "GH", 5.6037, -0.187, "afro house, amapiano", 25, 1),
  disc("disc-table-bay-sunrise", "Table Bay Sunrise", "festival", "Cape Town", "ZA", -33.9249, 18.4241, "house, downtempo", 33, 1),
  disc("disc-medina-after-dark", "Medina After Dark", "club", "Marrakech", "MA", 31.6295, -7.9811, "deep house", 14),
  disc("disc-monsoon-circuit", "Monsoon Circuit", "festival", "Bengaluru", "IN", 12.9716, 77.5946, "techno, trance", 21, 1),
  disc("disc-han-river-modular", "Han River Modular", "club", "Seoul", "KR", 37.5665, 126.978, "electro, ambient", 7),
  disc("disc-island-static", "Island Static", "festival", "Bali", "ID", -8.4095, 115.1889, "house, breaks", 48, 2),
];

const tz = Object.fromEntries(clubs.map((c) => [c.slug, c.timezone]));
const ev = (club: string, slug: string, title: string, offset: number, extra: Record<string, unknown>) => ({
  slug, club, title, date: day(tz[club], offset), doors: "23:00", min_age: 18, lineup: "", description: "", ...extra,
});

const events = [
  ev("club-meridian", "meridian-voltage-tonight", "Voltage", 0, {
    lineup: "Mara Volt, DJ Okapi, Sable Kern",
    description: "Three rooms, one long night. Peak-time techno in the main hall, slow-burn house upstairs.",
    // "Crowd" as the (invented) organiser describes it: shown on the event page for information.
    audience_age: "23-35", audience_style: "mostly in black, here for the music",
    ticket_types: [
      { id: "early", name: "Early entry (before 00:30)", price: 12, capacity: 150 },
      { id: "standard", name: "Standard", price: 18, capacity: 400 },
      { id: "table", name: "Table for 4", price: 160, capacity: 12 },
    ],
  }),
  ev("club-meridian", "meridian-mirrorball-saturday", "Mirrorball Saturday", next("Europe/Rome", 6), {
    lineup: "Lumen & Ash, Nico Paradiso",
    description: "The weekly disco and house session. Dress to move.",
    audience_age: "25-40", audience_style: "dressed up, on the dance floor early",
    ticket_types: [
      { id: "standard", name: "Standard", price: 15, capacity: 500 },
      { id: "vip", name: "VIP balcony", price: 35, capacity: 60 },
    ],
  }),
  ev("velvet-static", "static-concrete-tonight", "Concrete Hours", 0, {
    doors: "23:59", lineup: "Ferro Nacht, KLYNE, Ada Brandt b2b Mirko Sturm",
    description: "Twelve hours of hard, fast, loud. No photos on the dance floor.",
    ticket_types: [
      { id: "standard", name: "Standard", price: 22, capacity: 600 },
      { id: "late", name: "After 06:00", price: 14.5, capacity: 200 },
    ],
  }),
  ev("velvet-static", "static-machine-friday", "Machine Friday", next("Europe/Berlin", 5), {
    lineup: "Ossian Null, Petra Halde", description: "Industrial edges, warehouse sound system.",
    ticket_types: [{ id: "standard", name: "Standard", price: 20, capacity: 600 }],
  }),
  ev("the-undertow", "undertow-low-end-tonight", "Low End Theory Night", 0, {
    doors: "22:00", lineup: "Kessa, Rudeboy Atlas, MC Fen",
    description: "Jungle, drum & bass and garage under the railway arches.",
    ticket_types: [
      { id: "standard", name: "Standard", price: 14, capacity: 300 },
      { id: "student", name: "Student (ID required)", price: 9.5, capacity: 80 },
    ],
  }),
  ev("kiln-room", "kiln-heatwave", "Heatwave", next("America/New_York", 5), {
    doors: "22:00", min_age: 21, lineup: "Tasha Meridian, Brother Quartz",
    description: "House and disco on a hand-built sound system. 21+ with ID.",
    audience_age: "25-40", audience_style: "relaxed, sneakers welcome",
    ticket_types: [
      { id: "ga", name: "General admission", price: 30, capacity: 350 },
      { id: "ga-plus", name: "GA + coat check + drink", price: 45, capacity: 100 },
    ],
  }),
  ev("hachi-loop", "hachi-loop-eight", "EIGHT", next("Asia/Tokyo", 6), {
    doors: "23:30", min_age: 20, lineup: "Sora Minase, Kaito Ren, Yuzu Tape",
    description: "Minimal and electro until the first train.",
    ticket_types: [
      { id: "advance", name: "Advance", price: 3500, capacity: 250 },
      { id: "door", name: "Door price", price: 4500, capacity: 100 },
    ],
  }),
  ev("sala-aurora", "aurora-opening-night", "Opening Night", 9, {
    lineup: "Donna Fulgida, I Satelliti", description: "A new room for italo disco opens its doors.",
    ticket_types: [{ id: "standard", name: "Standard", price: 15, capacity: 300 }],
  }),
  // Multi-day festival that is running right now: started yesterday, ends tomorrow.
  ev("dune-signal", "dune-signal-winter-edition", "Dune Signal: Winter Edition", -1, {
    end_date: day("Europe/Lisbon", 1), doors: "16:00",
    lineup: "Amaru Sol, The Night Cartographers, Oyelaran, Vela Sur",
    description: "Three days of house, afro and downtempo between the dunes and the ocean.",
    ticket_types: [
      { id: "weekend", name: "Full weekend pass", price: 149, capacity: 20000 },
      { id: "day", name: "Single day", price: 65, capacity: 8000 },
    ],
  }),
  ev("solstice-grid", "solstice-grid-2027", "Solstice Grid", 45, {
    end_date: day("Europe/Zagreb", 48), doors: "14:00",
    lineup: "Mara Volt, Ferro Nacht, Helio Trace, Ninth Harbor, Sable Kern, and 60 more",
    description: "Four days, five stages on an old shipyard peninsula. Camping and boat parties sold separately.",
    audience_age: "21-35", audience_style: "international, most people camp",
    ticket_types: [
      { id: "ga-4day", name: "4-day general admission", price: 219, capacity: 45000 },
      { id: "vip-4day", name: "4-day VIP", price: 420, capacity: 3000 },
      { id: "camping", name: "Camping add-on", price: 60, capacity: 12000 },
    ],
  }),
  ev("glasshouse-weekender", "glasshouse-weekender-autumn", "Glasshouse Weekender", 20, {
    end_date: day("Australia/Melbourne", 21), doors: "13:00", min_age: 18,
    lineup: "Juniper Static, Ornella Vane, The Parquet Set",
    description: "Two afternoons of disco, house and live electronics among the palms.",
    audience_age: "25-45", audience_style: "daytime, colourful, easy-going",
    // Early birds, open right now: since three days ago only the early-bird ticket type is on
    // sale, to accounts on this event's early-bird list (or with a pass); everything goes on
    // public sale in a week. The early-bird type carries its own, higher commission (venue: 9%).
    early_opens_at: instant(-3), public_sale_at: instant(7),
    ticket_types: [
      { id: "early-weekend", name: "Early-bird weekend pass", price: 150, capacity: 2000, early_bird: true, commission_percent: 12 },
      { id: "weekend", name: "Weekend pass", price: 185, capacity: 15000 },
      { id: "saturday", name: "Saturday only", price: 110, capacity: 5000 },
    ],
  }),
];

for (const [slug, type, seats] of PASS_EVENTS) Object.assign(events.find((e) => e.slug === slug)!, { pass_seats: seats, pass_ticket_type: type });

async function main() {
  const db = await getDb();
  const result = await applySync(db, { clubs, events, passes, discover }, { currency: "eur", timezone: "Europe/Rome" });
  // Availability states for the demo: one sold-out type, one nearly gone, one festival well under way.
  await db.query("UPDATE ticket_types SET sold = capacity WHERE event_slug = 'meridian-voltage-tonight' AND id = 'early'");
  await db.query("UPDATE ticket_types SET sold = capacity - 4 WHERE event_slug = 'meridian-voltage-tonight' AND id = 'table'");
  await db.query("UPDATE ticket_types SET sold = GREATEST(sold, 31250) WHERE event_slug = 'solstice-grid-2027' AND id = 'ga-4day'");
  await db.query("UPDATE ticket_types SET sold = capacity WHERE event_slug = 'dune-signal-winter-edition' AND id = 'day'");
  await db.close();
  console.log(`Seeded fictional sample data into ./.pglite: ${result.clubs} venues, ${result.events} events, ${result.ticket_types} ticket types.`);
  console.log(`Passes: ${passes.plans.length} example plans, ${Object.keys(PASS_VENUES).length} venues accept the pass.`);
  console.log(`Discover: ${discover.length} invented information-only listings.`);
  console.log("Early birds: 'glasshouse-weekender-autumn' is in early access (public sale in 7 days).");
  console.log("Start the site with: npm run dev   (http://localhost:3000)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
