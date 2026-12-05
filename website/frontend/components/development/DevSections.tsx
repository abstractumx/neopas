// The sections of the Development board. Every value that comes from the snapshot was written by
// an agent: it is printed as text (React escapes it), never as HTML, and never used as a class
// name or an address. The only links made from it are the https:// entries of a `links` array.
// Entries are keyed by position: ids in a snapshot can repeat.
import { fmt } from "../../messages";
import { dev } from "../../messages.development";
import type {
  DevAgent, DevBoardSnapshot, DevDecision, DevHorizon, DevIssue, DevMilestone, DevNextItem, DevProgressItem, DevRelease, DevRoadmapItem,
  DevSprint, DevWaitingItem,
} from "@shared/types";
import { isHttpsLink } from "@shared/validation";

/** id -> title (or component name) of the entries an id can point at. */
export type Titles = ReadonlyMap<string, string>;

const HORIZONS: readonly DevHorizon[] = ["now", "next", "later"];

const joined = (parts: (string | undefined | false)[]) => parts.filter(Boolean).join(" · ");

function Head({ id, title, children }: { id?: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="dev-item__head">
      {id ? <span className="dev-item__id">{id}</span> : null}
      <p className="dev-item__title">{title}</p>
      {children}
    </div>
  );
}

/** `tone` is one of our own enumerated values, never text from the snapshot. */
function Tag({ tone, children }: { tone?: string; children: React.ReactNode }) {
  return <span className={`tag dev-tag--wrap${tone ? ` dev-tag--${tone}` : ""}`}>{children}</span>;
}

/** A labelled run of ids. `spell` writes each known title out; otherwise it is only a tooltip. */
function Refs({ label, ids, titles, spell }: { label: string; ids?: string[]; titles: Titles; spell?: boolean }) {
  if (!ids?.length) return null;
  return (
    <p className="dev-refs">
      <span className="label">{label}</span>
      {ids.map((id, i) => {
        const title = titles.get(id);
        return (
          <span key={i} className="dev-refs__one" title={spell ? undefined : title}>
            <span className="dev-mono">{id}</span>
            {spell && title ? ` ${title}` : ""}
          </span>
        );
      })}
    </p>
  );
}

function Links({ links }: { links?: string[] }) {
  if (!links?.length) return null;
  return (
    <ul className="dev-links">
      {links.map((link, i) => (
        <li key={i}>
          {isHttpsLink(link) ? <a href={link} target="_blank" rel="noopener noreferrer">{link}</a> : <span>{link}</span>}
        </li>
      ))}
    </ul>
  );
}

export function Waiting({ items, titles }: { items: DevWaitingItem[]; titles: Titles }) {
  return (
    <ul className="dev-list">
      {items.map((w, i) => (
        <li key={i} className="dev-item">
          <Head id={w.id} title={w.title} />
          {w.since ? <p className="dev-item__meta">{fmt(dev.since, { date: w.since })}</p> : null}
          {w.how ? <p className="dev-text">{w.how}</p> : null}
          <Links links={w.links} />
          <Refs label={dev.blocks} ids={w.blocks} titles={titles} spell />
        </li>
      ))}
    </ul>
  );
}

export function NextUp({ items }: { items: DevNextItem[] }) {
  return (
    <ol className="dev-list">
      {items.map((n, i) => (
        <li key={i} className="dev-item">
          <Head id={n.id} title={n.title}>{n.area ? <Tag>{n.area}</Tag> : null}</Head>
          {n.who ? <p className="dev-item__meta">{n.who}</p> : null}
          {n.why ? <p className="dev-text dev-text--muted">{n.why}</p> : null}
        </li>
      ))}
    </ol>
  );
}

