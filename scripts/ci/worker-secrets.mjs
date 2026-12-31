// The secrets of the app's Cloudflare Worker (docs/autofix/INFRA.md, "Cloudflare"), for values that aren't kept
// in GitHub: the super admin's and the voice service's settings, and Stripe's webhook signing secrets. Each
// change takes effect at once, without publishing the app again. Prints names, never a value.
//
// As a command (superadmin-deploy.yml, voice-deploy.yml): node scripts/ci/worker-secrets.mjs <NAME>...
// passes on the environment variables of those names. Needs CLOUDFLARE_API_TOKEN (Workers: edit).
import path from "node:path";

const WORKER = "pitline-web";
const API = "https://api.cloudflare.com/client/v4";

const clean = (value) => (value ?? "").replace(/^\uFEFF/, "").trim();

/** What each setting must look like, so a mistake stops here and not in front of a visitor. */
const RULES = {
  SUPERADMIN_ORIGIN: [/^https:\/\/[a-z0-9.-]+$/, "https://<host> with no path"],
  SUPERADMIN_PROXY_SECRET: [/^.{32,}$/, "at least 32 characters"],
  VOICE_RELAY_URL: [/^wss:\/\/[a-z0-9.-]+\/relay$/, "wss://<host>/relay"],
  VOICE_RELAY_SECRET: [/^.{32,}$/, "at least 32 characters"],
};

/** Throws a message without the value when `value` can't be right for `name`. */
export function checkSetting(name, value) {
  if (!value) throw new Error(`${name} is not set`);
  const [pattern, wanted] = RULES[name] ?? [/./, ""];
  if (!pattern.test(value)) throw new Error(`${name} must be ${wanted}`);
}

/** The names of the secrets that the Worker holds (Cloudflare never returns a value), and a way to set one. */
export async function workerSecrets(token) {
  const call = async (method, pathname, body) => {
    const response = await fetch(`${API}${pathname}`, {
      method,
      headers: { Authorization: `Bearer ${clean(token)}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const reply = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`Cloudflare answered ${response.status}: ${(reply.errors ?? []).map((error) => `${error.code} ${error.message}`).join("; ")}`);
    }
    return reply.result;
  };
  const accounts = await call("GET", "/accounts");
  if (accounts.length !== 1) throw new Error(`the Cloudflare key reaches ${accounts.length} accounts, expected one`);
  const base = `/accounts/${accounts[0].id}/workers/scripts/${WORKER}/secrets`;
  return {
    names: new Set((await call("GET", base)).map((secret) => secret.name)),
    async put(name, value) {
      checkSetting(name, value);
      await call("PUT", base, { name, text: value, type: "secret_text" });
    },
  };
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const names = process.argv.slice(2);
  try {
    if (!names.length) throw new Error("name the settings to pass on");
    const values = names.map((name) => [name, clean(process.env[name])]);
    for (const [name, value] of values) checkSetting(name, value);
    const worker = await workerSecrets(process.env.CLOUDFLARE_API_TOKEN);
    for (const [name, value] of values) {
      await worker.put(name, value);
      console.log(`set ${name} on ${WORKER}`);
    }
  } catch (error) {
    console.error(`worker-secrets: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
