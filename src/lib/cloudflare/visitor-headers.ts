/**
 * What the app may believe about a visitor on Cloudflare (docs/autofix/INFRA.md, "Cloudflare").
 *
 * The app reads the visitor's address from `x-forwarded-for` and `x-real-ip`, and its own public address
 * from `x-forwarded-host` and `x-forwarded-proto`. Vercel overwrites all four on every request. Cloudflare
 * passes on what the visitor sent (and adds to `x-forwarded-for`), so a visitor could choose the address
 * that the rate limits count. Only `cf-connecting-ip` is Cloudflare's own word. This does what Vercel did.
 */
export function withTrustedVisitorHeaders(request: Request): Request {
  const headers = new Headers(request.headers);
  const url = new URL(request.url);
  const address = headers.get("cf-connecting-ip")?.trim();
  for (const name of ["x-forwarded-for", "x-real-ip"]) {
    if (address) headers.set(name, address);
    else headers.delete(name);
  }
  headers.delete("forwarded");
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", url.protocol.replace(/:$/, ""));
  return new Request(request, { headers });
}

/** `www.` of the site's own address goes to the address without it, for good. Null for every other host. */
export function withoutWww(request: Request, siteUrl: string): Response | null {
  const site = new URL(siteUrl);
  const url = new URL(request.url);
  if (url.host !== `www.${site.host}`) return null;
  return Response.redirect(`${site.origin}${url.pathname}${url.search}`, 308);
}

/**
 * http:// goes to the same address on https, as Vercel did by itself. Null on https, and for a copy of the
 * site that itself runs on http (a local one).
 */
export function withoutHttp(request: Request, siteUrl: string): Response | null {
  const url = new URL(request.url);
  if (url.protocol !== "http:" || new URL(siteUrl).protocol !== "https:") return null;
  url.protocol = "https:";
  return Response.redirect(url.href, 308);
}

/** Browsers keep to https for two years, as Vercel told them on every reply. */
export function withTransportSecurity(response: Response): Response {
  // A reply without a body to copy (a WebSocket) is passed on as it is.
  if (response.status === 101) return response;
  const secured = new Response(response.body, response);
  if (!secured.headers.has("strict-transport-security")) secured.headers.set("strict-transport-security", "max-age=63072000");
  return secured;
}
