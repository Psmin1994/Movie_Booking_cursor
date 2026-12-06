import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkRequestOrigin, createCorsOptions, isSafeMethod } from "./origin.js";

const ALLOWED = ["http://localhost:3000", "http://localhost:4100"];

describe("checkRequestOrigin", () => {
  it("allows an Origin header on the allowlist", () => {
    for (const origin of ALLOWED) {
      assert.deepEqual(checkRequestOrigin({ origin }, ALLOWED), { allowed: true });
    }
  });

  it("rejects origins not on the allowlist", () => {
    for (const origin of [
      "http://evil.example",
      "https://localhost:3000",
      "http://localhost:3001",
      "http://127.0.0.1:3000",
      "http://localhost:3000.evil.example",
    ]) {
      assert.deepEqual(checkRequestOrigin({ origin }, ALLOWED), { allowed: false, code: "ORIGIN_NOT_ALLOWED" }, origin);
    }
  });

  it('rejects Origin "null" without falling back to Referer', () => {
    assert.deepEqual(
      checkRequestOrigin({ origin: "null", referer: "http://localhost:3000/page" }, ALLOWED),
      { allowed: false, code: "ORIGIN_NOT_ALLOWED" },
    );
  });

  it("rejects Origin headers that are not a serialized origin", () => {
    for (const origin of ["", "http://localhost:3000/", "http://localhost:3000/path", "HTTP://LOCALHOST:3000", "localhost:3000", "*"]) {
      assert.deepEqual(checkRequestOrigin({ origin }, ALLOWED), { allowed: false, code: "ORIGIN_NOT_ALLOWED" }, origin);
    }
  });

  it("rejects repeated Origin headers", () => {
    assert.deepEqual(checkRequestOrigin({ origin: ALLOWED }, ALLOWED), { allowed: false, code: "ORIGIN_NOT_ALLOWED" });
  });

  it("falls back to the Referer origin when Origin is absent", () => {
    assert.deepEqual(checkRequestOrigin({ referer: "http://localhost:3000/movies/1?x=1#y" }, ALLOWED), { allowed: true });
    assert.deepEqual(checkRequestOrigin({ referer: "http://localhost:4100/api/docs" }, ALLOWED), { allowed: true });
  });

  it("rejects disallowed or malformed Referer values", () => {
    for (const referer of ["http://evil.example/page", "not a url", "", "null", "file:///etc/passwd", "ftp://localhost:3000/"]) {
      assert.deepEqual(checkRequestOrigin({ referer }, ALLOWED), { allowed: false, code: "ORIGIN_NOT_ALLOWED" }, referer);
    }
  });

  it("rejects requests without Origin and Referer", () => {
    assert.deepEqual(checkRequestOrigin({}, ALLOWED), { allowed: false, code: "ORIGIN_MISSING" });
  });
});

describe("isSafeMethod", () => {
  it("treats GET, HEAD, OPTIONS as safe in any case", () => {
    for (const method of ["GET", "HEAD", "OPTIONS", "get", "options"]) {
      assert.equal(isSafeMethod(method), true, method);
    }
  });

  it("treats state-changing methods as unsafe", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "post"]) {
      assert.equal(isSafeMethod(method), false, method);
    }
  });
});

describe("createCorsOptions", () => {
  it("uses the explicit allowlist with credentials and the approved methods and headers", () => {
    const options = createCorsOptions(ALLOWED);
    assert.deepEqual(options, {
      origin: ALLOWED,
      credentials: true,
      methods: ["GET", "HEAD", "POST"],
      allowedHeaders: ["Content-Type", "X-CSRF-Token"],
      exposedHeaders: ["Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"],
    });
    assert.notEqual(options.origin, ALLOWED);
  });
});
