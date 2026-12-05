---
description: Check every connection and say what is still missing
---
Run `python3 tools/hs.py doctor` and `python3 tools/pay.py doctor`, check which variables in `.env.example` are named in the errors as missing (do not read `.env`), check that `config/guardrails.yml` sets a minimum age (`minimum_age`, or `email.minimum_age` until the owner moves it), and list venues without Stripe onboarding or agreement. Print a short checklist: done / missing, and for each missing item who has to do what. E-mail is not part of the setup (CLAUDE.md rule 6): never list an e-mail key, sender, postal address or test list as missing.
