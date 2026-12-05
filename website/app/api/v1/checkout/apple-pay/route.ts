import { getDb } from "@backend/db";
import { clientIp, readJson, reply, route } from "@backend/http";
import { applePayConfig, createPaymentIntent } from "@backend/integrations/stripe";
import { createApplePayOrder } from "@backend/services/checkout";
import { rateLimit } from "@backend/services/ratelimit";
import { callerForWrite } from "@backend/session-http";

// Apple Pay from the iPhone app. Same account rule as every purchase (backend/access.ts).
export const POST = route(async (req) => {
  const body = await readJson(req);
  const db = await getDb();
  await rateLimit(db, `checkout:${clientIp(req)}`, 30, 600);
  const { user } = await callerForWrite(req, db);
  return reply("POST /api/v1/checkout/apple-pay", await createApplePayOrder(db, body, user, { createIntent: createPaymentIntent, config: applePayConfig() }));
});
