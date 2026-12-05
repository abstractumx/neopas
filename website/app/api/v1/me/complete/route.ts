import { getDb } from "@backend/db";
import { badRequest } from "@backend/errors";
import { readJson, reply, route } from "@backend/http";
import { completeProfile } from "@backend/services/account";
import { requireUser } from "@backend/session-http";
import { isPlainObject } from "@shared/validation";
import { authDeps } from "../../../_auth";

// The legal-age confirmation (and marketing choice) an account created with Apple or Google
// still owes before it can buy.
export const POST = route(async (req) => {
  const body = await readJson(req, 1024);
  if (!isPlainObject(body)) throw badRequest("Body must be a JSON object.");
  const db = await getDb();
  const { user } = await requireUser(req, db, { write: true });
  return reply("POST /api/v1/me/complete", await completeProfile(db, user, { age_confirmed: body.age_confirmed, marketing_opt_in: body.marketing_opt_in }, authDeps(req)));
});
