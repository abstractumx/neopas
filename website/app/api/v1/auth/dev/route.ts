import { getDb } from "@backend/db";
import { readJson, reply, route } from "@backend/http";
import { assertDevSignIn, createDevAccount, toSessionDTO } from "@backend/services/auth";

// Development only: a new account that may buy at once, signed in with a bearer token, for the
// iPhone app's automated UI tests. In production it answers 404 not_found before reading the
// request or touching the database, so nothing can be created there.
export const POST = route(async (req) => {
  const production = process.env.NODE_ENV === "production";
  assertDevSignIn(production);
  const body = await readJson(req, 1024, { allowEmpty: true });
  return reply("POST /api/v1/auth/dev", toSessionDTO(await createDevAccount(await getDb(), body, { production })));
});
