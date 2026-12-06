import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accessTokenCookie } from "./cookie.js";

describe("accessTokenCookie", () => {
  it("uses access_token without Secure in development and test", () => {
    assert.deepEqual(accessTokenCookie({ isProduction: false }), {
      name: "access_token",
      options: {
        httpOnly: true,
        secure: false,
        sameSite: "lax",
        path: "/",
        maxAge: 3_600_000,
      },
    });
  });

  it("uses the __Host- prefix with Secure in production", () => {
    assert.deepEqual(accessTokenCookie({ isProduction: true }), {
      name: "__Host-access_token",
      options: {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: 3_600_000,
      },
    });
  });

  it("never sets a Domain attribute", () => {
    for (const isProduction of [false, true]) {
      assert.equal("domain" in accessTokenCookie({ isProduction }).options, false);
    }
  });
});
