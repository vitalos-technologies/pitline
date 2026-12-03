---
pulse: status/1
project: pitline
name: Pitline
repo: vitalos-technologies/pitline
visibility: public
stage: Built – activation pending
health: red
progress: 85
updated: 2026-12-03
updated_by: session_014KmrfhTmKgcsoNfVSaXezp (engineering)
---

# Pitline: status

## Summary
Pitline (formerly Autofix, forked from SOB Autofix) is Vitalos's multi-tenant garage booking platform: phone-first booking pages on a garage's own domain, a garage admin with diary, MOT and service reminders and missed-call text-back, and an AI voice front desk. Build phases 1-3 and 5 are done and green; Gate 4 is the first garage live on its own domain. Health red since 3 Dec 2026: pitline.co.uk is down (hosting account blocked for billing) and the voice desk deploy is paused; the open product decisions were settled on 3 Dec (DECISIONS D30).

## Now
- Production is down pending a hosting billing fix; no redeploys until then
- Product decisions recorded (D30); billing go-live prepared, waiting on the live key

## Next
- Take the first garage live on its own domain (Gate 4)
- Retire the Next.js /admin in favour of the Django super admin when ready
- Other follow-ups: tracked privately on Pulse.

## Needs Temitope
- Tracked privately on Pulse (this repository is public).

## Blockers
- Tracked privately on Pulse (this repository is public).

## Links
- Website: https://pitline.co.uk
