import { getDb } from "@backend/db";
import { env } from "@backend/env";
import { json, readJson, route } from "@backend/http";
import { requireAdmin } from "@backend/services/admin";
import { MAX_SNAPSHOT_BYTES, storeSnapshot } from "@backend/services/devboard";

// For the agency tools (python3 tools/devboard.py publish): same bearer token as
// POST /api/admin/sync. The body is the whole development snapshot and replaces the previous
// one. Only the owner's /development page shows it; that page is rendered on every request, so
// there is nothing to revalidate.
export const POST = route(async (req) => {
  requireAdmin(req.headers.get("authorization"), env("ADMIN_TOKEN"));
  const body = await readJson(req, MAX_SNAPSHOT_BYTES);
  return json(await storeSnapshot(await getDb(), body));
});
