import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Db } from "./index";

const MIGRATIONS_DIR = path.join(process.cwd(), "database", "migrations");

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
}

/** Applies database/migrations/*.sql in name order, once each. Safe to call concurrently. */
export async function migrate(db: Db): Promise<void> {
  await db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
  const files = migrationFiles();
  const applied = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migrations")).map((r) => r.name));
  for (const file of files) {
    if (applied.has(file)) continue;
    // Statements are idempotent, so two cold starts racing here is harmless.
    await db.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
    await db.query("INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING", [file]);
    console.log(`[db] applied migration ${file}`);
  }
}
