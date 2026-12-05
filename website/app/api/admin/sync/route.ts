import { revalidatePath } from "next/cache";
import { getDb } from "@backend/db";
import { defaultCurrency, defaultTimezone, env } from "@backend/env";
import { json, readJson, route } from "@backend/http";
import { requireAdmin } from "@backend/services/admin";
import { applySync } from "@backend/services/sync";

export const POST = route(async (req) => {
  requireAdmin(req.headers.get("authorization"), env("ADMIN_TOKEN"));
  const body = await readJson(req, 5 * 1024 * 1024);
  const result = await applySync(await getDb(), body, { currency: defaultCurrency(), timezone: defaultTimezone() });
  revalidatePath("/", "layout"); // listing and every event page pick up the new data now
  return json(result);
});
