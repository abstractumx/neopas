import { getDb } from "@backend/db";
import { PUBLIC_CACHE, reply, route } from "@backend/http";
import { getFacets } from "@backend/services/events";

export const GET = route(async () => reply("GET /api/v1/filters", await getFacets(await getDb()), { cache: PUBLIC_CACHE }));
