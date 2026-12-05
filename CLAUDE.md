# Agency handbook

This folder is a marketing agency and ticket shop run by agents. We resell tickets for clubs and festivals owned by others and keep a commission. HubSpot is the CRM, Stripe Connect takes the money and pays the venues, the website in `website/` sells the tickets, and the iPhone app in `iphone-app/` sells them from the phone through the website's API. `README.md` has the map of the folders.

## How the pieces fit

| Thing | Where it lives | Tool |
|---|---|---|
| Venues, events, prices, capacities | `knowledge/clubs/`, `knowledge/events/` (the only source of truth) | edited by the owner; `tools/pay.py publish` pushes them to the site |
| Brand voice, audience | `knowledge/brand-voice.md`, `knowledge/audience.md` | `/setup-brand` |
| Contacts, consent, segments, deals | HubSpot (Free plan) | `tools/hs.py` |
| Venue payout accounts, promo codes, payments | Stripe (guided setup: `/stripe-setup`) | `tools/pay.py` |
| Stripe sales into HubSpot | | `tools/sync_payments.py` |
| Where buyers are | `reports/geo-*.html` | `tools/geo_heatmap.py` |
| Candidate events not yet signed (never published) | `knowledge/leads/`, ranking weights in `config/scout.yml` | `tools/scout.py` |
| Campaign briefs, copy, results | `campaigns/<id>/` | |
| Social posts | `campaigns/<id>/social/` | written by agents, posted by hand by the owner |
| Flyers and posters (print and social) | `campaigns/<id>/flyers/` | `tools/flyer.py` |
| Loyalty offers for past buyers (shown in their account on the site and in the app, never by e-mail) | `campaigns/<id>/offers.md` | personal coupons and account offers: not yet (site support pending) |
| Every write to an outside system | `logs/actions.jsonl` | written by the tools |
| Limits | `config/guardrails.yml` | owner only |

Run tools from the folder root: `python3 tools/<tool>.py --help`. `/doctor` shows what is connected and what is missing.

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

The whole folder is one local git repository, branch `main`, with no remote: commit locally, never push. Every piece of work is a sprint.

1. **Sprint number**: at the start, one more than the highest `Sprint-NN` in the history (`git log --format=%s | grep -oE '^Sprint-[0-9]+' | sort -t- -k2 -n | tail -1`). Two digits, e.g. `Sprint-07`.
2. **Checkpoint every 100 lines**: while working, commit every 100 changed lines (insertions + deletions in this sprint's files since the last commit, per `git diff --shortstat -- <paths>`; run `git add -N <new files>` first so new files count). Message: `Sprint-NN-short-description-part-N`, e.g. `Sprint-07-stripe-paymentsheet-part-1`.
3. **End of sprint**: when the work is done and checked (`cd website && npm test` for the site, a build for the app), a last commit `Sprint-NN-short-description`. Checkpoints do not replace it.
4. **Stage only this sprint's files**: `git add <paths>`, never `git add -A` or `git add .`. Another session may be editing other files.
5. **Never commit secrets or customer data.** `.gitignore` keeps out `.env*` (except `.env.example`), `website/.pglite/`, `logs/*.jsonl`, `reports/*.html` and `_recovered/`. If `git status` shows a key, a database or a customer list anyway, stop and tell the owner; do not commit it.
6. Do not rewrite history (`reset --hard`, `rebase`, `push --force`, amending a commit already made) unless the owner asks.

## What HubSpot Free does not do (so we do it differently)

- No workflows: `/run-due`, run daily, syncs payments and lists the social posts and other campaign steps the briefs schedule for today.
- No social publishing API: posts are written to `campaigns/<id>/social/` and posted by hand.
- 1,000 contacts and 10 custom properties: the site database keeps every buyer; check `hs.py doctor` before imports.
- Reports use sales, attributed by the `?campaign=<id>` on every link; the reach of social posts and flyers is not measured by our tools.

## Commands

`/scout-events [focus]` · `/pitch-leads [lead]` · `/enrich-catalogue` · `/doctor` · `/stripe-setup` · `/setup-brand` · `/onboard-club <venue>` · `/launch-event <event-slug>` · `/campaign <what>` · `/run-due` · `/weekly-report` · `/geo-heatmap [club|event|hubspot]`

## Skills

`event-scouting` (finding and recording leads), `festival-fit` (which events to pursue or push, from sales data), `audience-engagement` (writing social posts, event pages and offers that sell without misleading), `retention-offers` (bringing past buyers back: segments, perks before discounts, personal coupons within our commission, shown in their account), `event-flyers` (flyers and posters: required facts, formats, the render loop), `canvas-design` (Anthropic's public skill for original visual design, with free fonts). In `.claude/skills/`.

## Staff

event-scout, partnerships, catalogue-curator, marketing-director, crm-manager, copywriter, loyalty-manager, flyer-designer, sales-ops, web-dev, analyst, compliance-guard (definitions in `.claude/agents/`).
