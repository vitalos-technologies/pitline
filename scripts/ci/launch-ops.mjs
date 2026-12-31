// Gate 4 launch steps (docs/autofix/LAUNCH.md), run from GitHub Actions with the repository's secrets and
// variables (.github/workflows/launch-ops.yml), so nobody pastes a key into a chat or a terminal.
//
//   LAUNCH_TASK   report | twilio-webhooks | twilio-number | twilio-buy-mobile | resend-domain | supabase-migrate | supabase-auth
//                 | stripe-setup
//   LAUNCH_APPLY  "true" to change anything; otherwise every task only reports what it would do.
//
// Prints names, statuses, hosts and public DNS records only: never a secret value. Phone numbers are
// shown by their last four digits.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { workerSecrets } from "./worker-secrets.mjs";

const TASKS = ["report", "twilio-webhooks", "twilio-number", "twilio-buy-mobile", "resend-domain", "supabase-migrate", "supabase-auth", "stripe-setup"];
// Cloudflare zone of vitalos.co.uk (docs/autofix/INFRA.md); CLOUDFLARE_ZONE_ID overrides it. The Resend sending
// domain is pitline.co.uk since D23, so set CLOUDFLARE_ZONE_ID to the pitline.co.uk zone for resend-domain.
const DEFAULT_ZONE_ID = "99115a2bb8d6630faff3cb8151e1f35c";
const MIGRATIONS_DIR = "supabase/migrations";
// One table or column each migration adds, read through PostgREST with the service key.
const MIGRATION_PROBES = [
  ["20261026000000", "enquiries?select=id"],
  ["20261026000100", "garage_members?select=garage_id"],
  ["20261027000100", "resources?select=id"],
  ["20261028000100", "agent_tokens?select=id"],
  ["20261028000200", "customer_imports?select=id"],
  ["20261028000300", "garage_agreements?select=id"],
  ["20261028000400", "garage_invites?select=id"],
  ["20261028000500", "platform_impersonations?select=id"],
  ["20261028001000", "reminder_rules?select=id"],
  ["20261028002000", "twilio_webhook_events?select=event_key"],
  ["20261028002100", "calls?select=dial_status"],
  ["20261028003000", "messages?select=read_at"],
  // 20261028004000 (superadmin_role) only adds a database role, which PostgREST can't see.
  ["20261029000100", "garages?select=trial_ends_at"],
  ["20261029000300", "health_checks?select=id"],
  ["20261029000400", "payments?select=id"],
  ["20261029000500", "campaigns?select=id"],
  ["20261029000600", "booking_assignments?select=booking_id"],
  ["20261029000700", "business_accounts?select=id"],
  ["20261029000800", "courtesy_cars?select=id"],
  ["20261029000900", "garage_groups?select=id"],
  ["20261029001000", "accounting_connections?select=id"],
  ["20261029001100", "service_plans?select=id"],
  ["20261029001200", "ai_front_desk_settings?select=*"],
  // 20261029001300 (askbridge_site_key) only changes functions and settings, which PostgREST can't probe.
  ["20261029001400", "customers?select=offers_consent"],
  ["20261029002000", "calls?select=ai_summary"],
  ["20261029003000", "platform_enquiries?select=id"],
];

// Same cleaning as cloudflare-settings.mjs: no byte-order mark, no stray whitespace.
function clean(value) {
  return (value ?? "").replace(/^﻿/, "").trim();
}
const env = (name) => clean(process.env[name]) || null;

const task = env("LAUNCH_TASK") ?? "report";
// `report` never changes anything, whatever LAUNCH_APPLY says.
const apply = task !== "report" && env("LAUNCH_APPLY") === "true";
if (!TASKS.includes(task)) {
  console.error(`launch-ops: LAUNCH_TASK must be one of ${TASKS.join(", ")}, got "${task}".`);
  process.exit(1);
}

let failures = 0;
const fail = (message) => {
  failures += 1;
  console.log(`  FAIL ${message}`);
};
const heading = (title) => console.log(`\n== ${title}${apply ? "" : " (report only)"}`);

function missing(names) {
  const absent = names.filter((name) => !env(name));
  if (absent.length) console.log(`  not set in GitHub: ${absent.join(", ")}`);
  return absent.length > 0;
}

async function call(url, init = {}) {
  const response = await fetch(url, init);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  return { ok: response.ok, status: response.status, body };
}

function errorText(result) {
  const error = result.body?.error ?? result.body;
  const code = error?.code ?? error?.name ?? "";
  const message = error?.message ?? result.body?.message ?? result.body?.raw ?? "";
  return `HTTP ${result.status} ${code} ${message}`.replace(/\s+/g, " ").trim();
}

// Every name the tasks read, so a secret saved under the wrong name (or in the wrong place) shows at once.
const KEYS = [
  "NEXT_PUBLIC_SITE_URL",
  "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_MESSAGING_SERVICE_SID",
  "RESEND_API_KEY", "RESEND_ADMIN_API_KEY", "RESEND_FROM_EMAIL", "CLOUDFLARE_API_TOKEN",
  "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY", "SUPABASE_ACCESS_TOKEN", "STRIPE_SECRET_KEY",
];
function keysLine() {
  console.log(`keys this run can see: ${KEYS.map((name) => `${name}=${env(name) ? "set" : "MISSING"}`).join(" ")}`);
}

const lastFour = (phone) => (phone ? `…${String(phone).slice(-4)}` : "none");

function siteOrigin() {
  const site = env("NEXT_PUBLIC_SITE_URL") ?? "https://pitline.co.uk";
  const url = new URL(site);
  if (url.protocol !== "https:") throw new Error("NEXT_PUBLIC_SITE_URL must be https");
  return url.origin;
}

// ---------------------------------------------------------------------------------------------------------
// Twilio: Messaging Service inbound + delivery receipts, voice numbers (LAUNCH 6.2)
// ---------------------------------------------------------------------------------------------------------

