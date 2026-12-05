import type { CSSProperties } from "react";
import type { EventDTO } from "@shared/types";

type PosterEvent = Pick<EventDTO, "slug" | "date" | "end_date" | "image_url">;

/** A stable hue per event, so posters without a photo still differ from one another. */
function hue(slug: string): number {
  let h = 0;
  for (const ch of slug) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}

function parts(date: string) {
  const d = new Date(`${date}T12:00:00Z`);
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(d);
  return { day: f({ day: "numeric" }), month: f({ month: "short" }), weekday: f({ weekday: "short" }) };
}

/**
 * The event's mini poster: its date over the venue's photo (or the event's own picture). Without
 * a picture it is drawn as a dark gradient. Server-rendered; the photo loads lazily. The date is
 * real text, so the poster replaces the plain date column of a row.
 */
export function MiniPoster({ event, size = "row", caption }: { event: PosterEvent; size?: "row" | "small" | "large"; caption?: string }) {
  const a = parts(event.date);
  const b = event.end_date ? parts(event.end_date) : null;
  const day = b && b.month === a.month ? `${a.day}–${b.day}` : a.day;
  const month = b && b.month !== a.month ? `${a.month}–${b.month}` : a.month;
  const spoken = b ? `${a.weekday} ${a.day} ${a.month} to ${b.weekday} ${b.day} ${b.month}` : `${a.weekday} ${a.day} ${a.month}`;
  return (
    <span
      className={`poster poster--${size}${event.image_url ? "" : " poster--plain"}`}
      style={{ "--poster-hue": hue(event.slug) } as CSSProperties}
    >
      {event.image_url ? <img className="poster__img" src={event.image_url} alt="" loading="lazy" decoding="async" /> : null}
      <span className="poster__date">
        <span className="sr-only">{spoken}</span>
        <span aria-hidden="true">
          <b className="poster__day">{day}</b>
          <span className="poster__month">{month}</span>
          <span className="poster__weekday">{a.weekday}</span>
        </span>
        {caption ? <span className="poster__caption">{caption}</span> : null}
      </span>
    </span>
  );
}
