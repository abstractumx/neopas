import Stripe from "stripe";
import { env } from "../env";
import { AppError, notConfigured } from "../errors";
import type { ApplePayConfig, CheckoutSessionParams, PaymentIntentParams } from "../services/checkout";
import type { TransferDeps } from "../services/pass-entries";
import type { PassSessionParams } from "../services/passes";
import type { StripeEventLike } from "../services/tickets";

let client: Stripe | undefined;

function stripe(): Stripe {
  const key = env("STRIPE_SECRET_KEY");
  if (!key) throw notConfigured("STRIPE_SECRET_KEY", "Payment");
  client ??= new Stripe(key, { maxNetworkRetries: 2, appInfo: { name: "disco-tickets-site" } });
  return client;
}

export async function createCheckoutSession(params: CheckoutSessionParams): Promise<{ id: string; url: string | null }> {
  const session = await stripe().checkout.sessions.create(params);
  return { id: session.id, url: session.url };
}

/** The PaymentIntent behind an Apple Pay purchase in the app. The key makes a retried request harmless. */
export async function createPaymentIntent(params: PaymentIntentParams, idempotencyKey: string): Promise<{ id: string; client_secret: string | null }> {
  const intent = await stripe().paymentIntents.create(params, { idempotencyKey });
  return { id: intent.id, client_secret: intent.client_secret };
}

/** True when the hosted checkout page can take payments. */
export const stripeConfigured = () => Boolean(env("STRIPE_SECRET_KEY"));

/**
 * Apple Pay in the app needs all of: the Stripe secret and publishable keys and the Apple
 * merchant identifier whose payment certificate was created from Stripe's request. Null otherwise.
 */
export function applePayConfig(): ApplePayConfig | null {
  const publishableKey = env("STRIPE_PUBLISHABLE_KEY");
  const merchantId = env("APPLE_PAY_MERCHANT_ID");
  if (!stripeConfigured() || !publishableKey || !merchantId) return null;
  return { publishableKey, merchantId, country: (env("APPLE_PAY_COUNTRY") ?? "IT").toUpperCase() };
}

/** A pass purchase: an ordinary charge on the platform account (no connected account involved). */
export async function createPassCheckoutSession(params: PassSessionParams): Promise<{ id: string; url: string | null }> {
  const session = await stripe().checkout.sessions.create(params);
  return { id: session.id, url: session.url };
}

/**
 * Transfer to a venue's connected account, for settlePassEntries(). Nothing calls this yet:
 * paying venues for pass entries is deliberately not switched on.
 */
export const createTransfer: TransferDeps["createTransfer"] = async (p) => {
  const transfer = await stripe().transfers.create(
    { amount: p.amount, currency: p.currency, destination: p.destination, description: p.description, metadata: p.metadata },
    { idempotencyKey: p.idempotencyKey },
  );
  return { id: transfer.id };
};

/** Verifies the Stripe-Signature header against the raw body; throws 400 on a bad signature. */
export async function verifyWebhook(rawBody: string, signature: string | null): Promise<StripeEventLike> {
  const secret = env("STRIPE_WEBHOOK_SECRET");
  if (!secret) throw notConfigured("STRIPE_WEBHOOK_SECRET", "The Stripe webhook");
  if (!signature) throw new AppError(400, "invalid_signature", "Missing Stripe-Signature header.");
  try {
    return (await stripe().webhooks.constructEventAsync(rawBody, signature, secret)) as unknown as StripeEventLike;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(400, "invalid_signature", "Stripe signature verification failed.");
  }
}
