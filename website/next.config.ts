import type { NextConfig } from "next";

const config: NextConfig = {
  // PGlite (local dev/test only) and pg ship native/wasm assets: keep them out of the bundle.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  // The SQL migrations are read from disk at first use; make sure they ship with every function.
  outputFileTracingIncludes: { "/**": ["./database/migrations/**"] },
  poweredByHeader: false,
  // E-mail accounts closed on 2026-12-05: links to the old confirmation and password pages,
  // already sent in e-mails, land on the sign-in page instead of a 404.
  async redirects() {
    return ["/verify", "/forgot", "/reset"].map((source) => ({ source, destination: "/login", permanent: false }));
  },
  async headers() {
    return [
      {
        source: "/.well-known/apple-app-site-association",
        headers: [{ key: "Content-Type", value: "application/json" }],
      },
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self)" },
        ],
      },
    ];
  },
};

export default config;
