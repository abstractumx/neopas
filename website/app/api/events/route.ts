// Contract route: public JSON of all upcoming events. New clients should use /api/v1/events.
import { getDb } from "@backend/db";
import { json, PUBLIC_CACHE, route } from "@backend/http";
import { listAllEvents } from "@backend/services/events";

export const GET = route(async () => {
  return json({ events: await listAllEvents(await getDb()) }, { cache: PUBLIC_CACHE });
});
