import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error: a plain script without types
import { checkSetting, workerSecrets } from "../../scripts/ci/worker-secrets.mjs";

const reply = (result: unknown, status = 200) => new Response(JSON.stringify(status === 200 ? { result } : { errors: [{ code: 10000, message: "Authentication error" }] }), { status });

afterEach(() => vi.unstubAllGlobals());

describe("the Worker's secrets", () => {
  it("refuses a value that can't be right, without repeating it", () => {
    expect(() => checkSetting("SUPERADMIN_ORIGIN", "https://admin.example/path")).toThrow("SUPERADMIN_ORIGIN must be https://<host> with no path");
    expect(() => checkSetting("VOICE_RELAY_SECRET", "too-short-value")).toThrow(/^VOICE_RELAY_SECRET must be at least 32 characters$/);
    expect(() => checkSetting("VOICE_RELAY_URL", "")).toThrow("VOICE_RELAY_URL is not set");
    expect(() => checkSetting("VOICE_RELAY_URL", "wss://voice.example/relay")).not.toThrow();
  });

  it("sends the value to the Worker in the body only", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply([{ id: "account" }]))
      .mockResolvedValueOnce(reply([{ name: "CRON_SECRET", type: "secret_text" }]))
      .mockResolvedValueOnce(reply({}));
    vi.stubGlobal("fetch", fetch);
    const worker = await workerSecrets("token");
    expect([...worker.names]).toEqual(["CRON_SECRET"]);
    await worker.put("STRIPE_BILLING_WEBHOOK_SECRET", "whsec_value");
    const [url, init] = fetch.mock.calls[2] as [string, RequestInit];
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/account/workers/scripts/pitline-web/secrets");
    expect([init.method, JSON.parse(String(init.body))]).toEqual(["PUT", { name: "STRIPE_BILLING_WEBHOOK_SECRET", text: "whsec_value", type: "secret_text" }]);
  });

  it("stops when the key reaches no account, or Cloudflare refuses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply([])));
    await expect(workerSecrets("token")).rejects.toThrow("reaches 0 accounts");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply(null, 403)));
    await expect(workerSecrets("token")).rejects.toThrow("Cloudflare answered 403: 10000 Authentication error");
  });
});
