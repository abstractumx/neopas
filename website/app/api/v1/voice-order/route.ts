import { reply, route } from "@backend/http";
import { runVoiceOrder } from "../../_shared";

export const POST = route(async (req) => reply("POST /api/v1/voice-order", await runVoiceOrder(req)));
