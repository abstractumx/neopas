// Mini posters and the headliner's track: picture upload, the sync fields that name them, and
// what the event DTO carries. In-memory PGlite; nothing leaves the process.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { getEvent } from "../backend/services/events";
import { getMedia, MAX_IMAGE_BYTES, mediaUrl, sniffImage, storeMedia } from "../backend/services/media";
import { applySync } from "../backend/services/sync";
import { soundcloudTrackUrl } from "../shared/validation";

const DEFAULTS = { currency: "eur", timezone: "Europe/Rome" };
const NOW = new Date("2027-01-10T12:00:00Z");

// The smallest byte strings each format is recognised by (the site reads only the signature).
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
const WEBP = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");

const club = (over: Record<string, unknown> = {}) => ({
  slug: "poster-club", name: "Poster Club", city: "Milano", country: "IT", commission_percent: 10, stripe_account: "acct_POSTER", ...over,
});
const event = (over: Record<string, unknown> = {}) => ({
  slug: "poster-night", club: "poster-club", title: "Poster Night", date: "2027-02-06", doors: "23:00", min_age: 18,
  lineup: "Headliner One, Support Two", description: "", ticket_types: [{ id: "std", name: "Standard", price: 20, capacity: 100 }], ...over,
});

async function rejects(p: Promise<unknown>, code: string, status: number) {
  await assert.rejects(p, (err: unknown) => err instanceof AppError && err.code === code && err.status === status);
}

describe("pictures", () => {
  let db: Db;
  before(async () => { db = await createMemoryDb(); });

  it("recognises JPEG, PNG and WebP by their bytes, and nothing else", () => {
    assert.equal(sniffImage(JPEG)?.contentType, "image/jpeg");
    assert.equal(sniffImage(PNG)?.contentType, "image/png");
    assert.equal(sniffImage(WEBP)?.contentType, "image/webp");
    assert.equal(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>")), null);
    assert.equal(sniffImage(new TextEncoder().encode("GIF89a......")), null);
  });

  it("stores a picture once under the hash of its bytes and serves it back", async () => {
    const a = await storeMedia(db, JPEG);
    const b = await storeMedia(db, JPEG);
    assert.match(a.id, /^[0-9a-f]{64}\.jpg$/);
    assert.equal(a.id, b.id);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM media WHERE id = $1", [a.id]))[0].n, 1);
    const back = await getMedia(db, a.id);
    assert.equal(back?.content_type, "image/jpeg");
    assert.deepEqual([...back!.bytes], [...JPEG]);
    assert.equal(mediaUrl(a.id), `/media/${a.id}`);
  });

  it("refuses empty, oversized and non-image uploads, and unknown or malformed ids", async () => {
    await rejects(storeMedia(db, new Uint8Array()), "invalid_request", 400);
    await rejects(storeMedia(db, new Uint8Array(MAX_IMAGE_BYTES + 1).fill(0xff)), "payload_too_large", 413);
    await rejects(storeMedia(db, new TextEncoder().encode("not an image")), "unsupported_media_type", 415);
    assert.equal(await getMedia(db, "../../etc/passwd"), null);
    assert.equal(await getMedia(db, `${"0".repeat(64)}.jpg`), null);
    assert.equal(mediaUrl("x.jpg"), null);
  });
});

describe("poster and track in the sync", () => {
  let db: Db;
  let venuePhoto: string;
  let nightPicture: string;
  before(async () => {
    db = await createMemoryDb();
    venuePhoto = (await storeMedia(db, JPEG)).id;
    nightPicture = (await storeMedia(db, PNG)).id;
  });

  it("an event without pictures or track still syncs, and its DTO says so", async () => {
    await applySync(db, { clubs: [club()], events: [event()] }, DEFAULTS);
    const e = await getEvent(db, "poster-night", NOW);
    assert.equal(e?.image_url, null);
    assert.equal(e?.venue.image_url, null);
    assert.equal(e?.soundcloud_url, null);
  });

  it("uses the venue's photo, and the event's own picture when it has one", async () => {
    await applySync(db, { clubs: [club({ image: venuePhoto })], events: [event({ soundcloud_url: "https://www.soundcloud.com/headliner-one/a-track?si=abc#t=1:00" })] }, DEFAULTS);
    let e = await getEvent(db, "poster-night", NOW);
    assert.equal(e?.venue.image_url, `/media/${venuePhoto}`);
    assert.equal(e?.image_url, `/media/${venuePhoto}`);
    assert.equal(e?.soundcloud_url, "https://soundcloud.com/headliner-one/a-track");
    await applySync(db, { events: [event({ image: nightPicture })] }, DEFAULTS);
    e = await getEvent(db, "poster-night", NOW);
    assert.equal(e?.image_url, `/media/${nightPicture}`);
    assert.equal(e?.venue.image_url, `/media/${venuePhoto}`);
  });

  it("a payload without the fields keeps them; null clears them", async () => {
    await applySync(db, { clubs: [club()], events: [event()] }, DEFAULTS);
    let e = await getEvent(db, "poster-night", NOW);
    assert.equal(e?.image_url, `/media/${nightPicture}`);
    assert.equal(e?.soundcloud_url, "https://soundcloud.com/headliner-one/a-track");
    await applySync(db, { events: [event({ image: null, soundcloud_url: null })] }, DEFAULTS);
    e = await getEvent(db, "poster-night", NOW);
    assert.equal(e?.image_url, `/media/${venuePhoto}`);
    assert.equal(e?.soundcloud_url, null);
    await applySync(db, { clubs: [club({ image: "" })] }, DEFAULTS);
    assert.equal((await getEvent(db, "poster-night", NOW))?.image_url, null);
  });

  it("refuses a picture that was not uploaded, or a malformed one, changing nothing", async () => {
    await rejects(applySync(db, { clubs: [club({ image: `${"a".repeat(64)}.jpg`, name: "Changed" })] }, DEFAULTS), "invalid_request", 400);
    await rejects(applySync(db, { clubs: [club({ image: "https://example.com/photo.jpg" })] }, DEFAULTS), "invalid_request", 400);
    assert.equal((await db.query("SELECT name FROM clubs WHERE slug = 'poster-club'"))[0].name, "Poster Club");
  });

  it("refuses anything but one SoundCloud track", async () => {
    for (const bad of ["https://soundcloud.com/headliner-one", "https://soundcloud.com/headliner-one/sets/mix", "http://soundcloud.com/a/b",
      "https://soundcloud.com.evil.example/a/b", "https://evil.example/soundcloud.com/a/b", "javascript:alert(1)", 42]) {
      await rejects(applySync(db, { events: [event({ soundcloud_url: bad })] }, DEFAULTS), "invalid_request", 400);
    }
  });
});

describe("soundcloudTrackUrl", () => {
  it("normalises track links and keeps a private share token", () => {
    assert.equal(soundcloudTrackUrl("https://m.soundcloud.com/a_b/c-d/"), "https://soundcloud.com/a_b/c-d");
    assert.equal(soundcloudTrackUrl("https://soundcloud.com/a/b/s-XyZ12"), "https://soundcloud.com/a/b/s-XyZ12");
  });
  it("refuses site sections, profile tabs, credentials and other hosts", () => {
    for (const bad of ["https://soundcloud.com/discover/x", "https://soundcloud.com/a/likes", "https://u:p@soundcloud.com/a/b",
      "https://soundcloud.com:8443/a/b", "https://soundcloud.com/a/b/c", "https://w.soundcloud.com/player/?url=x", ""]) {
      assert.equal(soundcloudTrackUrl(bad), null, bad);
    }
  });
});
