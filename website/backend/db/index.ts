// The one database module. Postgres (node-postgres) when DATABASE_URL is set, otherwise an
// embedded PGlite: persisted in ./.pglite for `next dev`, in memory for tests and builds.
// Both speak the same SQL, so services never know which one they got.
import { migrate, migrationFiles } from "./migrate";

export type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Queryable {
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  /** Runs `fn` in one transaction; rolls back if it throws. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Runs a multi-statement SQL script (migrations). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

async function openPostgres(url: string): Promise<Db> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 5 });
  pool.on("error", (err) => console.error("[db] idle client error:", err));
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return (await pool.query(sql, params)).rows as T[];
    },
    async exec(sql) {
      await pool.query(sql);
    },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({
          async query<T>(sql: string, params: unknown[] = []) {
            return (await client.query(sql, params)).rows as T[];
          },
        });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function openPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const lite = dataDir ? new PGlite(dataDir) : new PGlite();
  await lite.waitReady;
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return (await lite.query(sql, params)).rows as T[];
    },
    async exec(sql) {
      await lite.exec(sql);
    },
    tx(fn) {
      return lite.transaction((t) =>
        fn({
          async query<T>(sql: string, params: unknown[] = []) {
            return (await t.query(sql, params)).rows as T[];
          },
        }),
      ) as Promise<ReturnType<typeof fn> extends Promise<infer R> ? R : never>;
    },
    close: () => lite.close(),
  };
}

/** A fresh, migrated, in-memory database (tests). */
export async function createMemoryDb(): Promise<Db> {
  const db = await openPglite();
  await migrate(db);
  return db;
}

async function open(): Promise<Db> {
  const url = process.env.DATABASE_URL?.trim();
  let db: Db;
  if (url) {
    db = await openPostgres(url);
  } else if (process.env.VERCEL) {
    throw new Error("DATABASE_URL is not set. Add a Postgres (Neon) connection string to the Vercel project.");
  } else {
    // `next build` prerenders with several workers: never let them share a data directory.
    const building = process.env.NEXT_PHASE === "phase-production-build";
    const dir = building ? undefined : (process.env.PGLITE_DATA_DIR?.trim() || ".pglite");
    if (!building) console.warn(`[db] DATABASE_URL is not set: using embedded PGlite at ./${dir} (local development only).`);
    db = await openPglite(dir);
  }
  await migrate(db);
  return db;
}

const globalStore = globalThis as unknown as { __siteDb?: Promise<Db>; __siteDbMigrations?: number };

/** Process-wide database handle; migrations run before the first query. */
export function getDb(): Promise<Db> {
  if (globalStore.__siteDb && process.env.NODE_ENV !== "production") {
    // A migration file added while `next dev` is running is applied on the next request.
    const count = migrationFiles().length;
    if (globalStore.__siteDbMigrations !== count) {
      globalStore.__siteDbMigrations = count;
      globalStore.__siteDb = globalStore.__siteDb.then(async (db) => (await migrate(db), db));
    }
  }
  if (!globalStore.__siteDb) {
    globalStore.__siteDbMigrations = migrationFiles().length;
    globalStore.__siteDb = open().catch((err) => {
      globalStore.__siteDb = undefined; // let the next request retry
      throw err;
    });
  }
  return globalStore.__siteDb;
}
