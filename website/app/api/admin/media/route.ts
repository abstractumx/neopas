import { getDb } from "@backend/db";
import { env } from "@backend/env";
import { AppError } from "@backend/errors";
import { json, route } from "@backend/http";
import { requireAdmin } from "@backend/services/admin";
import { MAX_IMAGE_BYTES, storeMedia } from "@backend/services/media";

// Upload one picture (the raw bytes of a JPEG, PNG or WebP file as the body). Answers with the
// id to put in a club's or event's `image` in the next POST /api/admin/sync. Sending the same
// picture again is harmless: it is stored once.
export const POST = route(async (req) => {
  requireAdmin(req.headers.get("authorization"), env("ADMIN_TOKEN"));
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_IMAGE_BYTES) throw new AppError(413, "payload_too_large", `The image is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
  const bytes = new Uint8Array(await req.arrayBuffer());
  return json(await storeMedia(await getDb(), bytes), { status: 201 });
});
