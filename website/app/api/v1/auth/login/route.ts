import { getDb } from "@backend/db";
import { badRequest } from "@backend/errors";
import { readJson, reply, route } from "@backend/http";
import { login, toSessionDTO } from "@backend/services/auth";
import { requestContext } from "../../../_auth";

// For API clients: returns a bearer session token (no cookie is set).
export const POST = route(async (req) => {
  const body = await readJson(req);
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw badRequest("Body must be a JSON object.");
  const session = await login(await getDb(), body as Record<string, unknown>, requestContext(req), "bearer");
  return reply("POST /api/v1/auth/login", toSessionDTO(session));
});