async function twilioWebhooks() {
  heading("Twilio webhooks");
  if (missing(["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_MESSAGING_SERVICE_SID"])) return fail("Twilio is not configured");
  const account = env("TWILIO_ACCOUNT_SID");
  const service = env("TWILIO_MESSAGING_SERVICE_SID");
  const headers = { Authorization: `Basic ${Buffer.from(`${account}:${env("TWILIO_AUTH_TOKEN")}`).toString("base64")}` };
  const form = (fields) => ({ method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });
  const origin = siteOrigin();
  const ours = new URL(origin).host;
  const want = { sms: `${origin}/api/webhooks/twilio/sms`, status: `${origin}/api/webhooks/twilio/status`, voice: `${origin}/api/webhooks/twilio/voice` };

  const svc = await call(`https://messaging.twilio.com/v1/Services/${service}`, { headers });
  if (!svc.ok) return fail(`Messaging Service: ${errorText(svc)}`);
  console.log(`  Messaging Service "${svc.body.friendly_name}": inbound=${svc.body.inbound_request_url || "none"} status=${svc.body.status_callback || "none"} numberWebhooks=${svc.body.use_inbound_webhook_on_number}`);

  const all = await call(`https://api.twilio.com/2010-04-01/Accounts/${account}/IncomingPhoneNumbers.json?PageSize=100`, { headers });
  const inService = await call(`https://messaging.twilio.com/v1/Services/${service}/PhoneNumbers?PageSize=100`, { headers });
  if (!all.ok || !inService.ok) return fail(`phone numbers: ${errorText(all.ok ? inService : all)}`);
  const serviceSids = new Set((inService.body.phone_numbers ?? []).map((number) => number.sid));
  const numbers = all.body.incoming_phone_numbers ?? [];
  console.log(`  account has ${numbers.length} number(s); ${serviceSids.size} in this Messaging Service`);
  for (const number of numbers) {
    const voiceHost = number.voice_url ? new URL(number.voice_url).host : "none";
    console.log(`    ${lastFour(number.phone_number)} "${number.friendly_name}" ${serviceSids.has(number.sid) ? "in service" : "not in service"}: voice=${voiceHost} status=${number.status_callback ? new URL(number.status_callback).host : "none"}`);
  }

  if (!apply) {
    console.log(`  would set the service to inbound ${want.sms} and receipts ${want.status}, and each service number's voice + call status to ${want.voice}`);
    return;
  }

  const updated = await call(`https://messaging.twilio.com/v1/Services/${service}`, form({ InboundRequestUrl: want.sms, InboundMethod: "POST", StatusCallback: want.status, UseInboundWebhookOnNumber: "false" }));
  if (updated.ok) console.log(`  Messaging Service: inbound + receipts point at ${ours}`);
  else fail(`Messaging Service update: ${errorText(updated)}`);

  for (const number of numbers.filter((candidate) => serviceSids.has(candidate.sid))) {
    const current = number.voice_url ? new URL(number.voice_url).host : null;
    // Never take over a number another app answers (the account may be shared with other Vitalos products).
    if (current && current !== ours && !current.endsWith("twilio.com")) {
      console.log(`    ${lastFour(number.phone_number)}: left alone, its calls go to ${current}`);
      continue;
    }
    const result = await call(
      `https://api.twilio.com/2010-04-01/Accounts/${account}/IncomingPhoneNumbers/${number.sid}.json`,
      form({ VoiceUrl: want.voice, VoiceMethod: "POST", StatusCallback: want.voice, StatusCallbackMethod: "POST" }),
    );
    if (result.ok) console.log(`    ${lastFour(number.phone_number)}: voice + call status point at ${ours}`);
    else fail(`${lastFour(number.phone_number)}: ${errorText(result)}`);
  }
  console.log("  Each garage number still needs a garage_phone_numbers row with its provider_sid (PN…) before calls and texts route to a garage.");
}

// ---------------------------------------------------------------------------------------------------------
// Twilio: put one of the account's numbers in Pitline's Messaging Service and give it to a garage (LAUNCH 6.2)
// ---------------------------------------------------------------------------------------------------------

