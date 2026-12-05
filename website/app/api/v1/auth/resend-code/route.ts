import { getDb } from "@backend/db";
import { reply, route } from "@backend/http";
import { devEmailCode } from "@backend/integrations/resend";
import { resendVerification } from "@backend/services/auth";
import { requireUser } from "@backend/session-http";
import { authDeps } from "../../../_auth";

export const POST = route(async (req) => {
  const db = await getDb();
  const { user } = await requireUser(req, db, { write: true });
  await resendVerification(db, { id: user.id }, authDeps(req));
  return reply("POST /api/v1/auth/resend-code", { status: "verification_sent", preview_code: devEmailCode(user.email) ?? undefined });
});
