# Agency handbook

This folder is a marketing agency and ticket shop run by agents. We resell tickets for clubs and festivals owned by others and keep a commission. HubSpot is the CRM, Stripe Connect takes the money and pays the venues, the website in `website/` sells the tickets, and the iPhone app in `iphone-app/` sells them from the phone through the website's API. The site's address is https://neopas.com. `README.md` has the map of the folders; `website/README.md` and `iphone-app/README.md` describe each part. Before changing code in `website/`, read `website/AGENTS.md`: the installed Next.js is newer than the one you know.

## Where we are (updated 2026-12-05)

Discovery-only launch: no venue has signed a reseller agreement yet, so nothing is sold.

- `knowledge/clubs/` and `knowledge/events/` hold only the `_example` templates. The site shows the events in `knowledge/leads/` as Discover listings (rule 4) and nothing else.
- Publish with `python3 tools/pay.py publish --only discover passes`. The full `publish` starts when a signed venue and its events are in `knowledge/`.
- Passes are off (`enabled: false` in `config/passes.yml`) until a signed venue accepts them.
- Stripe is in test mode and Connect is not enabled yet: `/stripe-setup` shows the next step. The site goes online without Stripe keys, so nothing can be bought by mistake.
- The site is deployed on the owner's Vercel project with its Neon database (2026-12-05) and answers at https://neopas.vercel.app with the Discover listings. neopas.com is attached to the project and waits for the owner's DNS change, so until then publish online by naming the address (`SITE_URL=https://neopas.vercel.app python3 tools/pay.py publish --only discover passes`). Deployments are made from this Mac, from a clean copy of what is committed: `website/README.md`, "Deploying to Vercel + Neon". Online, the Stripe settings and the staff PIN are left out on purpose.
- The iPhone app is version 1.0.0 (build 1), prepared for the first TestFlight beta. Its Release build talks to https://neopas.com; sign-in is with Apple only, and the account can be deleted inside the app.
- There are no campaigns yet (`campaigns/` is empty): with no signed venue there is nothing we may promote (rule 4).
- Development runs on a board: `development/board.yml` says what is being built, what is next and what waits on the owner; the owner reads it at `/development` on the site (owner only, never in the app). The page opens only with the owner's passphrase: until `OWNER_PASSPHRASE` is set (in `website/.env.local` on this Mac, among the site's variables online, where `AUTH_SECRET` is needed too) it says it is not set up. On this Mac it is at http://localhost:3100/development, and the board reaches it with `python3 tools/devboard.py publish --site http://localhost:3100`.
- The presentation for investors is in `investors/` (Italian, 10 A4 pages). It leaves out the amount to raise and the owner's name and contact details: the owner adds them.

## How the pieces fit

