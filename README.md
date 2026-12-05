# NEOPAS

A ticket shop for clubs and festivals, in three parts. Each part has its own folder and its own README.

| Part | Folder | What it is |
|---|---|---|
| **Website** | [website/](website/) | The shop on the web and the server behind everything: pages, payments, accounts, tickets, passes, the door scanner, and the API the iPhone app talks to. |
| **iPhone app** | [iphone-app/](iphone-app/) | The native app. It has no server of its own: it shows and sells what the website's API gives it. |
| **Agency** | `tools/` `knowledge/` `config/` `campaigns/` `reports/` `logs/` `Business Contact/` `investors/` | The marketing agency run by agents: venues and events on file, HubSpot, campaigns (social posts, flyers, event pages; no e-mail), Stripe set-up, reports. Rules in [CLAUDE.md](CLAUDE.md). |
| **Development** | [development/](development/) | The development board and the map of the system: what is being built, what is next, what waits on the owner, the releases, and how the parts fit. Shown on the owner-only page `/development` of the website, never in the app. |

How they connect: `knowledge/` holds the venues, events and prices → `tools/pay.py publish` sends them to
the **website** → the **iPhone app** reads them from the website. Money goes through Stripe; contacts
live in HubSpot.

## Website

```
website/
  app/         the pages and addresses of the site (the folder name is required by the framework;
               it is not the iPhone app)
  frontend/    what the visitor sees: components by subject (account, events, checkout, passes, map,
               door, layout), styles, texts
  backend/     the rules: services (checkout, tickets, passes, accounts…), connections to Stripe,
               HubSpot, Apple and Google sign-in, the database access
  shared/      the shapes both sides agree on (contract.ts lists every API address)
  database/    table definitions (migrations), SCHEMA.md, sample data
  tests/       automated checks
  docs/        the API in prose
```

## iPhone app

```
iphone-app/
  Neopas.xcodeproj   open this in Xcode
  Neopas/
    App/             the entry point and the five tabs
    Features/        one folder per tab: Events, Map, Passes, Tickets, Account
    Core/            Networking (API client, data shapes), Session (who is signed in),
                     Storage (tickets saved on the phone), Payments (Apple Pay)
    DesignSystem/    shared buttons, notices, formats
    Resources/       icon and colours
  NeopasUITests/     automated walk-through of the app
  Config/            settings and permissions of the build
```

## Agency

```
tools/        the only way agents touch HubSpot and Stripe; also flyers, maps and lead scores
knowledge/    venues, events, prices, brand voice (the source of truth)
config/       limits (owner only) and state
campaigns/    briefs, social posts, flyers, offers and results, one folder per campaign
reports/      weekly reports and buyer maps
logs/         every action sent to an outside system
Business Contact/   business-contacts.txt: the addresses of the listed festivals and clubs, for the
                    owner's commercial proposals (a copy of what knowledge/ holds)
investors/    the presentation for investors, in Italian: NEOPAS-presentazione-investitori.pdf (10 A4
              pages), its source (presentazione.html, presentazione.css, img/) and build.sh, which
              prints it with Chrome
```

## Development

```
development/
  board.yml     the board: status, next up, roadmap, what waits on the owner, milestones, releases,
                known issues, decisions
  system.yml    the parts of the system, what each talks to, the main flows, the two teams of agents
```

`python3 tools/devboard.py check` looks for mistakes in the two files, `show` prints the board in the
terminal, and `publish` sends it (with the sprints from git) to the website, where the owner reads it at
`/development` behind a passphrase. The development team (project-manager, web-dev, ios-dev,
code-reviewer, security-reviewer, qa-tester, release-manager) follows `.claude/skills/development-flow/`.

These stay at the top level on purpose: the protections on `.env` and `config/guardrails.yml`, and the
list of commands agents may run, are tied to these paths.
