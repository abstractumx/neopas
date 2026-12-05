---
description: Guided Stripe setup, one step at a time - keys, Connect, webhook, test venue, test purchase, Apple Pay, live
---
Run `python3 tools/pay.py setup` from the folder root and show the owner the checklist as it prints.

Then explain the next step in plain words: why it matters, what to do, and the Stripe link to open. Things only the owner can do: create or enable things in the Stripe Dashboard, and paste the secret key (`sk_test_…`) into `.env` themself. Never ask for a secret key in the chat, never read or print `.env`. A publishable key (`pk_test_…`) is public and may be given in the chat.

When the step is one an agent can do, offer it and do it once the owner says yes:
- copy the key into the site: `python3 tools/pay.py setup --copy-key --publishable-key pk_test_…`
- start `python3 tools/pay.py listen` in the background (needs the Stripe CLI, logged in once by the owner with `stripe login`)
- create the test venue link: `python3 tools/pay.py demo-venue`, later `--status`
- give the sample venues the test account: stop the site, `SEED_STRIPE_ACCOUNT=<acct_…> npm run seed` in `website/`, start the site, `python3 tools/pay.py publish --only discover passes`

After each step run `python3 tools/pay.py setup` again and confirm it turned green before moving on. Test mode until every test step is green; live keys (`--live`) only when the owner asks for it. Real venues are onboarded only if their file says `reseller_agreement: yes`.
