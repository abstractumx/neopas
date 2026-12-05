import { revalidatePath } from "next/cache";
import { getDb } from "@backend/db";
import { json, route } from "@backend/http";
import { verifyWebhook } from "@backend/integrations/stripe";
import { handleStripeEvent } from "@backend/services/tickets";

function refresh(path: string, type?: "layout") {
  try {
    revalidatePath(path, type);
  } catch {
    /* outside a Next request (tests): nothing to revalidate */
  }
}

// Nothing is e-mailed: once the order and tickets are stored the delivery is complete (the
// buyer sees the QR codes on the order page, under My tickets and in the app). Only a failure
// to verify or store answers non-2xx, so Stripe redelivers exactly when something was lost.
export const POST = route(async (req) => {
  const raw = await req.text(); // signature is computed over the exact bytes
  const event = await verifyWebhook(raw, req.headers.get("stripe-signature"));
  const result = await handleStripeEvent(await getDb(), event);
  if (result.status === "created") {
    refresh(`/events/${result.event}`); // `remaining` changed
    if (result.sold_out) refresh("/", "layout"); // listing shows the sold-out state
  }
  return json({ received: true, status: result.status });
});