// Inputs `number` (E.164) and `garage` (its slug). The number joins the Messaging Service, its calls and
// call status go to Pitline, and a garage_phone_numbers row (purpose messaging, provider_sid PN…) routes its
// texts and calls to that garage. A voice-only number (a UK landline) routes calls only (purpose forwarding). A number another app answers, or that another garage holds, is left alone.
async function twilioNumber() {
  heading("Twilio number");
  if (missing(["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_MESSAGING_SERVICE_SID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY"])) {
    return fail("Twilio or Supabase is not configured");
  }
  const wanted = env("LAUNCH_NUMBER");
  const slug = env("LAUNCH_GARAGE");
  if (!/^\+[1-9][0-9]{6,14}$/.test(wanted ?? "")) return fail("set the workflow input `number` in E.164, e.g. +441146974393");
  if (!/^[a-z0-9](-?[a-z0-9])*$/.test(slug ?? "")) return fail("set the workflow input `garage` to the garage's slug, e.g. doncaster-auto");
  const ref = projectRef();
  if (!ref) return fail("NEXT_PUBLIC_SUPABASE_URL is not a https://<ref>.supabase.co URL");

  const account = env("TWILIO_ACCOUNT_SID");
  const service = env("TWILIO_MESSAGING_SERVICE_SID");
  const headers = { Authorization: `Basic ${Buffer.from(`${account}:${env("TWILIO_AUTH_TOKEN")}`).toString("base64")}` };
  const form = (fields) => ({ method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });
  const secretKey = env("SUPABASE_SECRET_KEY");
  const db = { apikey: secretKey, Authorization: `Bearer ${secretKey}`, "Content-Type": "application/json" };
  const rest = `https://${ref}.supabase.co/rest/v1`;
  const origin = siteOrigin();
  const ours = new URL(origin).host;
  const voice = `${origin}/api/webhooks/twilio/voice`;

  const found = await call(`https://api.twilio.com/2010-04-01/Accounts/${account}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(wanted)}`, { headers });
  if (!found.ok) return fail(`phone numbers: ${errorText(found)}`);
  const number = (found.body?.incoming_phone_numbers ?? [])[0];
  if (!number) return fail(`${lastFour(wanted)} is not a number on this Twilio account`);
  const voiceHost = number.voice_url ? new URL(number.voice_url).host : null;
  // Calls answered by another app stay with it; a TwiML Bin or nothing (Twilio's own hosts) can be taken over.
  if (voiceHost && voiceHost !== ours && !voiceHost.endsWith("twilio.com")) return fail(`${lastFour(wanted)}: its calls go to ${voiceHost}; left alone`);

  // garage "platform": the number is the product's own line (A420, AUTOFIX_PLATFORM_VOICE_NUMBERS), so any garage
  // routing for it is removed and its calls still point at the voice webhook, which answers it as the platform line.
  if (slug === "platform") {
    const routed = await call(`${rest}/garage_phone_numbers?select=id,garage_id&number=eq.${encodeURIComponent(wanted)}`, { headers: db });
    if (!routed.ok) return fail(`garage_phone_numbers: ${errorText(routed)}`);
    const count = (routed.body ?? []).length;
    console.log(`  ${lastFour(wanted)}: platform line; voice=${voiceHost ?? "none"}; garage routing rows: ${count}`);
    if (!apply) {
      console.log(`  would ${count ? `remove ${count} garage routing row(s), ` : ""}point its calls and call status at ${voice}`);
    } else {
      if (count) {
        const removed = await call(`${rest}/garage_phone_numbers?number=eq.${encodeURIComponent(wanted)}`, { method: "DELETE", headers: db });
        if (!removed.ok) return fail(`removing the garage routing of ${lastFour(wanted)}: ${errorText(removed)}`);
        console.log(`  ${lastFour(wanted)}: garage routing removed`);
      }
      const pointed = await call(
        `https://api.twilio.com/2010-04-01/Accounts/${account}/IncomingPhoneNumbers/${number.sid}.json`,
        form({ VoiceUrl: voice, VoiceMethod: "POST", StatusCallback: voice, StatusCallbackMethod: "POST" }),
      );
      if (!pointed.ok) return fail(`${lastFour(wanted)} voice: ${errorText(pointed)}`);
      console.log(`  ${lastFour(wanted)}: calls and call status point at ${ours}`);
    }
    console.log("  It is answered as the platform line only while AUTOFIX_PLATFORM_VOICE_NUMBERS lists it (publish.yml).");
    return;
  }

  // A UK landline (01/02/03) takes calls but not texts: it routes calls (and the AI front desk) only, with
  // purpose forwarding, and stays out of the Messaging Service (Twilio refuses it there: 21715).
  const canText = number.capabilities?.sms !== false;
  const purpose = canText ? "messaging" : "forwarding";
  const membership = canText ? await call(`https://messaging.twilio.com/v1/Services/${service}/PhoneNumbers/${number.sid}`, { headers }) : null;
  const inService = Boolean(membership?.ok);
  if (membership && !inService && membership.status !== 404) return fail(`Messaging Service membership: ${errorText(membership)}`);

  const garages = await call(`${rest}/garages?select=id,name&slug=eq.${encodeURIComponent(slug)}`, { headers: db });
  if (!garages.ok) return fail(`garage: ${errorText(garages)}`);
  const garage = (garages.body ?? [])[0];
  if (!garage) return fail(`no garage with the slug ${slug}`);
  const rows = await call(`${rest}/garage_phone_numbers?select=id,garage_id,purpose,provider_sid&number=eq.${encodeURIComponent(wanted)}`, { headers: db });
  if (!rows.ok) return fail(`garage_phone_numbers: ${errorText(rows)}`);
  const row = (rows.body ?? [])[0];
  if (row && row.garage_id !== garage.id) return fail(`${lastFour(wanted)} already belongs to another garage; left alone`);
  const rowReady = row && row.purpose === purpose && row.provider_sid === number.sid;

  console.log(`  ${lastFour(wanted)}: ${canText ? `${inService ? "in" : "not in"} the Messaging Service` : "voice only (no SMS on this number)"}; voice=${voiceHost ?? "none"}; garage "${garage.name}": ${rowReady ? "routed" : row ? "row needs updating" : "no row"}`);
  if (!apply) {
    const service_ = canText ? `${inService ? "keep it in" : "add it to"} the Messaging Service, ` : "";
    console.log(`  would ${service_}point its calls and call status at ${voice}, and route it to "${garage.name}" (purpose ${purpose})`);
    return;
  }

  if (canText && !inService) {
    const added = await call(`https://messaging.twilio.com/v1/Services/${service}/PhoneNumbers`, form({ PhoneNumberSid: number.sid }));
    if (!added.ok) return fail(`adding ${lastFour(wanted)} to the Messaging Service: ${errorText(added)}`);
    console.log(`  ${lastFour(wanted)}: added to the Messaging Service`);
  }
  const pointed = await call(
    `https://api.twilio.com/2010-04-01/Accounts/${account}/IncomingPhoneNumbers/${number.sid}.json`,
    form({ VoiceUrl: voice, VoiceMethod: "POST", StatusCallback: voice, StatusCallbackMethod: "POST" }),
  );
  if (!pointed.ok) return fail(`${lastFour(wanted)} voice: ${errorText(pointed)}`);
  console.log(`  ${lastFour(wanted)}: calls and call status point at ${ours}`);

  if (!rowReady) {
    const body = JSON.stringify({ garage_id: garage.id, number: wanted, purpose, provider_sid: number.sid });
    const saved = row
      ? await call(`${rest}/garage_phone_numbers?id=eq.${row.id}`, { method: "PATCH", headers: db, body: JSON.stringify({ purpose, provider_sid: number.sid }) })
      : await call(`${rest}/garage_phone_numbers`, { method: "POST", headers: db, body });
    if (!saved.ok) return fail(`routing ${lastFour(wanted)} to "${garage.name}": ${errorText(saved)}`);
  }
  console.log(`  ${lastFour(wanted)}: ${canText ? "texts and calls" : "calls"} route to "${garage.name}"`);
}

// ---------------------------------------------------------------------------------------------------------
// Twilio: buy one UK mobile number for texts and put it in the Messaging Service (Temitope, 29 Oct 2026)
// ---------------------------------------------------------------------------------------------------------