| Thing | Where it lives | Tool |
|---|---|---|
| Venues, events, prices, capacities | `knowledge/clubs/`, `knowledge/events/` (the only source of truth); their pictures in `images/` inside each, only ones the venue sent or allowed | edited by the owner; `tools/pay.py publish` pushes them to the site |
| Brand voice, audience | `knowledge/brand-voice.md`, `knowledge/audience.md` | `/setup-brand` |
| Contacts, consent, segments, deals | HubSpot (Free plan) | `tools/hs.py` |
| Venue payout accounts, promo codes, payments | Stripe (guided setup: `/stripe-setup`) | `tools/pay.py` |
| Which venue has which Stripe payout account, how far the setup is | `config/stripe_state.json` | written by `tools/pay.py`; never edit it by hand |
| Stripe sales into HubSpot | | `tools/sync_payments.py` |
| Global passes: plans, prices, on or off | `config/passes.yml` (owner only) | `tools/passes.py` (margin, coverage); `tools/pay.py publish --only passes` |
| Where buyers are | `reports/geo-*.html` | `tools/geo_heatmap.py` |
| Weekly, catalogue and freshness reports | `reports/weekly-<date>.md`, `reports/catalogue-<date>.md`, `reports/refresh-<date>.md` | `/weekly-report`, `/enrich-catalogue`, `/refresh-events` |
| Candidate events not yet signed (never sold; on the site only as Discover listings, rule 4) | `knowledge/leads/`, ranking weights in `config/scout.yml`, outreach drafts in `knowledge/leads/outreach/` | `tools/scout.py`; `tools/pay.py publish --only discover` lists every complete, upcoming lead not marked `discover: no` |
| Business addresses of the festivals and clubs listed in the app, for the owner's commercial proposals | `Business Contact/business-contacts.txt` (a copy: the source is `contact_email` in `knowledge/leads/` and `knowledge/clubs/`) | rewritten by an agent from those files when the owner asks; the owner writes and sends the messages (rule 6 is about customers) |
| Campaign briefs, copy, results | `campaigns/<id>/` | |
| Social posts | `campaigns/<id>/social/` | written by agents, posted by hand by the owner |
| Flyers and posters (print and social) | `campaigns/<id>/flyers/` | `tools/flyer.py` |
| Loyalty offers for past buyers (shown in their account on the site and in the app, never by e-mail) | `campaigns/<id>/offers.md` | personal coupons and account offers: not yet. The site cannot show offers in the account, and neither the site nor the app has asked for marketing opt-in since e-mail ended, so offers stay proposals |
| Presentation for investors (Italian, 10 A4 pages; figures as of the date on its last page) | `investors/NEOPAS-presentazione-investitori.pdf`; source in `investors/presentazione.html` and `.css`, screenshots in `investors/img/` (sample data only) | `investors/build.sh` prints it with Chrome. It names no unsigned festival (rule 4) and states no amount to raise: the owner adds that |
| Development board (roadmap, what waits on the owner, releases, known issues, decisions) and the map of the system | `development/board.yml`, `development/system.yml`; shown at `/development` on the site, behind the owner's passphrase (`OWNER_PASSPHRASE` in the site's settings; no passphrase, no page, on this Mac too), never in the iPhone app or under `/api/v1` | written by project-manager, or by a session at the end of its own sprint; `tools/devboard.py` (`check`, `show`, `publish`), `/devboard` |
| The online site's settings on Vercel (never shown, only named) | Vercel project `neopas`; values come from `.env` and `website/.env.local` | `tools/deploy.py` (`status`, `env-push`, `neon-url`); the deployment itself is `npx vercel deploy --prod` from a clean copy of the commit |
| Every write to an outside system | `logs/actions.jsonl` | written by the tools |
| Limits | `config/guardrails.yml` (its `email:` block is a leftover; only `minimum_age` in it is still read) | owner only |

Run tools from the folder root: `python3 tools/<tool>.py --help`. `/doctor` shows what is connected and what is missing. `tools/knowledge.py` and `tools/_common.py` are code shared by the other tools, not commands.

