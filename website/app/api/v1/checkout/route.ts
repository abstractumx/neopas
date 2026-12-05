import { reply, route } from "@backend/http";
import { runCheckout } from "../../_shared";

export const POST = route(async (req) => reply("POST /api/v1/checkout", await runCheckout(req)));