// Texts go out through the Messaging Service, so one SMS-capable number there lets every garage text
// (booking confirmations, reminders, text-backs). Buys only when the service has no SMS-capable number yet,
// so a re-run never buys a second one. UK mobile numbers need an approved Twilio regulatory bundle.
async function twilioBuyMobile() {
  heading("Twilio mobile number for texts");
  if (missing(["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_MESSAGING_SERVICE_SID"])) return fail("Twilio is not configured");
  const account = env("TWILIO_ACCOUNT_SID");
  const service = env("TWILIO_MESSAGING_SERVICE_SID");
  const headers = { Authorization: `Basic ${Buffer.from(`${account}:${env("TWILIO_AUTH_TOKEN")}`).toString("base64")}` };
  const form = (fields) => ({ method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });
  const api = `https://api.twilio.com/2010-04-01/Accounts/${account}`;
  const voice = `${siteOrigin()}/api/webhooks/twilio/voice`;

  const acct = await call(`${api}.json`, { headers });
  if (!acct.ok) return fail(`account: ${errorText(acct)}`);
  console.log(`  account: ${acct.body.type} (${acct.body.status})`);

  const inService = await call(`https://messaging.twilio.com/v1/Services/${service}/PhoneNumbers?PageSize=100`, { headers });
  if (!inService.ok) return fail(`Messaging Service numbers: ${errorText(inService)}`);
  const texting = (inService.body.phone_numbers ?? []).filter((number) => number.capabilities?.includes?.("SMS") ?? true);
  if (texting.length) {
    console.log(`  the Messaging Service already has ${texting.length} number(s) that can text (${texting.map((number) => lastFour(number.phone_number)).join(", ")}); nothing to buy`);
    return;
  }

  const bundles = await call("https://numbers.twilio.com/v2/RegulatoryCompliance/Bundles?Status=twilio-approved&IsoCountry=GB&NumberType=mobile&PageSize=20", { headers });
  const bundle = bundles.ok ? (bundles.body?.results ?? [])[0] : null;
  console.log(`  approved UK mobile regulatory bundle: ${bundle ? `yes (${bundle.friendly_name})` : bundles.ok ? "none" : `unknown (${errorText(bundles)})`}`);
  const addresses = await call(`${api}/Addresses.json?IsoCountry=GB&PageSize=20`, { headers });
  const address = addresses.ok ? (addresses.body?.addresses ?? [])[0] : null;

  const available = await call(`${api}/AvailablePhoneNumbers/GB/Mobile.json?SmsEnabled=true&VoiceEnabled=true&PageSize=5`, { headers });
  if (!available.ok) return fail(`available UK mobile numbers: ${errorText(available)}`);
  const candidates = available.body?.available_phone_numbers ?? [];
  if (!candidates.length) return fail("no UK mobile numbers with SMS and voice are available right now");
  console.log(`  available: ${candidates.map((number) => number.friendly_name).join(", ")}`);
  if (!apply) {
    console.log(`  would buy ${candidates[0].friendly_name}, add it to the Messaging Service and point its calls at ${voice}`);
    if (acct.body.type === "Trial") console.log("  note: a trial account may not be allowed a second number; upgrade it in the Twilio console if the purchase is refused");
    if (!bundle) console.log("  note: UK mobile numbers need an approved regulatory bundle (Twilio console > Phone Numbers > Regulatory Compliance)");
    return;
  }

  const bought = await call(`${api}/IncomingPhoneNumbers.json`, form({
    PhoneNumber: candidates[0].phone_number,
    FriendlyName: "Pitline texts",
    VoiceUrl: voice,
    VoiceMethod: "POST",
    ...(bundle ? { BundleSid: bundle.sid } : {}),
    ...(address ? { AddressSid: address.sid } : {}),
  }));
  if (!bought.ok) return fail(`buying ${candidates[0].friendly_name}: ${errorText(bought)}`);
  console.log(`  bought ${bought.body.friendly_name} (…${String(bought.body.phone_number).slice(-4)})`);
  const added = await call(`https://messaging.twilio.com/v1/Services/${service}/PhoneNumbers`, form({ PhoneNumberSid: bought.body.sid }));
  if (!added.ok) return fail(`adding it to the Messaging Service: ${errorText(added)}`);
  console.log("  added to the Messaging Service: every garage's texts can go out now");
}

// ---------------------------------------------------------------------------------------------------------
// Resend: the sending domain and its DNS records in Cloudflare (LAUNCH 5.1)
// ---------------------------------------------------------------------------------------------------------

function sendingDomain() {
  const from = env("RESEND_FROM_EMAIL");
  const match = from ? /@([a-z0-9.-]+)>?\s*$/i.exec(from) : null;
  return match ? match[1].toLowerCase() : null;
}

/** Resend names records relative to either the added domain or its zone; pick the one inside the domain. */
export function recordFqdn(name, domain, zone) {
  if (!name || name === "@") return domain;
  if (name.endsWith(`.${zone}`) || name === zone) return name;
  const inZone = `${name}.${zone}`;
  return inZone === domain || inZone.endsWith(`.${domain}`) ? inZone : `${name}.${domain}`;
}

async function resendDomain() {
  heading("Resend sending domain");
  if (missing(["RESEND_FROM_EMAIL"])) return fail("Resend is not configured");
  const domain = sendingDomain();
  if (!domain) return fail("RESEND_FROM_EMAIL has no domain");
  // The app's RESEND_API_KEY may be send-only; managing domains needs a full-access key.
  const key = env("RESEND_ADMIN_API_KEY") ?? env("RESEND_API_KEY");
  if (!key) return fail("RESEND_ADMIN_API_KEY (full access) is not set");
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

  const list = await call("https://api.resend.com/domains", { headers });
  if (!list.ok) {
    if (list.body?.name === "restricted_api_key") console.log("  Add a full-access Resend key as the repository secret RESEND_ADMIN_API_KEY (Resend → API Keys → Full access).");
    return fail(`Resend domains: ${errorText(list)}`);
  }
  let found = (list.body?.data ?? []).find((entry) => entry.name === domain);
  if (!found) {
    if (!apply) {
      console.log(`  ${domain}: not in Resend (would add, region eu-west-1)`);
      return;
    }
    const created = await call("https://api.resend.com/domains", { method: "POST", headers, body: JSON.stringify({ name: domain, region: "eu-west-1" }) });
    if (!created.ok) return fail(`${domain}: add failed, ${errorText(created)}`);
    found = created.body;
    console.log(`  ${domain}: added to Resend`);
  }
  const detail = await call(`https://api.resend.com/domains/${found.id}`, { headers });
  if (!detail.ok) return fail(`${domain}: ${errorText(detail)}`);
  const records = detail.body.records ?? [];
  console.log(`  ${domain}: status=${detail.body.status}`);

  const cfToken = env("CLOUDFLARE_API_TOKEN");
  const zoneId = env("CLOUDFLARE_ZONE_ID") ?? DEFAULT_ZONE_ID;
  const cf = { Authorization: `Bearer ${cfToken}`, "Content-Type": "application/json" };
  let zone = null;
  if (cfToken) {
    const zoneResult = await call(`https://api.cloudflare.com/client/v4/zones/${zoneId}`, { headers: cf });
    if (zoneResult.ok) zone = zoneResult.body.result.name;
    else fail(`Cloudflare zone: ${errorText(zoneResult)}`);
  } else {
    console.log("  not set in GitHub: CLOUDFLARE_API_TOKEN (records below must be added by hand)");
  }

  for (const record of records) {
    const fqdn = zone ? recordFqdn(record.name, domain, zone) : `${record.name} (relative to ${domain} or its zone)`;
    console.log(`    ${record.record} ${record.type} ${fqdn} = ${record.value}${record.priority ? ` (priority ${record.priority})` : ""}: ${record.status}`);
    if (!apply || !zone || record.status === "verified") continue;
    const query = new URLSearchParams({ type: record.type, name: fqdn });
    const existing = await call(`https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records?${query}`, { headers: cf });
    if (!existing.ok) {
      fail(`Cloudflare lookup ${fqdn}: ${errorText(existing)}`);
      continue;
    }
    const same = (existing.body.result ?? []).find((entry) => entry.content.replace(/^"|"$/g, "") === record.value);
    if (same) {
      console.log("      already in Cloudflare");
      continue;
    }
    // Only TXT and MX may sit beside others of their kind; never replace a record someone else made.
    if ((existing.body.result ?? []).length && !["TXT", "MX"].includes(record.type)) {
      console.log(`      left alone: ${fqdn} already has a different ${record.type} record`);
      continue;
    }
    const body = { type: record.type, name: fqdn, content: record.value, ttl: 1, proxied: false, comment: "Pitline (Resend sending domain)" };
    if (record.type === "MX") body.priority = Number(record.priority ?? 10);
    const created = await call(`https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records`, { method: "POST", headers: cf, body: JSON.stringify(body) });
    if (created.ok) console.log("      added in Cloudflare");
    else fail(`Cloudflare add ${fqdn}: ${errorText(created)}`);
  }

  if (apply && detail.body.status !== "verified") {
    const verify = await call(`https://api.resend.com/domains/${found.id}/verify`, { method: "POST", headers });
    console.log(`  verification requested: ${verify.ok ? "ok (Resend checks DNS over the next minutes; run again to see the status)" : errorText(verify)}`);
  }
}

