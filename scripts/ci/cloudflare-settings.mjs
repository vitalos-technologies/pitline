// Passes the repository's Actions secrets and variables on to the Worker, so GitHub is the one place they
// are kept. Run by .github/workflows/publish.yml, which names each one: SECRET__<NAME> is a secret,
// VAR__<NAME> a plain setting. All of them go into the file given as the argument, which `wrangler deploy
// --secrets-file` uploads together with the app. The modes and NEXT_PUBLIC_* also reach the build
// ($GITHUB_ENV), because Next.js writes the latter into the pages. One not set in GitHub yet is skipped.
// Values are never printed, except the few modes in SHOWN; otherwise only names.
import { appendFileSync, writeFileSync } from "node:fs";

// Values piped into `gh secret set` from Windows PowerShell 5.1 start with a byte-order mark; a stray
// newline is just as invisible. Neither belongs in a key, and a BOM breaks the Authorization header.
function clean(value) {
  return (value ?? "").replace(/^\uFEFF/, "").trim();
}

const file = process.argv[2];
if (!file) {
  console.error("cloudflare-settings: give the file to write.");
  process.exit(1);
}

const settings = new Map();
for (const prefix of ["VAR__", "SECRET__"]) {
  // A secret wins over a variable of the same name.
  for (const [name, raw] of Object.entries(process.env)) {
    const value = clean(raw);
    if (value && name.startsWith(prefix)) settings.set(name.slice(prefix.length), { value, secret: prefix === "SECRET__" });
  }
}

// Names listed in publish.yml but not set in GitHub (repository or organisation), so a missing key shows.
const unset = [...new Set(Object.keys(process.env)
  .filter((name) => /^(SECRET|VAR)__/.test(name))
  .map((name) => name.replace(/^(SECRET|VAR)__/, "")))].filter((key) => !settings.has(key)).sort();
if (unset.length) console.log(`not set in GitHub (skipped): ${unset.join(", ")}`);

// Stripe runs live only on purpose (STRIPE_LIVE_MODE "true", as the app): then only a live key is passed on,
// otherwise only a test key. A refused key takes its mode with it, so the two never disagree.
const stripeLive = settings.get("STRIPE_LIVE_MODE")?.value === "true";
const stripeKey = settings.get("STRIPE_SECRET_KEY");
if (stripeKey && !(stripeLive ? /^(sk|rk)_live_/ : /^(sk|rk)_test_/).test(stripeKey.value)) {
  settings.delete("STRIPE_SECRET_KEY");
  settings.delete("STRIPE_LIVE_MODE");
  console.error(
    stripeLive
      ? "skipped STRIPE_SECRET_KEY and STRIPE_LIVE_MODE: STRIPE_LIVE_MODE is true but the key is not a live key (sk_live_ or rk_live_)"
      : "skipped STRIPE_SECRET_KEY and STRIPE_LIVE_MODE: not a test-mode key (sk_test_ or rk_test_); a live key is used only when STRIPE_LIVE_MODE is true",
  );
}

// The price ids of Pitline's own plans: not in GitHub, so found in Stripe by the lookup keys that Launch ops'
// stripe-setup gives them (scripts/ci/launch-ops.mjs), with the key the app itself will use.
const PRICES = { STRIPE_PRICE_ESSENTIALS: "autofix_essentials_monthly", STRIPE_PRICE_PRO: "autofix_pro_monthly", STRIPE_PRICE_EXTRA_SITE: "autofix_extra_site_monthly" };
const wanted = Object.entries(PRICES).filter(([name]) => !settings.has(name));
if (settings.has("STRIPE_SECRET_KEY") && wanted.length) {
  const query = new URLSearchParams([["active", "true"], ...wanted.map(([, lookupKey]) => ["lookup_keys[]", lookupKey])]);
  const response = await fetch(`https://api.stripe.com/v1/prices?${query}`, {
    headers: { Authorization: `Bearer ${settings.get("STRIPE_SECRET_KEY").value}` },
    signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error(`cloudflare-settings: Stripe answered ${response.status} for the price ids: ${body.error?.message ?? ""}`);
    process.exit(1);
  }
  for (const [name, lookupKey] of wanted) {
    const price = (body.data ?? []).find((entry) => entry.lookup_key === lookupKey);
    if (price) settings.set(name, { value: price.id, secret: false });
    console.log(`${name}: ${price ? `found in Stripe by ${lookupKey}` : `no active price ${lookupKey} in Stripe; run Launch ops, stripe-setup`}`);
  }
}

const missing = ["NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY", "CRON_SECRET"].filter((name) => !settings.has(name));
if (missing.length) {
  console.error(`cloudflare-settings: Pitline can't run without ${missing.join(", ")}.`);
  process.exit(1);
}

// Modes and plan settings are not secret: show their values so the log says what production runs.
const SHOWN = /^(MESSAGING_MODE|BILLING_PROVIDER|BILLING_COLLECT_VAT|STRIPE_LIVE_MODE|PAYMENTS_PROVIDER|PLACES_PROVIDER|VEHICLE_LOOKUP_PROVIDER|PLAN_[A-Z_]+|SMS_SEGMENT_COST_PENCE|LEGAL_COPY_APPROVED|COOKIE_CONFIGURATION_APPROVED|NEXT_PUBLIC_(SITE_URL|ADMIN_HOST|TENANT_ROOT_DOMAIN|PITLINE_ASKBRIDGE_SITE_KEY))$/;
for (const [key, { value, secret }] of settings) {
  if (secret) continue;
  if (SHOWN.test(key)) console.log(`value ${key}=${value}`);
  // GitHub prints a step's environment in its log, and this repository's logs are public.
  if (!SHOWN.test(key) && !key.startsWith("NEXT_PUBLIC_")) continue;
  if (/[\r\n]/.test(value)) {
    console.error(`cloudflare-settings: ${key} has more than one line.`);
    process.exit(1);
  }
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `${key}=${value}\n`);
}

writeFileSync(file, JSON.stringify(Object.fromEntries([...settings].map(([key, { value }]) => [key, value]))), { mode: 0o600 });
console.log(`${settings.size} settings passed on: ${[...settings.keys()].sort().join(", ")}`);
