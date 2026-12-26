---
name: weekly-care
description: One part of this project's weekly upkeep, done alone and kept small - flaky-tests, security, speed, unused-code, documents or odd-inputs. The scheduled tasks use it; use it too when asked to do one of these by hand.
---

# Weekly care

You do one topic, the one named in the request. Start from the Monday report: the open issue labelled `weekly-care`
(`gh api "repos/{owner}/{repo}/issues?labels=weekly-care&state=open"`). If there is none, or it is more than eight days old, make your own part: `python3 scripts/weekly_care.py tests` (or `security`, `dead-code`, `speed`).

**Anyone can read this repository,** its issues, pull requests, logs and `.pulse/`. No customer's details, no spend, and
nothing about an open weakness goes there.

## For every topic

1. **Nothing to do is a good result.** Say so in one line on that issue and stop. Don't go looking for other work.
2. **Check nobody is on it:** the open pull requests that touch the same files.
3. **One small draft pull request,** from a branch `claude/weekly-<topic>-<date>`, under about 300 changed lines. Take the
   worst one or two things, finish them, and list the rest.
4. **Fix the cause.** Never skip, repeat, loosen or delete a test to get green, never lower a limit, never
   silence a finding in the code.
5. **Prove it** with the `verify` skill, and say what you ran and saw in the pull request.
6. **Ask for a review once,** with the label `review` on the draft. Fix what it gets right.
7. **Stay out of production:** don't merge, mark ready, deploy, start a workflow that runs production, or call the live
   database or a provider. Use sample data. No helper agents.
8. **Leave one comment** on the report's issue, under 100 words: what you looked at, the pull request, what you left and
   why. Someone else checks it before it is merged.

## flaky-tests (Monday)

Take a test from the report that has no cause yet. Read both logs of the commit, the red one and the green one
(`gh api repos/{owner}/{repo}/actions/jobs/<id>/logs`), and ask what differed: the hour or the date,
another test's leftovers, tests running at the same time, the machine's network, a page that moves while it is clicked.
A red job here that names no test is usually the machine: our runners share one, so look for a port already taken, a runner that
was shut down or a slow start before you blame the code. Such a fault gets its fix in `scripts/ci/`, not in a test.
Make it fail here first: many repeats, that order, or that clock (`faketime`). If a visitor could meet the same fault, fix
the page; otherwise the test. A longer limit is a fix only when the log shows the work simply took that long.

## security (Tuesday)

The issue only has counts, because it is public. Make the list yourself: `python3 scripts/weekly_care.py security`. For each new
finding: who can reach it, and with what?

- **Not a fault:** it goes into `scripts/weekly_care.json` with its reason and the date.
- **A real hole:** tell the owner in this session, saying what is at risk, and stop there until they answer. Nothing about it
  goes in an issue, a branch, a commit, a pull request or `weekly_care.json`, not even that it exists: all of them are public
  the moment they are pushed, and merging is what closes the hole. A test in which the attack is refused goes with the fix.

Then the packages: any advisory whose fix is in the same major version, as a plain package update ("Update next to x.y.z"),
with `pnpm verify`, the browser tests, and for the other two parts `pnpm verify` in `services/voice` and `pytest` in `superadmin/`
(its two `requirements*.txt` are made by `uv pip compile`: `superadmin/README.md`). The report counts what runs in production;
`npx pnpm@10.12.1 audit` adds the tools.

## speed (Wednesday)

Even week number: the slowest page over the target; if all are within it, the garages' booking page, measured on your own machine
with `pnpm test:lighthouse`. Odd: the job that keeps pull requests waiting longest (`browser-tests`), but not the wait for a
machine, which is the owner's to change. One change, measured with the same tool before and after, three runs
each. If the difference is within the noise, throw it away and say so.

## unused-code (Thursday)

For each name in the report, look for it as text too (`git grep`): Django templates and settings, SQL, workflow files and
`vercel.json` use names a tool can't see. Remove the code with its tests and its lines in the documents. If the report is quiet,
one file from the longer list: the exports nothing imports (`npx knip@5 --include exports`, with the three settings its command
has in `scripts/weekly_care.json`), most of which only need the word `export` taken off.

## documents (Friday)

Take the three pages whose code changed most since they were last edited (`git log`): `docs/autofix/ARCHITECTURE.md` first (one
section at a time), then `LAUNCH.md`, `INFRA.md` and `superadmin/README.md`. Read the code they describe and follow their steps.
Correct what is wrong. `src/lib/legal/sources.generated.ts` is made from `docs/autofix/legal/` by `scripts/sync-legal-copy.mjs`;
that wording is approved, so a change to it goes to the owner first.

## odd-inputs (Saturday)

One area a week, in turn: public addresses and their query strings (a garage's pages, `/r/`, `/manage`, `/pay`, `/unsubscribe`),
the host name itself, the five booking steps, the agent API (`docs/autofix/agent-api.yaml`), what Twilio, Stripe, Resend and
Cloudflare send in, the customer import and what people upload. Send it what nobody planned for: empty, very long, the wrong type,
missing and repeated fields, other alphabets, other time zones, midnight, the days the clocks change, huge and negative numbers,
the other garage's ids, thousands of variations from a fixed seed, for a few minutes at most and only on your own machine. For
each crash or wrong answer: the smallest input that causes it, the fix, and an ordinary test with it. One that opens Pitline to an
attacker, or one garage to another, is a hole: do as under security.