// ---------------------------------------------------------------------------------------------------------
// Supabase: migrations over the Management API, auth settings (LAUNCH 4.3, 4.4, 4.4a)
// ---------------------------------------------------------------------------------------------------------

function projectRef() {
  const url = env("NEXT_PUBLIC_SUPABASE_URL");
  const match = url ? /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(url) : null;
  return match ? match[1] : null;
}

const quote = (text) => `'${String(text).replaceAll("'", "''")}'`;

function localMigrations() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => /^\d{14}_.+\.sql$/.test(file))
    .sort()
    .map((file) => ({ version: file.slice(0, 14), name: file.slice(15, -4), file: path.join(MIGRATIONS_DIR, file) }));
}

async function supabase() {
  heading(task === "supabase-auth" ? "Supabase auth" : "Supabase database");
  const ref = projectRef();
  if (!ref) return fail("NEXT_PUBLIC_SUPABASE_URL is not a https://<ref>.supabase.co URL");
  console.log(`  project ref ${ref}`);

  // Without a Management API token, the service key can still show which migrations' tables and
  // columns exist (migrations that only add functions are not checked this way).
  const secretKey = env("SUPABASE_SECRET_KEY");
  if (secretKey) {
    const keyHeaders = { apikey: secretKey, Authorization: `Bearer ${secretKey}` };
    const garages = await call(`https://${ref}.supabase.co/rest/v1/garages?select=id&limit=1`, { headers: keyHeaders });
    console.log(`  public.garages: ${garages.ok ? `exists (${(garages.body ?? []).length ? "has rows" : "empty"})` : `not reachable (${errorText(garages)})`}`);
    const found = [];
    const absent = [];
    for (const [version, probe] of MIGRATION_PROBES) {
      const result = await call(`https://${ref}.supabase.co/rest/v1/${probe}&limit=0`, { headers: keyHeaders });
      // A missing table is a 404; anything else (a wrong column, a refused key) says why, so a bad probe shows.
      if (result.ok) found.push(`${version} (${probe.split("?")[0]})`);
      else absent.push(`${version} (${probe.split("?")[0]})${result.status === 404 ? "" : `: ${errorText(result)}`}`);
    }
    console.log(`  migration tables/columns present: ${found.length}/${MIGRATION_PROBES.length}`);
    for (const entry of absent) console.log(`    missing ${entry}`);
  }

  if (missing(["SUPABASE_ACCESS_TOKEN"])) {
    console.log("  Create one in Supabase → Account → Access Tokens and add it as the repository secret SUPABASE_ACCESS_TOKEN.");
    if (task !== "report") fail("SUPABASE_ACCESS_TOKEN is needed for this task");
    return;
  }
  const headers = { Authorization: `Bearer ${env("SUPABASE_ACCESS_TOKEN")}`, "Content-Type": "application/json" };
  const api = `https://api.supabase.com/v1/projects/${ref}`;
  const sql = (query) => call(`${api}/database/query`, { method: "POST", headers, body: JSON.stringify({ query }) });

  const project = await call(api, { headers });
  if (!project.ok) return fail(`project: ${errorText(project)}`);
  console.log(`  "${project.body.name}" region=${project.body.region} status=${project.body.status}`);

  if (task !== "supabase-auth") {
    const history = await sql("select version from supabase_migrations.schema_migrations order by version");
    const applied = new Set(history.ok ? (history.body ?? []).map((row) => row.version) : []);
    const tables = await sql("select count(*)::int as n from pg_tables where schemaname = 'public'");
    const publicTables = tables.ok ? tables.body?.[0]?.n ?? 0 : null;
    const pending = localMigrations().filter((migration) => !applied.has(migration.version));
    console.log(`  migrations: ${applied.size} applied, ${pending.length} pending; public tables: ${publicTables ?? "unknown"}`);
    for (const migration of pending) console.log(`    pending ${migration.version}_${migration.name}`);

    if (task === "supabase-migrate" && apply && pending.length) {
      // A database with tables but no history was set up some other way: stop rather than guess.
      if (applied.size === 0 && publicTables) return fail("public has tables but no migration history; apply by hand after checking");
      const setup = await sql("create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text)");
      if (!setup.ok) return fail(`migration history table: ${errorText(setup)}`);
      for (const migration of pending) {
        const body = readFileSync(migration.file, "utf8");
        const result = await sql(`begin;\n${body}\n;\ninsert into supabase_migrations.schema_migrations (version, name, statements) values (${quote(migration.version)}, ${quote(migration.name)}, array[${quote(body)}]);\ncommit;`);
        if (!result.ok) {
          fail(`${migration.version}_${migration.name}: ${errorText(result)} (its transaction rolled back; later migrations not attempted)`);
          return;
        }
        console.log(`    applied ${migration.version}_${migration.name}`);
      }
    }
  }

  if (task === "supabase-auth" || task === "report") {
    const auth = await call(`${api}/config/auth`, { headers });
    if (!auth.ok) return fail(`auth config: ${errorText(auth)}`);
    const current = auth.body;
    console.log(`  auth: site_url=${current.site_url} redirects=${current.uri_allow_list || "none"} confirmEmail=${!current.mailer_autoconfirm} smtp=${current.smtp_host || "Supabase default"} confirmSubject="${current.mailer_subjects_confirmation}"`);
    if (task !== "supabase-auth") return;

    const origin = siteOrigin();
    const patch = {
      site_url: origin,
      uri_allow_list: `${origin}/auth/confirm,${origin}/**`,
      external_email_enabled: true,
      mailer_autoconfirm: false,
      mfa_totp_enroll_enabled: true,
      mfa_totp_verify_enabled: true,
      mailer_subjects_confirmation: "Confirm your Pitline account",
      mailer_templates_confirmation_content: readFileSync("supabase/templates/confirmation.html", "utf8"),
      mailer_subjects_recovery: "Reset your Pitline admin password",
      mailer_templates_recovery_content: readFileSync("supabase/templates/recovery.html", "utf8"),
    };

    // Auth mail through Resend only once its domain is verified (a rejected sender would stop every login email).
    const domain = sendingDomain();
    const resendKey = env("RESEND_ADMIN_API_KEY") ?? env("RESEND_API_KEY");
    if (env("RESEND_API_KEY") && resendKey && domain) {
      const list = await call("https://api.resend.com/domains", { headers: { Authorization: `Bearer ${resendKey}` } });
      const verified = list.ok && (list.body?.data ?? []).some((entry) => entry.name === domain && entry.status === "verified");
      if (verified) {
        Object.assign(patch, {
          smtp_admin_email: /<([^>]+)>/.exec(env("RESEND_FROM_EMAIL"))?.[1] ?? env("RESEND_FROM_EMAIL"),
          smtp_sender_name: "Pitline",
          smtp_host: "smtp.resend.com",
          smtp_port: "465",
          smtp_user: "resend",
          smtp_pass: env("RESEND_API_KEY"),
        });
        console.log(`  SMTP: Resend (${domain} is verified)`);
      } else {
        console.log(`  SMTP: left as is until ${domain} is verified in Resend`);
      }
    }

    if (!apply) {
      console.log(`  would set: ${Object.keys(patch).join(", ")}`);
      return;
    }
    const updated = await call(`${api}/config/auth`, { method: "PATCH", headers, body: JSON.stringify(patch) });
    if (updated.ok) console.log(`  auth updated: ${Object.keys(patch).filter((key) => key !== "smtp_pass").join(", ")}`);
    else fail(`auth update: ${errorText(updated)}`);
  }
}

