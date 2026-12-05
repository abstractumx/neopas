import { getDb } from "@backend/db";
import { badRequest } from "@backend/errors";
import { clientIp, readJson, reply, route } from "@backend/http";
import { verifyAppleIdentityToken } from "@backend/integrations/apple-native";
import { signInWithIdentity, toSessionDTO } from "@backend/services/auth";
import { rateLimit } from "@backend/services/ratelimit";
import { isPlainObject } from "@shared/validation";
import { authDeps } from "../../../_auth";

// Sign in with Apple from the iPhone app: creates the account on first use (already confirmed,
// Apple vouches for the address) or signs in to the existing one. Returns a bearer session.
export const POST = route(async (req) => {
  const body = await readJson(req, 16 * 1024);
  if (!isPlainObject(body)) throw badRequest("Body must be a JSON object.");
  const db = await getDb();
  await rateLimit(db, `apple:${clientIp(req)}`, 20, 900);
  const identity = await verifyAppleIdentityToken({ identityToken: body.identity_token, nonce: body.nonce, name: body.name });
  return reply("POST /api/v1/auth/apple", toSessionDTO(await signInWithIdentity(db, identity, authDeps(req), "bearer")));
});
