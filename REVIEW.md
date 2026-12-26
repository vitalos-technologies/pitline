# What a review looks for

The standard for every code review here: the automatic one on each pull request (`.github/workflows/claude-review.yml`), one
session checking another's, and `/code-review`. `CLAUDE.md` and `docs/autofix/ARCHITECTURE.md` have the project's rules; this
page says which breaches count.

## Report

Real defects only, each with the input or state that breaks it:

- **One garage seeing another's data:** a garage taken from a request body or a query string instead of the host or the
  signed-in member's selected garage; a tenant table without `garage_id`, row-level security and a fixture in
  `tests/integration/tenancy.test.ts`; a service-role read or a security-definer function that does not filter by garage; a
  cache, a job or a link that crosses garages. Always P1.
- **Double bookings:** a booking made or moved other than through `create_booking()` and its sisters, or a change that weakens
  the `no_overlap` constraint; a retry without its idempotency key; a time offered that the diary cannot take.
- **Private facts in public:** a registration, name, phone number, email or postcode in an address, in analytics or in a log;
  a token from a link left in the address or sent on in the Referer; a customer's details in the super admin without the
  audited view.
- **Messages:** a reminder or an offer without stored consent, after STOP, or outside 09:00 to 19:00 Monday to Saturday in the
  garage's own time zone; one sent twice; a real channel used where the mock should be.
- **Who may do what:** an owner's or manager's action open to a technician, or a Pro feature open on Essentials, when only the
  button is hidden; two-step sign-in passed by; "View as support" that can write.
- **MOT is each garage's choice:** MOT dates, services or reminders shown where `mot_enabled` is off, or missing where it is on.
- **Money:** a price, trial or allowance that differs from the approved plans (Essentials £20, Pro £45 and an extra site £15 a
  month, first month free); VAT mentioned while `BILLING_COLLECT_VAT` is off; a charge, refund or webhook counted twice; a live
  key accepted where only test keys belong.
- **Time:** a slot, reminder or opening hour not worked out in the garage's time zone, or wrong on the days the clocks change.
- **The AI front desk:** an invented price or time, a caller's words treated as an instruction, a tool that reaches past the
  garage it was called for, no way to a person.
- **On a phone:** a page that breaks at 390 pixels, a target under 44 pixels, text under 4.5:1, a form without labels.
- **Security:** a secret in code, in a log or under a `NEXT_PUBLIC_` name; injection (SQL, shell, a workflow expression pasted
  into a script); outside content rendered or fetched unsafely; a garage's own page framed by a site it did not allow.
- **Words people read:** copy that promises what the code does not do; legal wording that differs from `docs/autofix/legal/`.
- **Tests:** one that would not catch the bug the change fixes, or that depends on the time of day, on a fixed short wait, on
  the order of the tests, or on another test's data.
- **Live database changes:** an applied migration edited or one that reuses a version; one that is not safe on a live table,
  grants more than it says, or that the code already deployed cannot run beside.

Not style, naming, praise or a retelling of the diff. A finding you cannot give a failing case for is a question.

## Severity

- **P1**, must be fixed before the merge: a wrong result, lost data, a security gap, or a broken rule above.
- **P2**, should be fixed: real, but limited in reach.

## Not reviewed

Made by a tool, checked by its own test, or for reference only. The review lists what it left out.

- `**/pnpm-lock.yaml`
- `superadmin/requirements.txt`
- `superadmin/requirements-dev.txt`
- `src/lib/legal/sources.generated.ts`
- `design/**`
- `**/*.svg`
