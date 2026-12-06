import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accessTokenCookie, clearCookieOptions, csrfBindingCookie } from "./cookie.js";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

describe("accessTokenCookie", () => {
  it("uses access_token without Secure in development and test", () => {
    assert.deepEqual(accessTokenCookie({ isProduction: false }), {
      name: "access_token",
      options: { httpOnly: true, secure: false, sameSite: "lax", path: "/", maxAge: 3_600_000 },
    });
  });

  it("uses the __Host- prefix with Secure in production", () => {
    assert.deepEqual(accessTokenCookie({ isProduction: true }), {
      name: "__Host-access_token",
      options: { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 3_600_000 },
    });
  });
});

describe("csrfBindingCookie", () => {
  it("uses csrf_binding without Secure and a 7 day Max-Age in development and test", () => {
    assert.deepEqual(csrfBindingCookie({ isProduction: false }), {
      name: "csrf_binding",
      options: { httpOnly: true, secure: false, sameSite: "lax", path: "/", maxAge: SEVEN_DAYS_MS },
    });
  });

  it("uses the __Host- prefix with Secure in production", () => {
    assert.deepEqual(csrfBindingCookie({ isProduction: true }), {
      name: "__Host-csrf_binding",
      options: { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: SEVEN_DAYS_MS },
    });
  });
});

describe("cookie policy", () => {
  it("never sets a Domain attribute", () => {
    for (const isProduction of [false, true]) {
      for (const cookie of [accessTokenCookie({ isProduction }), csrfBindingCookie({ isProduction })]) {
        assert.equal("domain" in cookie.options, false);
      }
    }
  });

  it("clears with the same attributes except Max-Age", () => {
    for (const isProduction of [false, true]) {
      const cookie = csrfBindingCookie({ isProduction });
      assert.deepEqual(clearCookieOptions(cookie), {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        path: "/",
      });
    }
  });
});
