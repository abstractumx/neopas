import { fmt, m } from "../../messages";
import type { AudienceDTO } from "@shared/types";

/** "25-35" -> "25–35" (an en dash, as ranges are written); "45+" stays. */
const range = (age: string) => age.replace("-", "–");

/**
 * The "Crowd" line of an event: what the organiser says about who comes, or the most common
 * answers among buyers. Null when there is nothing to say. Information only.
 */
export function crowdLine(audience: AudienceDTO | null): string | null {
  if (!audience) return null;
  if (audience.source === "organiser") {
    const parts = [audience.age ? range(audience.age) : "", audience.style ?? ""].filter(Boolean);
    return parts.length ? fmt(m.crowd.organiser, { text: parts.join(" · ") }) : null;
  }
  const parts = [audience.age ? fmt(m.crowd.mostly, { age: range(audience.age) }) : "", audience.genres.join(", ")].filter(Boolean);
  return parts.length ? fmt(m.crowd.buyers, { text: parts.join(" · ") }) : null;
}

/** One entry of the event page's fact list. */
export function Crowd({ audience }: { audience: AudienceDTO | null }) {
  const line = crowdLine(audience);
  if (!line) return null;
  return (
    <div>
      <dt className="label">{m.event.crowd}</dt>
      <dd>
        {line}
        <span className="crowd__note">{m.crowd.note}</span>
      </dd>
    </div>
  );
}
