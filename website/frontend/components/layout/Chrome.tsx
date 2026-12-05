import Link from "next/link";
import { m } from "../../messages";
import { AccountLink } from "../account/AccountLink";

export function SiteHeader() {
  return (
    <header className="site-header">
      <Link href="/" className="brand">{m.site.name}</Link>
      <nav>
        <Link href="/">{m.site.home}</Link>
        <Link href="/map">{m.map.nav}</Link>
        <Link href="/passes">{m.site.passes}</Link>
        <Link href="/discover">{m.site.discover}</Link>
        <AccountLink />
      </nav>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <p>{m.site.footer}</p>
      <nav aria-label={m.site.footerNav}>
        <Link href="/legal/terms" prefetch={false}>{m.legal.terms}</Link>
        <Link href="/legal/privacy" prefetch={false}>{m.legal.privacy}</Link>
      </nav>
    </footer>
  );
}
