import { m } from "../../messages";

/** A legal page that has not been written yet: headings only, clearly marked as a draft. */
export function LegalDraft({ title, sections }: { title: string; sections: readonly (readonly [string, string])[] }) {
  return (
    <main id="main" className="page">
      <header className="hero">
        <p className="label label--accent">{m.legal.draft}</p>
        <h1 className="title">{title}</h1>
      </header>
      <p className="notice notice--error" role="note">{m.legal.note}</p>
      <div className="legal">
        {sections.map(([heading, plan]) => (
          <section key={heading}>
            <h2>{heading}</h2>
            <p>{m.legal.pending} {plan}</p>
          </section>
        ))}
      </div>
    </main>
  );
}