export function InProgress({ items }: { items: DevProgressItem[] }) {
  return (
    <ul className="dev-list">
      {items.map((p, i) => {
        const meta = joined([p.who, p.since && fmt(dev.since, { date: p.since })]);
        return (
          <li key={i} className="dev-item">
            <Head id={p.id} title={p.title}>{p.area ? <Tag>{p.area}</Tag> : null}</Head>
            {meta ? <p className="dev-item__meta">{meta}</p> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Grouped Now, Next, Later; the snapshot arrives ordered with done items last in each group. */
export function Roadmap({ items, titles }: { items: DevRoadmapItem[]; titles: Titles }) {
  return (
    <>
      {HORIZONS.map((horizon) => {
        const group = items.filter((r) => r.horizon === horizon);
        if (!group.length) return null;
        return (
          <div key={horizon} className="dev-group">
            <h3 className="label">{dev.horizon[horizon]}<span className="dev-group__n">{group.length}</span></h3>
            <ul className="dev-list">
              {group.map((r, i) => (
                <li key={i} className={`dev-item${r.status === "done" ? " dev-item--done" : ""}`}>
                  <Head id={r.id} title={r.title} />
                  <div className="tags">
                    <Tag>{r.area}</Tag>
                    <Tag tone={r.status}>{dev.status[r.status]}</Tag>
                    {r.size ? <Tag>{fmt(dev.size, { size: r.size })}</Tag> : null}
                  </div>
                  <Refs label={dev.dependsOn} ids={r.depends_on} titles={titles} />
                  {r.note ? <p className="dev-text dev-text--muted">{r.note}</p> : null}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </>
  );
}

export function Releases({ items }: { items: DevRelease[] }) {
  return (
    <ul className="dev-list">
      {items.map((r, i) => (
        <li key={i} className="dev-item">
          <div className="dev-item__head">
            <p className="dev-item__title">{r.product}</p>
            <span className="dev-item__id">{r.version}</span>
          </div>
          <p className="dev-item__meta">{joined([r.status, r.date])}</p>
          {r.notes?.length ? <ul className="dev-bullets">{r.notes.map((note, n) => <li key={n}>{note}</li>)}</ul> : null}
        </li>
      ))}
    </ul>
  );
}

export function Milestones({ items }: { items: DevMilestone[] }) {
  return (
    <ul className="dev-list">
      {items.map((ms, i) => {
        const counted = ms.done !== undefined && ms.total !== undefined && ms.total > 0;
        const share = counted ? Math.min(100, Math.round((ms.done! / ms.total!) * 100)) : 0;
        return (
          <li key={i} className="dev-item">
            <Head id={ms.id} title={ms.title}><Tag>{ms.status}</Tag></Head>
            {ms.exit ? <p className="dev-text dev-text--muted"><span className="label">{dev.exit}</span> {ms.exit}</p> : null}
            {counted ? (
              <>
                <p className="dev-item__meta dev-num">{fmt(dev.progress, { done: ms.done!, total: ms.total! })}</p>
                <span className="dev-bar" aria-hidden="true"><span style={{ width: `${share}%` }} /></span>
              </>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function Sprints({ items }: { items: DevSprint[] }) {
  return (
    <ul className="dev-list">
      {items.map((s, i) => (
        <li key={i} className="dev-item">
          <Head id={s.id} title={s.title}>{s.areas?.map((area, a) => <Tag key={a}>{area}</Tag>)}</Head>
          <p className="dev-item__meta">
            {joined([s.date, s.commits === 1 ? dev.commitsOne : fmt(dev.commitsMany, { n: s.commits })])}
            {s.added !== undefined ? <span className="dev-num dev-plus"> +{s.added}</span> : null}
            {s.removed !== undefined ? <span className="dev-num dev-minus"> −{s.removed}</span> : null}
          </p>
        </li>
      ))}
    </ul>
  );
}

function IssueList({ items }: { items: DevIssue[] }) {
  return (
    <ul className="dev-list">
      {items.map((issue, i) => (
        <li key={i} className={`dev-item${issue.status === "closed" ? " dev-item--done" : ""}`}>
          <Head id={issue.id} title={issue.title} />
          <div className="tags">
            <Tag tone={issue.severity}>{dev.severity[issue.severity]}</Tag>
            {issue.area ? <Tag>{issue.area}</Tag> : null}
          </div>
          {issue.note ? <p className="dev-text dev-text--muted">{issue.note}</p> : null}
        </li>
      ))}
    </ul>
  );
}

/** Open ones first (the snapshot arrives ordered by severity); closed ones folded away below. */
export function Issues({ items }: { items: DevIssue[] }) {
  const open = items.filter((i) => i.status === "open");
  const closed = items.filter((i) => i.status === "closed");
  return (
    <>
      {open.length ? <IssueList items={open} /> : <p className="dev-section__intro">{dev.noOpenIssues}</p>}
      {closed.length ? (
        <details className="dev-closed">
          <summary>{fmt(dev.closedIssues, { n: closed.length })}</summary>
          <IssueList items={closed} />
        </details>
      ) : null}
    </>
  );
}

export function Decisions({ items }: { items: DevDecision[] }) {
  return (
    <ul className="dev-list">
      {items.map((d, i) => (
        <li key={i} className="dev-pair">
          <span className="dev-pair__key">{d.date}</span>
          <span className="dev-pair__value">{d.decision}</span>
        </li>
      ))}
    </ul>
  );
}

/** The parts and what each talks to, then the flows as numbered steps. */
export function SystemMap({ system }: { system: NonNullable<DevBoardSnapshot["system"]> }) {
  const names: Titles = new Map((system.components ?? []).map((c): [string, string] => [c.id, c.name]));
  return (
    <>
      {system.components?.length ? (
        <div className="dev-group">
          <h3 className="label">{dev.components}</h3>
          <ul className="dev-components">
            {system.components.map((c, i) => (
              <li key={i} className="dev-component">
                <p className="dev-component__name">{c.name}</p>
                {c.tech || c.where ? <p className="dev-item__meta">{joined([c.tech, c.where])}</p> : null}
                <p className="dev-text">{c.what}</p>
                {c.talks_to?.length ? (
                  <p className="dev-refs">
                    <span className="label">{dev.talksTo}</span>
                    {c.talks_to.map((id, t) => <span key={t} className="dev-refs__one">{names.get(id) ?? id}</span>)}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {system.flows?.length ? (
        <div className="dev-group">
          <h3 className="label">{dev.flows}</h3>
          <ul className="dev-list">
            {system.flows.map((f, i) => (
              <li key={i} className="dev-flow">
                <p className="dev-item__title">{f.title}</p>
                <ol className="dev-steps">{f.steps.map((step, s) => <li key={s}>{step}</li>)}</ol>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

/** Grouped by `group`, groups in the order they first appear. */
export function Team({ agents }: { agents: DevAgent[] }) {
  const groups = [...new Set(agents.map((a) => a.group))];
  return (
    <>
      {groups.map((group, g) => {
        const members = agents.filter((a) => a.group === group);
        return (
          <div key={g} className="dev-group">
            <h3 className="label">{group}<span className="dev-group__n">{members.length}</span></h3>
            <ul className="dev-list">
              {members.map((a, i) => (
                <li key={i} className="dev-pair">
                  <span className="dev-pair__key dev-pair__key--name">{a.name}</span>
                  <span className="dev-pair__value">{a.does}</span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </>
  );
}