// ---------------------------------------------------------------------------------------------------------
// Stripe (P5.2 billing, P5.4 payments, P5.11 service plans; DECISIONS D17): the Essentials, Pro and
// extra-site prices, the billing and Connect webhook endpoints, and the endpoints' signing secrets on the
// app's Cloudflare Worker. Test mode unless STRIPE_LIVE_MODE is "true". BILLING_PROVIDER and PAYMENTS_PROVIDER
// are never set here: they are switched on separately.
// ---------------------------------------------------------------------------------------------------------

// Live mode only on purpose, as the app reads it: with STRIPE_LIVE_MODE "true" only a live key is used,
// otherwise only a test key.
const stripeLive = () => env("STRIPE_LIVE_MODE") === "true";
const stripeMode = () => (stripeLive() ? "live" : "test");

/** Why this key can't be used in this run's mode; null when it can. */
function stripeKeyRefusal(key) {
  if (stripeLive()) {
    return /^(sk|rk)_live_/.test(key ?? "") ? null : "STRIPE_LIVE_MODE is true but STRIPE_SECRET_KEY is not a live key (sk_live_ or rk_live_); test keys are refused in live mode";
  }
  return /^(sk|rk)_test_/.test(key ?? "") ? null : "STRIPE_SECRET_KEY is not a test-mode key (sk_test_ or rk_test_); a live key is used only when STRIPE_LIVE_MODE is true";
}

// Monthly GBP prices, found again by lookup key, excluding VAT (tax_behavior exclusive, so Stripe Tax adds
// it when BILLING_COLLECT_VAT is on). The amount is the plan setting (GitHub variable) or the price
// Temitope set on 29 Oct 2026. A fixed product id makes the product easy to find again.
const STRIPE_PRICES = [
  { product: "autofix_essentials", name: "Pitline Essentials", lookupKey: "autofix_essentials_monthly", amountName: "PLAN_ESSENTIALS_PRICE_PENCE", defaultPence: 2000, envName: "STRIPE_PRICE_ESSENTIALS" },
  { product: "autofix_pro", name: "Pitline Pro", lookupKey: "autofix_pro_monthly", amountName: "PLAN_PRO_PRICE_PENCE", defaultPence: 4500, envName: "STRIPE_PRICE_PRO" },
  { product: "autofix_extra_site", name: "Pitline extra site", lookupKey: "autofix_extra_site_monthly", amountName: "PLAN_EXTRA_SITE_PRICE_PENCE", defaultPence: 1500, envName: "STRIPE_PRICE_EXTRA_SITE" },
];

// Exactly the events the handlers act on. Billing: src/lib/billing/stripe.ts (parseWebhook). Payments,
// a Connect endpoint: src/lib/payments/stripe.ts (mapStripePaymentsEvent) and, for service plans,
// src/lib/payments/stripe-direct-debit.ts (mapStripePlanEvent).
const STRIPE_ENDPOINTS = [
  {
    path: "/api/webhooks/billing/stripe",
    connect: false,
    description: "Pitline plans (billing)",
    secretName: "STRIPE_BILLING_WEBHOOK_SECRET",
    events: ["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"],
  },
  {
    path: "/api/webhooks/payments/stripe",
    connect: true,
    description: "Pitline garage payments and service plans (Connect)",
    secretName: "STRIPE_PAYMENTS_WEBHOOK_SECRET",
    events: [
      "account.updated",
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "customer.subscription.created",
      "customer.subscription.updated",
      "customer.subscription.deleted",
      "invoice.paid",
      "invoice.payment_failed",
    ],
  },
];

// Stripe's REST API over fetch, form-encoded (no SDK, as src/lib/billing/stripe.ts). `fields` is a list of
// [name, value] pairs, so an array field repeats its name.
function stripeApi(key) {
  const headers = { Authorization: `Bearer ${key}` };
  return {
    get: (pathAndQuery) => call(`https://api.stripe.com/v1${pathAndQuery}`, { headers }),
    post: (pathname, fields) =>
      call(`https://api.stripe.com/v1${pathname}`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString(),
      }),
  };
}

const pounds = (pence) => `£${(pence / 100).toFixed(2)} a month`;
/** Keeps the product's display name (it shows on Checkout and invoices) as the plan's; logs or FAILs. */
async function stripeProductName(stripe, plan, product) {
  if (!product || typeof product !== "object" || product.name === plan.name) return;
  if (!apply) return console.log(`  product ${product.id}: named "${product.name}" (would rename to "${plan.name}")`);
  const renamed = await stripe.post(`/products/${encodeURIComponent(product.id)}`, [["name", plan.name]]);
  if (renamed.ok) console.log(`  product ${product.id}: renamed to "${plan.name}"`);
  else fail(`product ${product.id}: rename to "${plan.name}" failed, ${errorText(renamed)}`);
}

