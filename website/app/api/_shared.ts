// Glue shared by the legacy (/api/*) and versioned (/api/v1/*) routes: both call the same
// backend services; only the response envelope differs.
import { getDb } from "@backend/db";
import { defaultTimezone, siteUrl } from "@backend/env";
import { clientIp, origin, readJson } from "@backend/http";
import { askVoiceModel } from "@backend/integrations/anthropic";
import { createCheckoutSession } from "@backend/integrations/stripe";
import { createCheckout } from "@backend/services/checkout";
import { rateLimit } from "@backend/services/ratelimit";
import { callerForWrite } from "@backend/session-http";
import { voiceOrder } from "@backend/services/voice";
import type { CheckoutDTO, VoiceOrderDTO } from "@shared/types";

export async function runCheckout(req: Request): Promise<CheckoutDTO> {
  const body = await readJson(req);
  const db = await getDb();
  await rateLimit(db, `checkout:${clientIp(req)}`, 30, 600);
  // Buying needs an account (see backend/access.ts); no session means 401 auth_required.
  const { user } = await callerForWrite(req, db);
  return createCheckout(db, body, user, { createSession: createCheckoutSession, siteUrl: siteUrl(origin(req)) });
}

export async function runVoiceOrder(req: Request): Promise<VoiceOrderDTO> {
  const body = await readJson(req);
  const db = await getDb();
  await rateLimit(db, `voice:${clientIp(req)}`, 20, 600);
  return voiceOrder(db, body, { askModel: askVoiceModel, defaultTimezone: defaultTimezone() });
}
