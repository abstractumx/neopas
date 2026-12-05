// Writes database/SCHEMA.md from the real schema: runs every migration on an empty in-memory
// database and reads the result back from the catalogue. Never edit SCHEMA.md by hand.
//   npm run db:docs      regenerate        (tests fail when the file is out of date)
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createMemoryDb, type Db } from "../backend/db";

export const SCHEMA_FILE = path.join(process.cwd(), "database", "SCHEMA.md");

/** What each table is for. A table missing here fails the tests: document it when adding one. */
export const TABLES: Record<string, { group: string; purpose: string }> = {
  users: { group: "People", purpose: "Everyone registered on the site: e-mail, name, password hash (empty for Google/Apple-only accounts), legal-age confirmation and marketing consent with timestamps. Also the optional taste profile (`genres`, `age_group`, `night_types`, `cities`; `profile_completed_at` is set the first time it is saved or skipped), used for suggestions and for aggregated crowd information only." },
  identities: { group: "People", purpose: "Google and Apple sign-ins linked to a user." },
  sessions: { group: "People", purpose: "Who is signed in. Only the hash of the session token is stored." },
  auth_tokens: { group: "People", purpose: "Single-use e-mail confirmation codes and links and password reset links, hashed. `attempts` counts wrong guesses of a code." },
  clubs: { group: "Catalogue", purpose: "Every venue we sell for (clubs and festivals), its commission, Stripe payout account, map position and pass terms. Written only by the admin sync." },
  early_bird_signups: { group: "People", purpose: "The early-bird list of an event: accounts that may buy its early-bird ticket types between `events.early_opens_at` and `events.public_sale_at`. Removed with the account or the event." },
  events: { group: "Catalogue", purpose: "Events on sale, with dates, minimum age and the seats set aside for pass holders. `early_opens_at` and `public_sale_at` (both set or both empty) are the early-birds window; `audience_age` and `audience_style` are what the organiser says about the crowd." },
  ticket_types: { group: "Catalogue", purpose: "The tickets of an event: price, capacity and how many are sold. `early_bird` marks the types sold during early access; `commission_percent`, when set, replaces the venue's commission for this type." },
  discover_listings: { group: "Catalogue", purpose: "Events we do not sell, shown for information with a link to the official site. No relation to anything that sells." },
  media: { group: "Catalogue", purpose: "Pictures for the mini posters: venue photos (`clubs.image`) and event pictures (`events.image`), uploaded by the agency tools and served by the site at /media/<id>. The id is the SHA-256 of the bytes, so each picture is stored once. `events.soundcloud_url` is the headliner's track." },
  orders: { group: "Purchases", purpose: "One row per purchase: who bought, which event and ticket type, quantity, amount paid, Stripe session, campaign. A pass reservation is an order of kind 'pass' with amount 0." },
  tickets: { group: "Purchases", purpose: "One row per ticket issued (the QR code). `used_at` is set when it is scanned at the door." },
  checkout_holds: { group: "Purchases", purpose: "Seats held while a payment is in progress; released when it completes or expires." },
  pass_config: { group: "Passes", purpose: "One row: whether passes are on sale and in which currency." },
  pass_plans: { group: "Passes", purpose: "The passes that can be bought (3, 6, 12 months): price and events per month." },
  passes: { group: "Passes", purpose: "Every pass bought: owner, the plan terms as sold, amount paid, validity dates." },
  pass_reservations: { group: "Passes", purpose: "An entry reserved with a pass for one event; counts toward the holder's monthly cap." },
  pass_entries: { group: "Passes", purpose: "A pass ticket scanned at the door: the fee owed to the venue and whether it has been paid out." },
  rate_limits: { group: "Technical", purpose: "Counters that slow down repeated attempts (logins, checkouts)." },
  schema_migrations: { group: "Technical", purpose: "Which migration files have been applied." },
  dev_board: { group: "Technical", purpose: "One row: the latest development snapshot published by the agency tools (`POST /api/admin/devboard`), replaced whole on every publish. Shown only on the owner's `/development` page, behind `OWNER_PASSPHRASE`; nothing public and nothing under `/api/v1` reads it. No customer data." },
};
const GROUPS = ["People", "Catalogue", "Purchases", "Passes", "Technical"];

interface Column { table: string; name: string; type: string; nullable: boolean; fallback: string | null }
interface Constraint { table: string; name: string; kind: string; definition: string }
interface Fk { table: string; columns: string[]; target: string; name: string }

