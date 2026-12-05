// Contract route: returns {url}. Same service as /api/v1/checkout.
import { json, route } from "@backend/http";
import { runCheckout } from "../_shared";

export const POST = route(async (req) => json({ url: (await runCheckout(req)).url }));
