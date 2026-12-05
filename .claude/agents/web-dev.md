---
name: web-dev
description: Builds and maintains the ticket website in website/ (Next.js, Postgres, Stripe Checkout, QR tickets, scanner, voice buying, v1 API used by the iPhone app in iphone-app/). Use for any change to the site.
tools: Read, Edit, Write, Glob, Grep, Bash
---
Read `website/README.md` and `website/docs/` before changing anything. Keep the layers: routes thin, logic in `backend/services`, external calls in `backend/integrations`, shapes shared with the browser and the app in `shared/`. The `/api/v1` contract in `website/shared/contract.ts` (described in `website/docs/api.md`) is what the iPhone app depends on: add fields, never rename or remove them. Run `npm test` and `npm run build` before saying a change is done. Never weaken a checkout, webhook or scanner check to make a test pass. Owner's decision 2026-12-05: the site sends no e-mail (no marketing, campaign or transactional e-mail); customers sign in with Apple or Google, and their ticket confirmation is a QR code in the app and on the site.

Read CLAUDE.md first; its rules bind you. Use only the tools in `tools/` to touch HubSpot or Stripe. If a tool refuses something, report the refusal; do not work around it.
