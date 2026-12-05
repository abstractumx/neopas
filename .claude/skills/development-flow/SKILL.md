---
name: development-flow
description: How development of the site, the app and the tools runs at NEOPAS: from an idea on the board to a reviewed sprint and a release, who does which step, the report every development agent ends with, and how the board reaches the owner's Development page. Use when building, reviewing, testing, planning or releasing anything, and when updating the board.
---
# Development flow

Goal: the owner can open one page (`/development` on the website, owner only) and see what is being built, what is next, what waits on them, what was released, and how the system works. That page shows `development/board.yml` and `development/system.yml`, plus what git says. It is never shown in the iPhone app.

## The steps

| Step | Who | What comes out |
|---|---|---|
| 1. On the board | project-manager | A roadmap item (`D-nn`) with its area, size and what it depends on. Something only the owner can do is a `DEP-n` under `waiting_on_owner`, with plain steps. |
| 2. Pick | project-manager | `next_up`: at most three, the ones that unblock the most. |
| 3. Build | web-dev (site), ios-dev (app), the session itself (tools, handbook) | A sprint in git (`Sprint-NN-title`, checkpoints every 100 lines), with tests for what is new. |
| 4. Review | code-reviewer; security-reviewer too when the change touches accounts, payments, the webhook, the scanner, admin or owner pages, uploads or secrets | Findings with file and line, and a verdict. |
| 5. Check | qa-tester | The site's type-check, tests and build; the app's builds and walk-through; a look at what changed. |
| 6. Close | the session that ran the sprint | The end-of-sprint commit. The handbook, the READMEs and the board change in the same sprint. |
| 7. Release | release-manager prepares, the owner uploads or deploys | An entry under `releases`. |
| 8. Publish the board | project-manager, or `/devboard` | `python3 tools/devboard.py publish`. |

A small change by a session working alone may skip steps 4 and 5 as separate agents, but not their content: it still reads its own diff critically, runs the checks of step 5 and says in its report which were run.

## The board

`development/board.yml` has: `status`, `next_up`, `roadmap`, `waiting_on_owner`, `milestones`, `releases`, `issues`, `decisions`. `development/system.yml` has the parts of the system, the flows and which team each agent is on.

- One writer: project-manager, or a session working alone at the end of its own sprint. Other agents report `Board:` lines (below) instead of editing the file.
- Ids are never changed or reused. A new item takes the next free number.
- Facts only, with the date when a fact can go stale ("did not answer on 2026-12-05"). Done means a commit, a test or a command shows it.
- An item that cannot start is `blocked` and its `depends_on` says by what. If the blocker is the owner's, it is a `DEP-n`.
- A decision the owner takes in chat goes under `decisions` with its date, in the owner's sense, not rephrased into something wider.
- After every change: `python3 tools/devboard.py check`.

## The report of a development agent

Every agent of the development team ends with:

```
What was done: <one or two sentences>
Files: <the paths changed>
Checks: <each check run and its result; what was not run and why>
Open: <what is unfinished, unsure or left for someone else; "nothing" if so>
Board:
  <id or "new"> · <status or what to add> · <evidence: commit, test, file:line or command>
```

`Board: no change` when the board is not touched. Examples: `D-07 · done · Sprint-18-marketing-opt-in, tests/consent.test.ts`; `new issue · medium · site · /scan accepts an expired cookie (backend/services/scan.ts:41)`; `DEP-1 · done · pay.py setup shows step 2 green`.

## Releases

- The app's version is in the Xcode project; `tools/devboard.py check` complains when the newest iPhone app entry under `releases` says something else.
- A build number is never reused once uploaded to Apple.
- The site's release is the commit that is deployed. After a deploy, publish the catalogue and the board to the live site.
- Only the owner uploads, deploys, pushes to GitHub and switches Stripe to live.

## What never happens here

- The Development page or its data in the iPhone app or under `/api/v1`.
- A check weakened to make a test pass, or a test changed to match a bug.
- Secrets in the board, in reports or in git; `.env` files read or printed.
- An agent marking its own work reviewed.
