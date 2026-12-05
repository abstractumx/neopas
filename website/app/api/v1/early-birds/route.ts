import { getDb } from "@backend/db";
import { PUBLIC_CACHE, reply, route } from "@backend/http";
import { listEarlyBirdEvents } from "@backend/services/events";

// Festivals whose early access is announced or open. Public and cached: the same answer for
// everyone. Whether the caller is on a list is in GET /api/v1/me/early-birds.
export const GET = route(async () => reply("GET /api/v1/early-birds", await listEarlyBirdEvents(await getDb()), { cache: PUBLIC_CACHE }));
