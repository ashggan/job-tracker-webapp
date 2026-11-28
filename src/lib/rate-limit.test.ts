import { describe, expect, it } from "vitest";
import { getVercelClientIp } from "@/lib/rate-limit";

describe("getVercelClientIp", () => {
  it("reads a valid Vercel client IP", () => {
    const headers = new Headers({ "x-vercel-forwarded-for": "203.0.113.7" });

    expect(getVercelClientIp(headers)).toBe("203.0.113.7");
  });

  it("uses Vercel's forwarded address and ignores generic forwarding headers", () => {
    const headers = new Headers({
      "x-vercel-forwarded-for": "2001:db8::1, 203.0.113.7",
      "x-forwarded-for": "198.51.100.4",
    });

    expect(getVercelClientIp(headers)).toBe("2001:db8::1");
  });

  it("returns null when the Vercel IP header is missing or invalid", () => {
    expect(getVercelClientIp(new Headers({ "x-forwarded-for": "203.0.113.7" }))).toBeNull();
    expect(
      getVercelClientIp(new Headers({ "x-vercel-forwarded-for": "not-an-ip" }))
    ).toBeNull();
  });
});
