import { getDb } from "@backend/db";
import { passCancelHours } from "@backend/env";
import { PUBLIC_CACHE, reply, route } from "@backend/http";
import { getPassOffer } from "@backend/services/passes";

export const GET = route(async () => reply("GET /api/v1/passes", await getPassOffer(await getDb(), { cancelHours: passCancelHours() }), { cache: PUBLIC_CACHE }));