Campaigns reach people through social posts (posted by hand), flyers and posters, the event pages on the site and, once built, in-app notifications. There is no e-mail: customers sign in with Apple or Google, and their ticket confirmation is a QR code in the iPhone app and on the website (owner's decision, 2026-12-05).

## Rules for every agent

1. Touch HubSpot and Stripe only through `tools/`. No direct API calls, no `curl`.
2. When a tool refuses, report the refusal and stop that step. Do not edit `config/guardrails.yml`, do not read or print `.env`, do not retry with altered input to get past a check.
3. Facts in customer-facing text come from `knowledge/`. Do not invent line-ups, prices, capacities, dates or scarcity.
4. A venue is sold and promoted only if its file says `reseller_agreement: yes`. Without one, a real event may appear only as a Discover listing on the site: its name, dates, city and a link to the organiser's official site, marked "Tickets on the official site". No buy button, no logo, photo or copied text, no wording that suggests we are a partner or seller, and no mention in our social posts, flyers or other campaign material. If an organiser asks to be removed, set `discover: no` on the lead the same day.
5. Personal marketing (an offer shown in someone's account on the site or in the app, and in-app notifications once they exist) goes only to people who opted in to marketing and confirmed legal age, and at most two such messages per person per week across all campaigns. Only the buyer sets opt-in, on the site or in the app. An opt-out is permanent unless the person opts in again themselves.
6. We send no e-mail to customers: no marketing, campaign or transactional e-mail. Do not write e-mail copy, and do not add an e-mail provider, key or tool; only the owner can change this. A customer's e-mail address in HubSpot only identifies the contact.
7. Never delete in HubSpot or Stripe. Refunds are prepared by an agent and confirmed by the owner in chat.
8. Every campaign link carries `?campaign=<campaign id>` so sales can be attributed.
9. Nightlife is for adults: state the minimum age, nothing that appeals to minors, nothing that encourages excess drinking or drugs.

## Saving work in sprints (git)

The whole folder is one git repository, branch `master` (renamed from `main` on 2026-12-05, here and on GitHub). This local folder is the working copy and always stays: never delete it, and never replace local work with what is on the remote. A private copy is on GitHub (remote `origin`, https://github.com/abstractumx/neopas, owner's decision 2026-12-05). Commit locally; push with `git push origin master` only when the owner asks, never to another remote, and never make the repository public. Every piece of work is a sprint.

1. **Sprint number**: at the start, one more than the highest `Sprint-NN` in the history (`git log --format=%s | grep -oE '^Sprint-[0-9]+' | sort -t- -k2 -n | tail -1`). Two digits, e.g. `Sprint-07`.
2. **Checkpoint every 100 lines**: while working, commit every 100 changed lines (insertions + deletions in this sprint's files since the last commit, per `git diff --shortstat -- <paths>`; run `git add -N <new files>` first so new files count). Message: `Sprint-NN-short-description-part-N`, e.g. `Sprint-07-stripe-paymentsheet-part-1`.
3. **End of sprint**: when the work is done and checked (`cd website && npm test` for the site, a build for the app), a last commit `Sprint-NN-short-description`. Checkpoints do not replace it.
4. **Stage only this sprint's files**: `git add <paths>`, never `git add -A` or `git add .`. Another session may be editing other files.
5. **Never commit secrets or customer data.** `.gitignore` keeps out `.env*` (except `.env.example`), `.claude/settings.local.json`, key, certificate and credentials files wherever they are saved (`*.p8`, `*.p12`, `*.pem`, `*.key`, `*.mobileprovision`, `client_secret*.json`, `.npmrc` and the like), `website/.pglite/`, `.vercel/`, `logs/*.jsonl`, `reports/*.html` and `_recovered/`. If `git status` shows a key, a database or a customer list anyway, stop and tell the owner; do not commit it.
6. Do not rewrite history (`reset --hard`, `rebase`, `push --force`, amending a commit already made) unless the owner asks.
7. **Keep this handbook current**: when a sprint changes something this file describes (a tool, command, skill, agent, folder, rule, or a line of "Where we are"), update `CLAUDE.md` in the same sprint, with the new date on "Where we are". A sprint that builds, finishes or blocks something on the development board also updates `development/board.yml` (then `python3 tools/devboard.py check`).

## What HubSpot Free does not do (so we do it differently)

- No workflows: `/run-due`, run daily, syncs payments and lists the social posts and other campaign steps the briefs schedule for today.
- No social publishing API: posts are written to `campaigns/<id>/social/` and posted by hand.
- 1,000 contacts and 10 custom properties: the site database keeps every buyer; check `hs.py doctor` before imports.
- Reports use sales, attributed by the `?campaign=<id>` on every link; the reach of social posts and flyers is not measured by our tools.

## Commands

`/scout-events [focus]` · `/pitch-leads [lead]` · `/refresh-events` · `/enrich-catalogue` · `/doctor` · `/stripe-setup` · `/setup-brand` · `/onboard-club <venue>` · `/launch-event <event-slug>` · `/campaign <what>` · `/run-due` · `/weekly-report` · `/geo-heatmap [club|event|hubspot]` · `/devboard [what changed]` · `/release <app|site>`

Daily: `/run-due`. Weekly: `/refresh-events`, `/enrich-catalogue`, `/weekly-report`. After a sprint that changes the site, the app or the tools: `/devboard`.

## Skills

`event-scouting` (finding and recording leads), `festival-fit` (which events to pursue or push, from sales data), `audience-engagement` (writing social posts, event pages and offers that sell without misleading), `retention-offers` (bringing past buyers back: segments, perks before discounts, personal coupons within our commission, shown in their account), `event-flyers` (flyers and posters: required facts, formats, the render loop), `canvas-design` (Anthropic's public skill for original visual design, with free fonts), `development-flow` (how development runs: board, sprint, review, checks, release, and the report every development agent ends with). In `.claude/skills/`.

## Staff

Agency: event-scout, partnerships, catalogue-curator, marketing-director, crm-manager, copywriter, loyalty-manager, flyer-designer, sales-ops, analyst, compliance-guard.

Development team: project-manager (keeps the board), web-dev (site), ios-dev (app), code-reviewer, security-reviewer, qa-tester, release-manager. They follow the `development-flow` skill; nobody reviews their own work, and only the owner uploads, deploys, pushes or switches Stripe to live.

Definitions in `.claude/agents/`.