/** The product's id, found or created; null after a FAIL line. */
async function stripeProduct(stripe, plan) {
  const byId = await stripe.get(`/products/${plan.product}`);
  if (byId.ok) {
    await stripeProductName(stripe, plan, byId.body);
    return byId.body.id;
  }
  if (byId.status !== 404) {
    fail(`product "${plan.name}": ${errorText(byId)}`);
    return null;
  }
  // One made by hand under the same name is used rather than a second one.
  const list = await stripe.get(`/products?${new URLSearchParams({ active: "true", limit: "100" })}`);
  if (!list.ok) {
    fail(`products: ${errorText(list)}`);
    return null;
  }
  const named = (list.body?.data ?? []).find((product) => product.name === plan.name);
  if (named) {
    console.log(`  product "${plan.name}": found`);
    return named.id;
  }
  const created = await stripe.post("/products", [["id", plan.product], ["name", plan.name], ["metadata[app]", "autofix"]]);
  if (!created.ok) {
    fail(`product "${plan.name}": create failed, ${errorText(created)}`);
    return null;
  }
  console.log(`  product "${plan.name}": created`);
  return created.body.id;
}

/** The plan's monthly amount in pence; null when its variable is not a whole number of pence. */
function planPence(plan) {
  const raw = env(plan.amountName);
  if (raw === null) return plan.defaultPence;
  return /^[1-9]\d{0,6}$/.test(raw) ? Number(raw) : null;
}

/** The price id for this plan, found by lookup key or (apply) created; null when there is none to use. */
async function stripePrice(stripe, plan) {
  const amount = planPence(plan);
  const found = await stripe.get(`/prices?${new URLSearchParams({ "lookup_keys[]": plan.lookupKey, "expand[]": "data.product", limit: "1" })}`);
  if (!found.ok) {
    fail(`${plan.lookupKey}: ${errorText(found)}`);
    return null;
  }
  const price = found.body?.data?.[0];
  if (price) {
    const monthly = price.recurring?.interval === "month" && (price.recurring?.interval_count ?? 1) === 1;
    if (price.unit_amount !== amount || price.currency !== "gbp" || !monthly) {
      // A price's amount can't be changed in Stripe; whether to move the lookup key to a new price is a decision.
      const has = `unit_amount ${price.unit_amount} ${String(price.currency).toUpperCase()} ${price.recurring ? `every ${price.recurring.interval_count ?? 1} ${price.recurring.interval}` : "one-off"}`;
      fail(`${plan.lookupKey}: exists at ${has}, not unit_amount ${amount} GBP every 1 month; left unchanged`);
      return null;
    }
    if (!price.active) {
      fail(`${plan.lookupKey}: exists but is archived in Stripe; left unchanged`);
      return null;
    }
    // Plan prices exclude VAT. Stripe lets an unspecified tax behaviour be set once; a set one is final.
    const tax = price.tax_behavior ?? "unspecified";
    if (tax === "inclusive") {
      fail(`${plan.lookupKey}: tax_behavior is inclusive, but plan prices exclude VAT; left unchanged (Stripe can't change it, a new price is a decision)`);
      return null;
    }
    console.log(`  ${plan.lookupKey}: exists (${pounds(amount)}, active, tax ${tax}${tax === "exclusive" || apply ? "" : ", would set exclusive"})`);
    if (tax !== "exclusive" && apply) {
      const updated = await stripe.post(`/prices/${encodeURIComponent(price.id)}`, [["tax_behavior", "exclusive"]]);
      if (updated.ok) console.log("    tax_behavior set to exclusive");
      else fail(`${plan.lookupKey}: setting tax_behavior exclusive failed, ${errorText(updated)}`);
    }
    await stripeProductName(stripe, plan, price.product);
    return price.id;
  }
  if (!apply) {
    console.log(`  ${plan.lookupKey}: missing (would create "${plan.name}" at ${pounds(amount)})`);
    return null;
  }
  const product = await stripeProduct(stripe, plan);
  if (!product) return null;
  const created = await stripe.post("/prices", [
    ["product", product],
    ["currency", "gbp"],
    ["unit_amount", String(amount)],
    ["recurring[interval]", "month"],
    ["tax_behavior", "exclusive"],
    ["lookup_key", plan.lookupKey],
    ["nickname", `${plan.name} monthly`],
    ["metadata[app]", "autofix"],
  ]);
  if (!created.ok) {
    fail(`${plan.lookupKey}: create failed, ${errorText(created)}`);
    return null;
  }
  console.log(`  ${plan.lookupKey}: created (${pounds(amount)}, tax exclusive)`);
  return created.body.id;
}

/** Every webhook endpoint on the account; null after a FAIL line. */
async function stripeEndpoints(stripe) {
  const all = [];
  let after = null;
  for (let page = 0; page < 10; page += 1) {
    const result = await stripe.get(`/webhook_endpoints?${new URLSearchParams({ limit: "100", ...(after ? { starting_after: after } : {}) })}`);
    if (!result.ok) {
      fail(`webhook endpoints: ${errorText(result)}`);
      return null;
    }
    const data = result.body?.data ?? [];
    all.push(...data);
    if (!result.body?.has_more || !data.length) break;
    after = data[data.length - 1].id;
  }
  return all;
}

/** Creates one endpoint and puts its signing secret on the Worker; true when both worked. */
async function createStripeEndpoint(stripe, worker, spec, label) {
  const created = await stripe.post("/webhook_endpoints", [
    ["url", `${siteOrigin()}${spec.path}`],
    ["description", spec.description],
    ["metadata[app]", "autofix"],
    ...(spec.connect ? [["connect", "true"]] : []),
    ...spec.events.map((event) => ["enabled_events[]", event]),
  ]);
  if (!created.ok) {
    fail(`${label}: create failed, ${errorText(created)}`);
    return false;
  }
  console.log(`  ${label}: created (${created.body?.id}) with ${spec.events.length} events`);
  try {
    const secret = created.body?.secret;
    if (typeof secret !== "string" || !secret.startsWith("whsec_")) throw new Error("Stripe returned no signing secret");
    await worker.put(spec.secretName, secret);
  } catch (error) {
    fail(
      `${spec.secretName}: not saved on the Worker (${error instanceof Error ? error.message : error}). Reveal the signing secret of ${created.body?.id} in Stripe ` +
        `(${stripeMode()} mode) > Developers > Webhooks, save it as the GitHub secret ${spec.secretName} and run Publish.`,
    );
    return false;
  }
  console.log(`    ${spec.secretName}: saved on the Worker`);
  return true;
}

/**
 * One endpoint per path. A missing one is created. One whose signing secret the Worker doesn't hold is
 * replaced: Stripe returns a signing secret only when an endpoint is made, so (apply) a new one is created at
 * the same address and, once its secret is saved, the old one is switched off, never deleted.
 */
