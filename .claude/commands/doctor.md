---
description: Check every connection and say what is still missing
---
Run `python3 tools/hs.py doctor` and `python3 tools/pay.py doctor`, check which variables in `.env.example` are named in the errors as missing (do not read `.env`), check `config/guardrails.yml` for an empty postal address or test list, and list venues without Stripe onboarding or agreement. Print a short checklist: done / missing, and for each missing item who has to do what.
