import { cookies } from "next/headers";
import { getDb } from "@backend/db";
import { env } from "@backend/env";
import { clientIp, readJson, reply, route } from "@backend/http";
import { rateLimit } from "@backend/services/ratelimit";
import { checkPin, makeStaffToken, STAFF_COOKIE, STAFF_SESSION_SECONDS } from "@backend/services/scan";
import { isPlainObject } from "@shared/validation";

export const POST = route(async (req) => {
  const body = await readJson(req, 1024);
  const pin = env("STAFF_PIN");
  await rateLimit(await getDb(), `pin:${clientIp(req)}`, 10, 900); // slows PIN guessing
  checkPin(isPlainObject(body) ? body.pin : undefined, pin);
  (await cookies()).set(STAFF_COOKIE, makeStaffToken(pin!), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: STAFF_SESSION_SECONDS,
  });
  return reply("POST /api/scan/login", { ok: true });
});