async function stripeEndpoint(stripe, worker, endpoints, spec) {
  const url = `${siteOrigin()}${spec.path}`;
  const label = `${spec.connect ? "Connect" : "account"} webhook ${spec.path}`;
  // The API doesn't say whether an endpoint is a Connect one, so the URL (one path per endpoint) finds it.
  const active = endpoints.filter((endpoint) => endpoint.url === url && endpoint.status === "enabled");
  const [found] = active;
  if (!found) {
    if (apply) await createStripeEndpoint(stripe, worker, spec, label);
    else console.log(`  ${label}: missing or switched off (would create it with ${spec.events.length} events and save ${spec.secretName} on the Worker)`);
    return;
  }
  if (worker && !worker.names.has(spec.secretName)) {
    if (!apply) {
      console.log(`  ${label}: exists, but the Worker has no ${spec.secretName} (would create a new one at the same address and switch the old one off)`);
      return;
    }
    if (!(await createStripeEndpoint(stripe, worker, spec, label))) return;
    for (const old of active) {
      const disabled = await stripe.post(`/webhook_endpoints/${encodeURIComponent(old.id)}`, [["disabled", "true"]]);
      if (disabled.ok) console.log(`    ${old.id}: the old one, switched off`);
      else fail(`${label}: switching off the old endpoint ${old.id} failed, ${errorText(disabled)}`);
    }
    return;
  }
  const enabled = found.enabled_events ?? [];
  const absent = enabled.includes("*") ? [] : spec.events.filter((event) => !enabled.includes(event));
  console.log(`  ${label}: exists, enabled${absent.length ? `, missing events ${absent.join(", ")}${apply ? "" : " (would add)"}` : ", every event enabled"}`);
  if (absent.length && apply) {
    // Adding events keeps the signing secret; events already enabled stay enabled.
    const events = [...new Set([...enabled, ...spec.events])];
    const updated = await stripe.post(`/webhook_endpoints/${encodeURIComponent(found.id)}`, events.map((event) => ["enabled_events[]", event]));
    if (updated.ok) console.log(`    events added: ${absent.join(", ")}`);
    else fail(`${label}: adding events failed, ${errorText(updated)}`);
  }
}

// Read only: whether Connect answers in this mode. Never creates a connected account.
async function stripeConnect(stripe) {
  const mode = stripeMode();
  const accounts = await stripe.get("/accounts?limit=1");
  if (accounts.ok) return console.log(`  Connect: enabled in ${mode} mode (${accounts.body?.data?.length ? "has connected accounts" : "no connected accounts yet"})`);
  const message = accounts.body?.error?.message ?? "";
  if (/connect/i.test(message)) return console.log(`  Connect: does not look enabled in ${mode} mode (Stripe says: ${message})`);
  console.log(`  Connect: could not tell (${errorText(accounts)})`);
}

// Read only: with BILLING_COLLECT_VAT on, Checkout uses Stripe Tax, which needs a head office address and a
// UK registration in Stripe (Settings > Tax).
async function stripeTax(stripe) {
  if (env("BILLING_COLLECT_VAT") !== "true") return;
  const settings = await stripe.get("/tax/settings");
  if (!settings.ok) return console.log(`  Stripe Tax: could not tell (${errorText(settings)})`);
  if (settings.body?.status === "active") return console.log("  Stripe Tax: active");
  fail(`Stripe Tax is ${settings.body?.status ?? "not set up"} in ${stripeMode()} mode, but BILLING_COLLECT_VAT is on; finish Settings > Tax in Stripe`);
}

async function stripeSetup() {
  heading(`Stripe (${stripeMode()} mode)`);
  const vatSetting = env("BILLING_COLLECT_VAT");
  console.log(`  billing: Stripe ${stripeMode()} mode (STRIPE_LIVE_MODE ${env("STRIPE_LIVE_MODE") ?? "not set"}), VAT ${vatSetting === "true" ? "on" : "off"} (BILLING_COLLECT_VAT ${vatSetting ?? "not set"})`);
  if (![null, "true", "false"].includes(env("STRIPE_LIVE_MODE"))) console.log("  note: STRIPE_LIVE_MODE is neither true nor false, so it counts as test mode");
  if (![null, "true", "false"].includes(vatSetting)) console.log("  note: BILLING_COLLECT_VAT is neither true nor false, so VAT counts as off");
  if (missing(["STRIPE_SECRET_KEY"])) return fail("Stripe is not configured");
  // Test mode unless STRIPE_LIVE_MODE is true, as the app (src/lib/billing/index.ts) and cloudflare-settings.mjs.
  const refusal = stripeKeyRefusal(env("STRIPE_SECRET_KEY"));
  if (refusal) return fail(`${refusal}, so nothing was read or changed`);
  const badAmounts = STRIPE_PRICES.filter((plan) => planPence(plan) === null).map((plan) => plan.amountName);
  if (badAmounts.length) return fail(`${badAmounts.join(", ")} must be a whole number of pence; nothing was read or changed`);
  const stripe = stripeApi(env("STRIPE_SECRET_KEY"));

  // A new endpoint's signing secret goes straight to the Worker: without it, nothing is created.
  let worker = null;
  if (missing(["CLOUDFLARE_API_TOKEN"])) {
    if (apply) return fail("Cloudflare is not configured; nothing was created in Stripe");
  } else {
    try {
      worker = await workerSecrets(env("CLOUDFLARE_API_TOKEN"));
    } catch (error) {
      fail(`the Worker's secrets: ${error instanceof Error ? error.message : error}`);
      if (apply) return console.log("  nothing was created in Stripe");
    }
  }

  await stripeConnect(stripe);
  await stripeTax(stripe);

  // The price ids reach the app with each publish: cloudflare-settings.mjs finds them by lookup key.
  for (const plan of STRIPE_PRICES) await stripePrice(stripe, plan);
  const endpoints = await stripeEndpoints(stripe);
  if (endpoints) {
    for (const spec of STRIPE_ENDPOINTS) await stripeEndpoint(stripe, worker, endpoints, spec);
  }
  console.log("  BILLING_PROVIDER, PAYMENTS_PROVIDER: not changed here (they are switched on separately)");
}

// ---------------------------------------------------------------------------------------------------------

const run = {
  report: async () => {
    keysLine();
    await twilioWebhooks();
    await resendDomain();
    await supabase();
    await stripeSetup();
  },
  "twilio-webhooks": twilioWebhooks,
  "twilio-number": twilioNumber,
  "twilio-buy-mobile": twilioBuyMobile,
  "resend-domain": resendDomain,
  "supabase-migrate": supabase,
  "supabase-auth": supabase,
  "stripe-setup": stripeSetup,
};

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  try {
    await run[task]();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  console.log(`\n${failures ? `${failures} problem(s)` : "done"}${apply ? "" : " (nothing was changed)"}`);
  // A report informs (its problems are the FAIL lines above); only a run that was meant to change something fails.
  if (failures && apply) process.exit(1);
}
