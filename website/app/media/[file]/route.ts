import { getDb } from "@backend/db";
import { getMedia } from "@backend/services/media";

// A stored picture. The id is the hash of its bytes, so a URL never changes meaning and can be
// cached for a year.
export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  const media = await getMedia(await getDb(), file);
  if (!media) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(Buffer.from(media.bytes), {
    headers: {
      "Content-Type": media.content_type,
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
