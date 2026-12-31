import { describe, expect, it } from "vitest";
import { withTrustedVisitorHeaders } from "@/lib/cloudflare/visitor-headers";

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
