---
name: verify
description: Prove that a change works by using it, not only by its unit tests. Use before you call any change done, commit it, mark a pull request ready or tell someone it's fixed; also when asked to check, try out, test end to end or take screenshots.
---

# Verify

Tests say the code does what you wrote. This says it does what was asked. Do it after the last edit, on the thing itself.

1. **Say what would prove it**, in one line, before you run anything. Take it from the request, not from your diff.
2. **Start Pitline on demo data:** two garages (`hartley-road` on Pro with MOT on, `demo-b` on Essentials with MOT off), their
   staff and their customers. It needs Docker and no accounts or keys. Once per checkout:

   ```bash
   pnpm install
   pnpm exec supabase start -x studio,imgproxy,vector,logflare,edge-runtime,supavisor,realtime,postgres-meta
   cp .env.example .env.local    # only if there is none: it would overwrite your own settings
   set -a; eval "$(pnpm exec supabase status -o env 2>/dev/null)"; set +a
   printf '%s\n' "NEXT_PUBLIC_SUPABASE_URL=$API_URL" "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$PUBLISHABLE_KEY" \
     "SUPABASE_SECRET_KEY=$SECRET_KEY" "VEHICLE_LOOKUP_PROVIDER=mock" >> .env.local
   SEED_RELAX_MFA=1 pnpm db:seed
   ```

   Then, in the background, `env -u RESEND_API_KEY pnpm dev`. Texts, bookings' emails and payments go to mocks, but enquiry and
   invoice email uses Resend directly, so never start it with that key. `SEED_RELAX_MFA=1` lets the demo owners sign in without
   a code, on this machine only. On another port, add `DEV_TENANT_ROOT_DOMAIN=localhost:<port>` to `.env.local`, or the
   garages' addresses answer 404. SOB Autofix's local database has the same name and ports: stop that one first.
3. **Use the part you changed.** `look.cjs` opens pages, saves a picture of each in `output/look/`, and fails on an error page,
   an error in the console, a missing file or a page that scrolls sideways. It starts at a phone's width; add `--wide` for a
   desktop. It needs Chromium: `pnpm exec playwright install chromium` where there is none.

   | You changed | Do this |
   | --- | --- |
   | The marketing pages or sign-up | `node .claude/skills/verify/look.cjs / /contact /signup` |
   | The booking pages | `node .claude/skills/verify/look.cjs hartley-road/ demo-b/`. Then book in a browser at `http://hartley-road.localhost:3000/` with registration `AB12 CDE`, all five steps, and find it under `/app/bookings`. At `demo-b`, go as far as the services: MOT must not be mentioned |
   | The garage admin | `… look.cjs /app /app/diary --as owner@hartley-road.example --wide`, then as `technician@hartley-road.example` and `owner@demo-b.example`: a technician can do less, and Essentials shows Pro parts locked |
   | Who sees what | `pnpm exec vitest run --config vitest.integration.config.ts tests/integration/tenancy.test.ts`, in the shell that has the settings of step 2, and the same page as the other garage's owner |
   | Booking rules or times | `pnpm exec vitest run --config vitest.integration.config.ts tests/integration/booking-concurrency.test.ts` in the same shell (100 bookings at once on 3 bays), and one booking of your own |
   | An email | `pnpm email:preview`, then open its page in `.email-previews/` |
   | A migration | on the demo data: `pnpm exec supabase migration up --local`. On an empty database: `pnpm exec supabase db reset --local --no-seed`, then the seed twice. Both times `pnpm exec supabase test db --local supabase/tests/database` |
   | A click, a sign-in, a journey | write it as a Playwright spec in `tests/e2e`, so the check stays. Those run on a production build: in the same shell, `NEXT_PUBLIC_SUPABASE_URL=$API_URL NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$PUBLISHABLE_KEY SUPABASE_SECRET_KEY=$SECRET_KEY pnpm build`, then `pnpm test:e2e:smoke` or the journey's own script. `PLAYWRIGHT_CHROMIUM_EXECUTABLE` names a Chromium that is already installed |
   | The voice service | `cd services/voice && pnpm install && pnpm verify`; a real call needs the live service |
   | The super admin | below |
   | A workflow | a pull request that touches it runs it; read the job's log to the end, not its tick |

   After a reset, wait a few seconds before the seed (it stops with "schema cache" when the database is not back yet), and
   delete `output/look/session-*.json`: those sign-ins are gone.

   **The super admin** (`superadmin/`), on the same demo data:

   ```bash
   docker exec supabase_db_sobautofix-local-tests psql -U postgres -c "alter role autofix_superadmin with login password 'local-only'"
   cd superadmin && uv venv --python 3.12 .venv && . .venv/bin/activate && uv pip install -r requirements.txt -r requirements-dev.txt
   grep -vE '^(DATABASE_URL|AUTOFIX_DATABASE_URL|OTP_REQUIRED_FOR_SUPERADMIN)=' .env.example > .env
   printf '%s\n' "AUTOFIX_DATABASE_URL=postgres://autofix_superadmin:local-only@127.0.0.1:54322/postgres" "OTP_REQUIRED_FOR_SUPERADMIN=False" >> .env
   bin/tailwind.sh && python manage.py migrate
   BOOTSTRAP_ADMIN_PASSWORD='<12 characters or more>' python manage.py create_superadmin --email you@example.test
   python manage.py runserver    # http://localhost:8000
   ```

   and `pytest` in the same folder.
4. **Try to break it once:** the empty case, a very long name, a slow or failed request, another role, the other garage, midnight
   and the days the clocks change, a second click.
5. **Compare with step 1.** Look at the picture or the output yourself, beside its screen in `design/screenshots/`. A clean exit
   isn't proof, and neither is a page you didn't open.
6. **If it's wrong,** fix it and start again at step 3. When you are done: stop the server, then
   `pnpm exec supabase stop --no-backup`.

Write in the pull request what you ran and what you saw, and name what you couldn't check here and who can: real texts, calls,
payments, vehicle data and custom domains need the live keys. Never check on live data or with a live key.