async function read(db: Db) {
  // An array column reports data_type 'ARRAY' and its element type as udt_name '_text': shown as text[].
  const columns = (await db.query<{ table_name: string; column_name: string; data_type: string; udt_name: string; is_nullable: string; column_default: string | null }>(
    "SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position",
  )).map((r): Column => ({
    table: r.table_name, name: r.column_name, nullable: r.is_nullable === "YES", fallback: r.column_default,
    type: r.data_type === "ARRAY" ? `${r.udt_name.replace(/^_/, "")}[]` : r.data_type,
  }));
  const constraints = (await db.query<{ tbl: string; name: string; kind: string; definition: string }>(
    `SELECT c.conrelid::regclass::text AS tbl, c.conname AS name, c.contype::text AS kind, pg_get_constraintdef(c.oid) AS definition
       FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = 'public' AND c.contype IN ('p', 'f', 'u', 'c') ORDER BY 1, 3, 2`,
  )).map((r): Constraint => ({ table: r.tbl, name: r.name, kind: r.kind, definition: r.definition }));
  const indexes = await db.query<{ tablename: string; indexname: string; indexdef: string }>(
    "SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname",
  );
  return { columns, constraints, indexes };
}

const TYPE: Record<string, string> = { "timestamp with time zone": "timestamptz", "double precision": "double", "character varying": "text" };
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n\s*/g, " ");
const cleanDefault = (d: string | null) => (d === null ? "" : d.replace(/::[a-z ]+(\[\])?/g, ""));

export function foreignKeys(constraints: Constraint[]): Fk[] {
  return constraints.filter((c) => c.kind === "f").map((c) => {
    const m = /FOREIGN KEY \(([^)]+)\) REFERENCES (\w+)/.exec(c.definition)!;
    return { table: c.table, columns: m[1].split(",").map((s) => s.trim()), target: m[2], name: c.name };
  });
}

export async function describeSchema(): Promise<string> {
  const db = await createMemoryDb();
  const { columns, constraints, indexes } = await read(db);
  const tables = [...new Set(columns.map((c) => c.table))];
  const fks = foreignKeys(constraints);
  const out: string[] = [
    "# Database schema",
    "",
    "Generated by `npm run db:docs` from `database/migrations/`. Do not edit by hand.",
    "",
    "PostgreSQL. Money is stored as integers in minor units (cents). Event days are text `YYYY-MM-DD` in the venue's own timezone; instants are `timestamptz`.",
    "",
    "## How the tables relate",
    "",
    "```mermaid",
    "erDiagram",
  ];
  const seen = new Set<string>();
  for (const fk of fks) {
    const key = `${fk.target}>${fk.table}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`  ${fk.target} ||--o{ ${fk.table} : "${fk.columns.join(", ")}"`);
  }
  out.push("```", "");
  for (const group of GROUPS) {
    const names = tables.filter((t) => TABLES[t]?.group === group);
    if (!names.length) continue;
    out.push(`## ${group}`, "");
    for (const t of names) {
      const own = constraints.filter((c) => c.table === t);
      const pk = /\(([^)]+)\)/.exec(own.find((c) => c.kind === "p")?.definition ?? "")?.[1].split(",").map((s) => s.trim()) ?? [];
      out.push(`### ${t}`, "", TABLES[t].purpose, "", "| Column | Type | Required | Default | Key |", "|---|---|---|---|---|");
      for (const c of columns.filter((c) => c.table === t)) {
        const keys = [pk.includes(c.name) ? "primary key" : "", ...fks.filter((f) => f.table === t && f.columns.includes(c.name)).map((f) => `→ ${f.target}`)].filter(Boolean);
        out.push(`| \`${c.name}\` | ${TYPE[c.type] ?? c.type} | ${c.nullable ? "" : "yes"} | ${cell(cleanDefault(c.fallback))} | ${[...new Set(keys)].join(", ")} |`);
      }
      out.push("");
      const rules = own.filter((c) => c.kind === "u" || c.kind === "c");
      if (rules.length) out.push("Rules:", "", ...rules.map((c) => `- ${c.kind === "u" ? "unique" : "check"}: \`${cell(c.definition)}\``), "");
      const extra = indexes.filter((i) => i.tablename === t && !own.some((c) => c.name === i.indexname));
      if (extra.length) out.push("Indexes:", "", ...extra.map((i) => `- \`${i.indexname}\`${/CREATE UNIQUE/.test(i.indexdef) ? " (unique)" : ""}: \`${cell(i.indexdef.replace(/^.* USING btree /, ""))}\``), "");
    }
  }
  const undocumented = tables.filter((t) => !TABLES[t]);
  if (undocumented.length) throw new Error(`Tables without a description in database/describe.ts: ${undocumented.join(", ")}`);
  return out.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(process.cwd(), "database", "describe.ts")) {
  describeSchema().then((text) => {
    writeFileSync(SCHEMA_FILE, text);
    console.log(`wrote ${path.relative(process.cwd(), SCHEMA_FILE)}`);
    process.exit(0);
  });
}
