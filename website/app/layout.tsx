import type { Metadata, Viewport } from "next";
import { SiteFooter, SiteHeader } from "@frontend/components/layout/Chrome";
import { m } from "@frontend/messages";
import "@frontend/styles/tokens.css";
import "@frontend/styles/base.css";
import "@frontend/styles/components.css";
import "@frontend/styles/event.css";
import "@frontend/styles/voice.css";
import "@frontend/styles/scan.css";
import "@frontend/styles/map.css";
import "@frontend/styles/auth.css";
import "@frontend/styles/passes.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL || "https://neopas.com"),
  title: { default: `${m.site.name} · ${m.site.tagline}`, template: `%s · ${m.site.name}` },
  description: m.site.description,
};

export const viewport: Viewport = { themeColor: "#000000", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip">{m.site.skip}</a>
        <SiteHeader />
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
