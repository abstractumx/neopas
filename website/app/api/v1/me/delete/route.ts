import { getDb } from "@backend/db";
import { readJson, reply, route } from "@backend/http";
import { revokeAppleAuthorization } from "@backend/integrations/apple-revoke";
import { optOutIfConfigured } from "@backend/integrations/hubspot";
import { deleteFromApp } from "@backend/services/account";
import { requireUser } from "@backend/session-http";

/**
 * The app's "Delete my account". With Sign in with Apple, the app first asks Apple for a fresh
 * authorization code, so Apple's tokens are revoked as well. Orders stay for the venues' records,
 * without name or e-mail.
 */
export const POST = route(async (req) => {
  const body = await readJson(req, 4096);
  const db = await getDb();
  const { user } = await requireUser(req, db, { write: true });
  return reply("POST /api/v1/me/delete", await deleteFromApp(db, user, body, { crm: { setOptOut: optOutIfConfigured }, revokeApple: revokeAppleAuthorization }));
});
