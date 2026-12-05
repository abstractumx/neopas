import { getDb } from "@backend/db";
import { env } from "@backend/env";
import { json, route } from "@backend/http";
import { requireAdmin } from "@backend/services/admin";
import { passSummary } from "@backend/services/pass-entries";

// For the agency tools: same bearer token as POST /api/admin/sync. Read-only.
export const GET = route(async (req) => {
  requireAdmin(req.headers.get("authorization"), env("ADMIN_TOKEN"));
  return json(await passSummary(await getDb()));
});
