import { getDb } from "@backend/db";
import { badRequest } from "@backend/errors";
import { readJson, reply, route } from "@backend/http";
import { revokeSession, toSessionDTO, verifyEmailCode } from "@backend/services/auth";
import { requireUser } from "@backend/session-http";
import { isPlainObject } from "@shared/validation";
import { authDeps, requestContext } from "../../../_auth";

// For API clients: the signed-in (not yet confirmed) caller types the code from the e-mail.
// Answers with a new session for the confirmed account; the one used for the call is revoked.
export const POST = route(async (req) => {
  const body = await readJson(req, 1024);
  if (!isPlainObject(body)) throw badRequest("Body must be a JSON object with 'code'.");
  const db = await getDb();
  const who = await requireUser(req, db, { write: true });
  const session = await verifyEmailCode(db, { userId: who.user.id, code: body.code }, requestContext(req), authDeps(req), "bearer");
  await revokeSession(db, who.token);
  return reply("POST /api/v1/auth/verify-code", toSessionDTO(session));
});
