import { reply, route } from "@backend/http";
import { applePayConfig, stripeConfigured } from "@backend/integrations/stripe";

// Public: nothing here is secret (a publishable key and a merchant identifier are meant for clients).
export const GET = route(async () => {
  const applePay = applePayConfig();
  return reply("GET /api/v1/payments", {
    checkout_page: stripeConfigured(),
    apple_pay: applePay ? { merchant_id: applePay.merchantId, merchant_country: applePay.country, publishable_key: applePay.publishableKey } : null,
  });
});
