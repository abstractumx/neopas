import { getDb } from "@backend/db";
import { badRequest } from "@backend/errors";
import { PUBLIC_CACHE, reply, route } from "@backend/http";
import { listDiscover } from "@backend/services/discover";
import { isMapRegion } from "@backend/services/map";
import type { MapRegion, VenueType } from "@shared/types";

// Information-only listings (not sold here). Same pagination and filters as /api/v1/events.
export const GET = route(async (req) => {
  const p = new URL(req.url).searchParams;
  const type = p.get("type") || undefined;
  if (type && type !== "club" && type !== "festival") throw badRequest("'type' must be 'club' or 'festival'.");
  const country = p.get("country") || undefined;
  if (country && !/^[A-Za-z]{2}$/.test(country)) throw badRequest("'country' must be an ISO-3166 alpha-2 code.");
  const region = p.get("region") || undefined;
  if (region && (!isMapRegion(region) || region === "world")) throw badRequest("'region' must be 'europe', 'americas', 'africa-middle-east' or 'asia-pacific'.");
  const limitRaw = p.get("limit");
  const limit = limitRaw === null ? 30 : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw badRequest("'limit' must be an integer from 1 to 100.");
  const page = await listDiscover(await getDb(), {
    type: type as VenueType | undefined, country, region: region as Exclude<MapRegion, "world"> | undefined, limit, cursor: p.get("cursor") || null,
  });
  return reply("GET /api/v1/discover", page.listings, { cache: PUBLIC_CACHE, nextCursor: page.next_cursor });
});
