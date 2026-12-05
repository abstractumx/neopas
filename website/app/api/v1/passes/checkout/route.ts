import { getDb } from "@backend/db";
import { siteUrl } from "@backend/env";
import { clientIp, origin, readJson, reply, route } from "@backend/http";
import { createPassCheckoutSession } from "@backend/integrations/stripe";
import { createPassCheckout } from "@backend/services/passes";
import { rateLimit } from "@backend/services/ratelimit";
import { callerForWrite } from "@backend/session-http";

// Buying a pass needs the same account as buying a ticket (backend/access.ts).
export const POST = route(async (req) => {
  const body = await readJson(req, 2048);
  const db = await getDb();
  await rateLimit(db, `pass-checkout:${clientIp(req)}`, 10, 600);
  const { user } = await callerForWrite(req, db);
  const data = await createPassCheckout(db, body, user, { createSession: createPassCheckoutSession, siteUrl: siteUrl(origin(req)) });
  return reply("POST /api/v1/passes/checkout", data);
});
