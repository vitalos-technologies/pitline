import { describe, expect, it } from "vitest";
import { withTransportSecurity, withTrustedVisitorHeaders, withoutHttp, withoutWww } from "@/lib/cloudflare/visitor-headers";

const request = (headers: Record<string, string>, init: RequestInit = {}) =>
  new Request("https://hartley-road.pitline.co.uk/api/enquiries?x=1", { ...init, headers });

describe("withTrustedVisitorHeaders", () => {
  it("believes only Cloudflare about the visitor's address", () => {
    const { headers } = withTrustedVisitorHeaders(
      request({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "1.1.1.1, 203.0.113.9", "x-real-ip": "1.1.1.1", forwarded: "for=1.1.1.1" }),
    );
    expect(headers.get("x-forwarded-for")).toBe("203.0.113.9");
    expect(headers.get("x-real-ip")).toBe("203.0.113.9");
    expect(headers.has("forwarded")).toBe(false);
  });

  it("drops an address nobody vouches for", () => {
    const { headers } = withTrustedVisitorHeaders(request({ "x-forwarded-for": "1.1.1.1", "x-real-ip": "1.1.1.1" }));
    expect(headers.has("x-forwarded-for")).toBe(false);
    expect(headers.has("x-real-ip")).toBe(false);
  });

  it("takes the host and protocol from the request itself", () => {
    const { headers } = withTrustedVisitorHeaders(request({ "x-forwarded-host": "other-garage.pitline.co.uk", "x-forwarded-proto": "http" }));
    expect(headers.get("x-forwarded-host")).toBe("hartley-road.pitline.co.uk");
    expect(headers.get("x-forwarded-proto")).toBe("https");
  });

  it("keeps the method, the address and the body", async () => {
    const sent = withTrustedVisitorHeaders(request({ "content-type": "text/plain" }, { method: "POST", body: "hello" }));
    expect([sent.method, sent.url, sent.headers.get("content-type"), await sent.text()]).toEqual([
      "POST", "https://hartley-road.pitline.co.uk/api/enquiries?x=1", "text/plain", "hello",
    ]);
  });
});

describe("withoutWww", () => {
  const site = "https://pitline.co.uk";

  it("sends www to the plain address, with the same path and query", () => {
    const reply = withoutWww(new Request("https://www.pitline.co.uk/contact?from=ad"), site);
    expect([reply?.status, reply?.headers.get("location")]).toEqual([308, "https://pitline.co.uk/contact?from=ad"]);
  });

  it("never sends anybody to another site", () => {
    expect(withoutWww(new Request("https://www.pitline.co.uk//evil.example/x"), site)?.headers.get("location")).toBe("https://pitline.co.uk//evil.example/x");
  });

  it("leaves the site itself and the garages alone", () => {
    for (const url of ["https://pitline.co.uk/", "https://hartley-road.pitline.co.uk/", "https://www.theirgarage.co.uk/"]) {
      expect(withoutWww(new Request(url), site)).toBeNull();
    }
  });
});

describe("withoutHttp", () => {
  const goesTo = (url: string, site = "https://pitline.co.uk") => withoutHttp(new Request(url), site)?.headers.get("location") ?? null;

  it("sends http to https on the same host, garages included, with the path and query", () => {
    expect(goesTo("http://pitline.co.uk/")).toBe("https://pitline.co.uk/");
    expect(goesTo("http://hartley-road.pitline.co.uk/book?x=1")).toBe("https://hartley-road.pitline.co.uk/book?x=1");
    expect(withoutHttp(new Request("http://pitline.co.uk/"), "https://pitline.co.uk")?.status).toBe(308);
  });

  it("leaves https and a local copy alone", () => {
    expect(goesTo("https://pitline.co.uk/")).toBeNull();
    expect(goesTo("http://hartley-road.localhost:3000/", "http://localhost:3000")).toBeNull();
  });
});

describe("withTransportSecurity", () => {
  it("adds the header and keeps the rest of the reply, every cookie included", async () => {
    const headers = new Headers({ "content-type": "text/plain" });
    headers.append("set-cookie", "a=1");
    headers.append("set-cookie", "b=2");
    const reply = withTransportSecurity(new Response("hello", { status: 201, headers }));
    expect([reply.status, reply.headers.get("strict-transport-security"), reply.headers.getSetCookie(), await reply.text()]).toEqual([201, "max-age=63072000", ["a=1", "b=2"], "hello"]);
  });

  it("does not replace a stricter one", () => {
    const strict = "max-age=63072000; includeSubDomains; preload";
    expect(withTransportSecurity(new Response(null, { headers: { "strict-transport-security": strict } })).headers.get("strict-transport-security")).toBe(strict);
  });
});
