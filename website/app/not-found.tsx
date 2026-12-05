import Link from "next/link";
import { m } from "@frontend/messages";

export default function NotFound() {
  return (
    <main id="main" className="page page--narrow">
      <div className="center">
        <h1 className="heading">{m.errors.notFoundTitle}</h1>
        <p className="muted">{m.errors.notFoundBody}</p>
        <p><Link href="/" className="btn">{m.site.home}</Link></p>
      </div>
    </main>
  );
}
