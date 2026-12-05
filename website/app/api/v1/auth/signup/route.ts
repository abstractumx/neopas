import { getDb } from "@backend/db";
import { readJson, reply, route } from "@backend/http";
import { devEmailCode } from "@backend/integrations/resend";
import { signup } from "@backend/services/auth";
import { authDeps, requestContext } from "../../../_auth";

// Same answer whether or not the address already has an account.
export const POST = route(async (req) => {
  const pending = await signup(await getDb(), await readJson(req), requestContext(req), authDeps(req));
  return reply("POST /api/v1/auth/signup", { status: "verification_sent", preview_code: devEmailCode(pending.email) ?? undefined });
});
