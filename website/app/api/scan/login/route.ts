import { cookies } from "next/headers";
import { authSecret } from "@backend/access";
import { getDb } from "@backend/db";
import { env } from "@backend/env";
import { clientIp, readJson, reply, route } from "@backend/http";
import { rateLimit } from "@backend/services/ratelimit";
import { STAFF_COOKIE, STAFF_SESSION_SECONDS, staffSignIn } from "@backend/services/scan";
import { isPlainObject } from "@shared/validation";

export const POST = route(async (req) => {
  const body = await readJson(req, 1024);
  await rateLimit(await getDb(), `pin:${clientIp(req)}`, 10, 900); // slows PIN guessing
  // The PIN is what is checked; the site's server key signs the cookie. Either one missing and
  // this throws 503 not_configured before any cookie is set.
  const token = staffSignIn(isPlainObject(body) ? body.pin : undefined, env("STAFF_PIN"), authSecret());
  (await cookies()).set(STAFF_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: STAFF_SESSION_SECONDS,
  });
  return reply("POST /api/scan/login", { ok: true });
});
