// Contract route: returns the bare result. Same service as /api/v1/voice-order.
import { json, route } from "@backend/http";
import { runVoiceOrder } from "../_shared";

export const POST = route(async (req) => json(await runVoiceOrder(req)));
