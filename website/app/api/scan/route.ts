import { cookies } from "next/headers";
import { authSecret } from "@backend/access";
import { getDb } from "@backend/db";
import { env } from "@backend/env";
import { AppError, badRequest } from "@backend/errors";
import { readJson, reply, route } from "@backend/http";
import { isStaffToken, scanTicket, STAFF_COOKIE } from "@backend/services/scan";
import { isPlainObject } from "@shared/validation";

export const POST = route(async (req) => {
  const token = (await cookies()).get(STAFF_COOKIE)?.value;
  if (!isStaffToken(token, env("STAFF_PIN"), authSecret())) throw new AppError(401, "staff_login_required", "Enter the staff PIN first.");
  const body = await readJson(req, 2048);
  if (!isPlainObject(body)) throw badRequest("Body must be a JSON object with 'code' and 'event'.");
  return reply("POST /api/scan", await scanTicket(await getDb(), body.code, body.event));
});
