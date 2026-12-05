import { getDb } from "@backend/db";
import { badRequest } from "@backend/errors";
import { readJson, reply, route } from "@backend/http";
import { updateProfile } from "@backend/services/account";
import { requireUser } from "@backend/session-http";
import { isPlainObject } from "@shared/validation";
import { authDeps } from "../../_auth";

export const GET = route(async (req) => reply("GET /api/v1/me", (await requireUser(req, await getDb())).user));

/** Change the account's name (the app's way to add one when Sign in with Apple did not share it). */
export const PATCH = route(async (req) => {
  const body = await readJson(req, 1024);
  if (!isPlainObject(body) || typeof body.name !== "string") throw badRequest("Body must be a JSON object with 'name'.");
  const db = await getDb();
  const { user } = await requireUser(req, db, { write: true });
  return reply("PATCH /api/v1/me", await updateProfile(db, user, { name: body.name }, authDeps(req)));
});
