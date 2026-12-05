// Target of the confirm button on /unsubscribe (a plain HTML form, no JavaScript needed).
import { env } from "@backend/env";
import { AppError } from "@backend/errors";
import { setAgencyOptOut } from "@backend/integrations/hubspot";
import { unsubscribe } from "@backend/services/unsubscribe";

export async function POST(req: Request) {
  let email = "";
  let sig = "";
  try {
    const form = await req.formData();
    email = String(form.get("email") ?? "").slice(0, 300);
    sig = String(form.get("sig") ?? "").slice(0, 100);
  } catch {
    /* treated as an invalid link below */
  }
  const back = new URL("/unsubscribe", req.url);
  back.searchParams.set("email", email);
  back.searchParams.set("sig", sig);
  try {
    await unsubscribe(email, sig, { secret: env("UNSUBSCRIBE_SECRET"), setOptOut: setAgencyOptOut });
    back.searchParams.set("result", "done");
  } catch (err) {
    if (!(err instanceof AppError)) console.error("[unsubscribe] failed:", err);
    else if (err.status >= 500) console.error(`[unsubscribe] failed: ${err.message}`);
    back.searchParams.set("result", err instanceof AppError && err.code === "invalid_signature" ? "invalid" : "failed");
  }
  return Response.redirect(back, 303);
}
