// The owner's Development board: the header, an index of the sections that have something in
// them, then those sections in a fixed order. Server-rendered, no client JavaScript. What comes
// from the snapshot is printed as plain text (see DevSections).
import { fmt } from "../../messages";
import { dev } from "../../messages.development";
import { formatInstant } from "@shared/time";
import type { DevBoardDTO } from "@shared/types";
import { Decisions, InProgress, Issues, Milestones, NextUp, Releases, Roadmap, Sprints, SystemMap, Team, Waiting, type Titles } from "./DevSections";
import { OwnerSignOut } from "./OwnerGate";

interface SectionEntry {
  id: string;
  title: string;
  /** Shown beside the title in the index: how many things need attention. */
  count?: number;
  intro?: string;
  body: React.ReactNode;
}

/** A full git hash is cut to ten characters; anything else is shown as written. */
const shortCommit = (commit: string) => (/^[0-9a-f]{12,64}$/i.test(commit) ? commit.slice(0, 10) : commit);

function sectionsOf({ snapshot: s }: DevBoardDTO): SectionEntry[] {
  // What an id in "Blocks" or "Depends on" points at: roadmap items and the owner's own to-dos.
  const titles: Titles = new Map([...(s.milestones ?? []), ...(s.waiting_on_owner ?? []), ...(s.roadmap ?? [])].map((e): [string, string] => [e.id, e.title]));
  const open = s.issues?.filter((i) => i.status === "open").length ?? 0;
  const t = dev.sections;
  const all: (SectionEntry | false | undefined)[] = [
    s.waiting_on_owner && { id: "waiting", title: t.waiting, count: s.waiting_on_owner.length, intro: dev.waitingIntro, body: <Waiting items={s.waiting_on_owner} titles={titles} /> },
    s.next_up && { id: "next", title: t.next, body: <NextUp items={s.next_up} /> },
    s.in_progress && { id: "progress", title: t.progress, body: <InProgress items={s.in_progress} /> },
    s.roadmap && { id: "roadmap", title: t.roadmap, body: <Roadmap items={s.roadmap} titles={titles} /> },
    s.releases && { id: "releases", title: t.releases, body: <Releases items={s.releases} /> },
    s.milestones && { id: "milestones", title: t.milestones, body: <Milestones items={s.milestones} /> },
    s.sprints && { id: "sprints", title: t.sprints, body: <Sprints items={s.sprints} /> },
    s.issues && { id: "issues", title: t.issues, count: open || undefined, body: <Issues items={s.issues} /> },
    s.decisions && { id: "decisions", title: t.decisions, body: <Decisions items={s.decisions} /> },
    s.system && { id: "system", title: t.system, body: <SystemMap system={s.system} /> },
    s.agents && { id: "team", title: t.team, body: <Team agents={s.agents} /> },
  ];
  return all.filter((entry): entry is SectionEntry => Boolean(entry));
}

function Header({ board, timezone }: { board: DevBoardDTO | null; timezone: string }) {
  const s = board?.snapshot;
  const meta = board && s ? [
    fmt(dev.published, { time: formatInstant(board.published_at, timezone) }),
    s.commit ? (s.branch ? fmt(dev.commitOn, { commit: shortCommit(s.commit), branch: s.branch }) : fmt(dev.commit, { commit: shortCommit(s.commit) })) : "",
    s.status ? fmt(dev.statusUpdated, { date: s.status.updated }) : "",
  ].filter(Boolean).join(" · ") : "";
  return (
    <header className="dev-head">
      <div className="dev-head__top">
        <h1 className="title">{dev.title}</h1>
        <OwnerSignOut />
      </div>
      {s?.status ? <p className="label label--accent">{s.status.stage}</p> : null}
      {s?.status ? <p className="dev-head__summary">{s.status.summary}</p> : null}
      {meta ? <p className="dev-head__meta">{meta}</p> : null}
      {board && board.skipped > 0 ? (
        <p className="notice notice--error">{board.skipped === 1 ? dev.skippedOne : fmt(dev.skippedMany, { n: board.skipped })}</p>
      ) : null}
      {s?.totals ? (
        <dl className="dev-totals">
          {Object.entries(s.totals).map(([label, value], i) => (
            <div key={i}>
              <dt className="label">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </header>
  );
}

/** Rendered only for a signed-in owner (app/development/page.tsx decides that before reading the snapshot). */
export function DevBoard({ board, timezone }: { board: DevBoardDTO | null; timezone: string }) {
  const sections = board ? sectionsOf(board) : [];
  return (
    <main id="main" className="page">
      <Header board={board} timezone={timezone} />
      {board ? null : (
        <div className="stack">
          <p className="notice">{dev.empty}</p>
          <p className="muted">
            {dev.emptyHint}
            <br />
            <code className="dev-mono dev-command">{dev.publishCommand}</code>
          </p>
        </div>
      )}
      {sections.length > 1 ? (
        <nav className="dev-index" aria-label={dev.index}>
          {sections.map((section) => (
            <a key={section.id} href={`#${section.id}`}>
              {section.title}
              {section.count ? <span className="dev-index__n">{section.count}</span> : null}
            </a>
          ))}
        </nav>
      ) : null}
      {sections.map((section) => (
        <section key={section.id} id={section.id} className={`dev-section${section.id === "waiting" ? " dev-waiting" : ""}`} aria-labelledby={`${section.id}-title`}>
          <h2 id={`${section.id}-title`} className="heading">{section.title}</h2>
          {section.intro ? <p className="dev-section__intro">{section.intro}</p> : null}
          {section.body}
        </section>
      ))}
    </main>
  );
}
