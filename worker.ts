/**
 * The Worker (docs/autofix/INFRA.md, "Cloudflare"): the app as OpenNext builds it, headers a visitor can't
 * forge, what Vercel added to every reply, and the clock for the daily jobs. Cloudflare calls `scheduled` at the times in wrangler.jsonc.
 */
// @ts-expect-error: exists once `pnpm build:cloudflare` has run
import app from "./.open-next/worker.js";
import { withTransportSecurity, withTrustedVisitorHeaders, withoutHttp, withoutWww } from "./src/lib/cloudflare/visitor-headers";

type Env = { NEXT_PUBLIC_SITE_URL: string; CRON_SECRET: string };
type Context = { waitUntil(promise: Promise<unknown>): void; passThroughOnException(): void };

const worker = {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const response =
      withoutWww(request, env.NEXT_PUBLIC_SITE_URL) ??
      withoutHttp(request, env.NEXT_PUBLIC_SITE_URL) ??
      (await app.fetch(withTrustedVisitorHeaders(request), env, ctx));
    return withTransportSecurity(response);
  },

  async scheduled(_event: { cron: string }, env: Env, ctx: Context): Promise<void> {
    const request = new Request(new URL("/api/cron/daily", env.NEXT_PUBLIC_SITE_URL), {
      headers: { authorization: `Bearer ${env.CRON_SECRET}` },
    });
    const response: Response = await app.fetch(request, env, ctx);
    // Reading the reply to its end keeps the work inside this call; a failure shows in the Worker's logs.
    const body = await response.text();
    if (!response.ok) throw new Error(`The daily jobs answered ${response.status}: ${body.slice(0, 200)}`);
  },
};

export default worker;
