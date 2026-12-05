// Pictures for the mini posters: venue photos and event pictures, uploaded by the owner's tools
// (POST /api/admin/media) and served by the site itself (GET /media/<id>). Nothing here fetches
// from or links to a third party.
import { createHash } from "node:crypto";
import type { Queryable } from "../db";
import { AppError } from "../errors";

/** Large enough for a sharp poster background, small enough to keep listings fast. */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

const MEDIA_ID = /^[0-9a-f]{64}\.(jpg|png|webp)$/;

export function isMediaId(v: unknown): v is string {
  return typeof v === "string" && MEDIA_ID.test(v);
}

/** Path the site serves a picture at; null when there is none. */
export function mediaUrl(id: string | null | undefined): string | null {
  return id && isMediaId(id) ? `/media/${id}` : null;
}

/** The real format, read from the first bytes (the file name and declared type are not trusted). */
export function sniffImage(b: Uint8Array): { ext: "jpg" | "png" | "webp"; contentType: string } | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", contentType: "image/jpeg" };
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length > 8 && png.every((v, i) => b[i] === v)) return { ext: "png", contentType: "image/png" };
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length > 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { ext: "webp", contentType: "image/webp" };
  return null;
}

/** Stores one picture (once per content) and returns its id. */
export async function storeMedia(q: Queryable, bytes: Uint8Array): Promise<{ id: string; content_type: string; size: number }> {
  if (bytes.length === 0) throw new AppError(400, "invalid_request", "The image is empty.");
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new AppError(413, "payload_too_large", `The image is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB: export it smaller (about 1600 px wide is plenty).`);
  }
  const kind = sniffImage(bytes);
  if (!kind) throw new AppError(415, "unsupported_media_type", "Only JPEG, PNG or WebP images are accepted.");
  const id = `${createHash("sha256").update(bytes).digest("hex")}.${kind.ext}`;
  await q.query(
    "INSERT INTO media (id, content_type, bytes, size) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING",
    [id, kind.contentType, Buffer.from(bytes), bytes.length],
  );
  return { id, content_type: kind.contentType, size: bytes.length };
}

export async function getMedia(q: Queryable, id: string): Promise<{ content_type: string; bytes: Uint8Array } | null> {
  if (!isMediaId(id)) return null;
  const row = (await q.query<{ content_type: string; bytes: Uint8Array }>("SELECT content_type, bytes FROM media WHERE id = $1", [id]))[0];
  return row ?? null;
}

/** The ids among `ids` that are not stored (a sync naming them is refused). */
export async function missingMedia(q: Queryable, ids: string[]): Promise<string[]> {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return [];
  const found = new Set((await q.query<{ id: string }>("SELECT id FROM media WHERE id = ANY($1)", [wanted])).map((r) => r.id));
  return wanted.filter((id) => !found.has(id));
}
