// The front-end/back-end contract (shared/contract.ts) against the code that exists:
// every route is listed, every listed route exists, JSON routes answer through reply() with
// their own contract key (closed routes through gone()), form routes read exactly the
// declared fields, and the generated database documentation is up to date.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { describeSchema, SCHEMA_FILE } from "../database/describe";
import { API_ROUTES, apiTarget, FORM_ROUTES, OTHER_ROUTES, type ApiRoute } from "../shared/contract";

const ROOT = process.cwd();
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = path.join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
/** "/api/v1/events/{slug}" -> app/api/v1/events/[slug]/route.ts */
const routeFile = (urlPath: string) => path.join(ROOT, "app", urlPath.replace(/\{(\w+)\}/g, "[$1]"), "route.ts");
const methodsOf = (source: string) => [...source.matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]);

const apiRoutes = Object.keys(API_ROUTES) as ApiRoute[];
const routeFiles = walk(path.join(ROOT, "app", "api")).filter((f) => path.basename(f) === "route.ts");
const urlOf = (file: string) => "/" + path.relative(path.join(ROOT, "app"), path.dirname(file)).split(path.sep).join("/");

describe("contract: JSON endpoints", () => {
  for (const key of apiRoutes) {
    it(key, () => {
      const [method, urlPath] = key.split(" ");
      const file = routeFile(urlPath);
      assert.ok(existsSync(file), `no route file for ${key}`);
      const source = readFileSync(file, "utf8");
      assert.ok(methodsOf(source).includes(method), `${file} does not export ${method}`);
      if (API_ROUTES[key].gone) {
        // Kept for old app builds: answers 410 with the contract's code and never anything else.
        assert.equal(API_ROUTES[key].status, 410);
        assert.ok(source.includes(`gone("${key}")`), `${file} is closed: it must answer with gone("${key}")`);
        assert.ok(!source.includes("reply("), `${file} is closed: it must not answer with data`);
      } else {
        assert.ok(source.includes(`reply("${key}"`), `${file} must answer with reply("${key}", …) so its data is checked against the contract`);
      }
    });
  }

  it("the closed e-mail account routes are still there and answer 410 email_accounts_closed", () => {
    const closed = apiRoutes.filter((k) => API_ROUTES[k].gone).sort();
    assert.deepEqual(closed, ["POST /api/v1/auth/login", "POST /api/v1/auth/resend-code", "POST /api/v1/auth/signup", "POST /api/v1/auth/verify-code"]);
    for (const k of closed) assert.equal(API_ROUTES[k].gone, "email_accounts_closed");
  });

  it("builds the address from the route name", () => {
    assert.deepEqual(apiTarget("DELETE /api/v1/events/{slug}/pass-reservation", { slug: "a b" }), { method: "DELETE", path: "/api/v1/events/a%20b/pass-reservation" });
    assert.deepEqual(apiTarget("GET /api/v1/events", undefined, { type: "club", city: "", limit: 5 }), { method: "GET", path: "/api/v1/events?type=club&limit=5" });
    assert.throws(() => apiTarget("GET /api/v1/events/{slug}"));
  });
});

describe("contract: forms", () => {
  const frontend = [...walk(path.join(ROOT, "frontend")), ...walk(path.join(ROOT, "app"))].filter((f) => f.endsWith(".tsx")).map((f) => readFileSync(f, "utf8")).join("\n");
  for (const [urlPath, form] of Object.entries(FORM_ROUTES)) {
    it(urlPath, () => {
      const file = routeFile(urlPath);
      assert.ok(existsSync(file), `no route file for ${urlPath}`);
      const source = readFileSync(file, "utf8");
      assert.deepEqual(methodsOf(source), ["POST"]);
      const names = (re: RegExp) => [...new Set([...source.matchAll(re)].map((m) => m[1]))].sort();
      assert.deepEqual(names(/\bfield\("(\w+)"/g), [...form.fields].sort(), "text fields read by the back end");
      assert.deepEqual(names(/\bchecked\("(\w+)"/g), [...form.checkboxes].sort(), "checkboxes read by the back end");
      assert.ok(frontend.includes(`action="${urlPath}"`), `no form in the front end posts to ${urlPath}`);
      for (const name of [...form.fields, ...form.checkboxes]) assert.ok(new RegExp(`name\\s*=\\s*"${name}"`).test(frontend), `no input named '${name}' in the front end`);
    });
  }
});

describe("contract: nothing unlisted", () => {
  it("every route file is in the contract, the forms or the other-routes list", () => {
    const known = new Set([...apiRoutes.map((k) => k.split(" ")[1].replace(/\{(\w+)\}/g, "[$1]")), ...Object.keys(FORM_ROUTES), ...Object.keys(OTHER_ROUTES)]);
    assert.deepEqual(routeFiles.map(urlOf).filter((u) => !known.has(u)), []);
    for (const u of Object.keys(OTHER_ROUTES)) assert.ok(existsSync(routeFile(u)), `${u} is listed but has no route file`);
  });

  it("every method a JSON route exports is in the contract", () => {
    const jsonPaths = new Set(apiRoutes.map((k) => k.split(" ")[1]));
    const missing: string[] = [];
    for (const urlPath of jsonPaths) {
      for (const method of methodsOf(readFileSync(routeFile(urlPath), "utf8"))) {
        if (!(`${method} ${urlPath}` in API_ROUTES)) missing.push(`${method} ${urlPath}`);
      }
    }
    assert.deepEqual(missing, []);
  });

  it("the browser reaches the back end only through callApi", () => {
    const offenders = walk(path.join(ROOT, "frontend")).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(path.join("frontend", "api.ts")) && /\bfetch\(/.test(readFileSync(f, "utf8")));
    assert.deepEqual(offenders, []);
  });
});

describe("database documentation", () => {
  it("database/SCHEMA.md matches the migrations (run `npm run db:docs`)", async () => {
    assert.equal(readFileSync(SCHEMA_FILE, "utf8"), await describeSchema());
  });
});
