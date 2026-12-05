import { revalidatePath } from "next/cache";
import { getDb } from "@backend/db";
import { siteUrl } from "@backend/env";
import { json, origin, route } from "@backend/http";
import { emailConfigured, sendEmail } from "@backend/integrations/resend";
import { verifyWebhook } from "@backend/integrations/stripe";
import { handleStripeEvent } from "@backend/services/tickets";

export const POST = route(async (req) => {
  const raw = await req.text(); // signature is computed over the exact bytes
  const event = await verifyWebhook(raw, req.headers.get("stripe-signature"));
  const result = await handleStripeEvent(await getDb(), event, { sendEmail, siteUrl: siteUrl(origin(req)) });
  if (result.status === "created") {
    revalidatePath(`/events/${result.event}`); // `remaining` changed
    if (result.sold_out) revalidatePath("/", "layout"); // listing shows the sold-out state
  }
  if ((result.status === "created" || result.status === "duplicate") && !result.emailed && !emailConfigured() && process.env.NODE_ENV !== "production") {
    // Local preview with no e-mail provider: there is nothing a redelivery could fix. The tickets
    // are stored and show in the buyer's account and in the app. Never taken in production.
    console.log(`[webhook][dev] order ${result.order_id} recorded; ticket e-mail skipped (EMAIL_API_KEY / EMAIL_FROM not set).`);
    return json({ received: true, status: result.status, emailed: false });
  }
  if ((result.status === "created" || result.status === "duplicate") && !result.emailed) {
    // The order and tickets are safely stored. Answering 500 makes Stripe redeliver, and a
    // redelivery only retries the e-mail (fulfilment is idempotent on the session id).
    return json({ error: { code: "email_not_sent", message: `Order recorded, ticket e-mail not sent: ${result.email_error}` } }, { status: 500 });
  }
  return json({ received: true, status: result.status });
});
