"use client";

import { useState } from "react";
import { fmt, m } from "../../messages";
import { soundcloudTrackUrl } from "@shared/validation";

/**
 * A track by the night's main artist, so a visitor can hear the kind of music before buying.
 * Until the visitor presses play this is a plain button: SoundCloud's player (and with it any
 * request to SoundCloud, and its cookies) loads only on that click. `compact` is the one-line
 * player used in listings; the event page uses the full one.
 */
export function SoundcloudPlayer({ url, artist, compact = false }: { url: string; artist: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const track = soundcloudTrackUrl(url);
  if (!track) return null;
  const name = artist || m.listen.mainArtist;
  const cls = `listen${compact ? " listen--compact" : ""}`;
  if (!open) {
    return (
      <div className={cls}>
        <button type="button" className="listen__button" onClick={() => setOpen(true)}>
          <span className="listen__icon" aria-hidden="true">▶</span>
          {fmt(m.listen.play, { artist: name })}
        </button>
        {compact ? null : <p className="listen__note">{m.listen.note}</p>}
      </div>
    );
  }
  const params = new URLSearchParams({
    url: track, color: "#d9b382", auto_play: "true", hide_related: "true", show_comments: "false",
    show_user: "true", show_reposts: "false", show_teaser: "false", visual: "false",
  });
  return (
    <div className={`${cls} listen--open`}>
      <iframe
        className="listen__frame"
        title={fmt(m.listen.frameTitle, { artist: name })}
        src={`https://w.soundcloud.com/player/?${params}`}
        height={compact ? 20 : 166}
        allow="autoplay; encrypted-media"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      />
    </div>
  );
}
