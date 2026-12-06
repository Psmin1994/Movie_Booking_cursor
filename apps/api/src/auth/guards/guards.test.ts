import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import type { AuthConfig } from "../auth.config.js";
import { createCsrfBinding, createCsrfToken } from "../csrf.js";
import { CsrfGuard } from "./csrf.guard.js";
import { OriginGuard } from "./origin.guard.js";

const CONFIG: AuthConfig = {
  nodeEnv: "test",
  isProduction: false,
  jwtSecret: "test-jwt-secret-0123456789abcdef",
  csrfSecret: "test-csrf-secret-0123456789abcdef",
  webOrigins: ["http://localhost:3000"],
};

interface FakeRequest {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  cookies?: Record<string, unknown>;
}

function contextFor(request: FakeRequest): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function forbiddenCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof ForbiddenException);
    assert.equal(error.getStatus(), 403);
    return (error.getResponse() as { code: string }).code;
  }
  assert.fail("expected ForbiddenException");
}

describe("OriginGuard", () => {
  const guard = new OriginGuard(CONFIG);

  it("skips GET, HEAD, and OPTIONS", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      assert.equal(guard.canActivate(contextFor({ method, headers: {} })), true);
    }
  });

  it("allows POST from an allowlisted Origin or Referer", () => {
    assert.equal(guard.canActivate(contextFor({ method: "POST", headers: { origin: "http://localhost:3000" } })), true);
    assert.equal(guard.canActivate(contextFor({ method: "POST", headers: { referer: "http://localhost:3000/x" } })), true);
  });

  it("rejects POST with a missing or disallowed origin", () => {
    assert.equal(forbiddenCode(() => guard.canActivate(contextFor({ method: "POST", headers: {} }))), "ORIGIN_MISSING");
    assert.equal(
      forbiddenCode(() => guard.canActivate(contextFor({ method: "POST", headers: { origin: "http://evil.example" } }))),
      "ORIGIN_NOT_ALLOWED",
    );
    assert.equal(
      forbiddenCode(() => guard.canActivate(contextFor({ method: "POST", headers: { origin: "null" } }))),
      "ORIGIN_NOT_ALLOWED",
    );
  });
});

describe("CsrfGuard", () => {
  const guard = new CsrfGuard(CONFIG);
  const binding = createCsrfBinding();
  const token = createCsrfToken(CONFIG.csrfSecret, "anon", binding);

  it("skips GET, HEAD, and OPTIONS", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      assert.equal(guard.canActivate(contextFor({ method, headers: {} })), true);
    }
  });

  it("allows a valid anonymous token bound to the cookie", () => {
    const request = { method: "POST", headers: { "x-csrf-token": token }, cookies: { csrf_binding: binding } };
    assert.equal(guard.canActivate(contextFor(request)), true);
  });

  it("distinguishes each failure reason", () => {
    const cases: Array<[FakeRequest, string]> = [
      [{ method: "POST", headers: { "x-csrf-token": token } }, "CSRF_BINDING_MISSING"],
      [{ method: "POST", headers: { "x-csrf-token": token }, cookies: {} }, "CSRF_BINDING_MISSING"],
      [{ method: "POST", headers: { "x-csrf-token": token }, cookies: { csrf_binding: "anon" } }, "CSRF_BINDING_INVALID"],
      [{ method: "POST", headers: {}, cookies: { csrf_binding: binding } }, "CSRF_TOKEN_MISSING"],
      [{ method: "POST", headers: { "x-csrf-token": "" }, cookies: { csrf_binding: binding } }, "CSRF_TOKEN_MISSING"],
      [{ method: "POST", headers: { "x-csrf-token": "garbage" }, cookies: { csrf_binding: binding } }, "CSRF_TOKEN_INVALID"],
      [{ method: "POST", headers: { "x-csrf-token": [token, token] }, cookies: { csrf_binding: binding } }, "CSRF_TOKEN_INVALID"],
      [{ method: "POST", headers: { "x-csrf-token": token }, cookies: { csrf_binding: createCsrfBinding() } }, "CSRF_TOKEN_INVALID"],
      [
        {
          method: "POST",
          headers: { "x-csrf-token": createCsrfToken(CONFIG.csrfSecret, "auth", "AbCdEfGhIjKlMnOpQrStUv") },
          cookies: { csrf_binding: binding },
        },
        "CSRF_TOKEN_INVALID",
      ],
      [
        {
          method: "POST",
          headers: { "x-csrf-token": createCsrfToken(CONFIG.csrfSecret, "anon", binding, Math.floor(Date.now() / 1000) - 86_400) },
          cookies: { csrf_binding: binding },
        },
        "CSRF_TOKEN_EXPIRED",
      ],
    ];
    for (const [request, code] of cases) {
      assert.equal(forbiddenCode(() => guard.canActivate(contextFor(request))), code, code);
    }
  });

  it("reads the __Host- binding cookie in production", () => {
    const productionGuard = new CsrfGuard({ ...CONFIG, nodeEnv: "production", isProduction: true });
    const ok = { method: "POST", headers: { "x-csrf-token": token }, cookies: { "__Host-csrf_binding": binding } };
    assert.equal(productionGuard.canActivate(contextFor(ok)), true);

    const devName = { method: "POST", headers: { "x-csrf-token": token }, cookies: { csrf_binding: binding } };
    assert.equal(forbiddenCode(() => productionGuard.canActivate(contextFor(devName))), "CSRF_BINDING_MISSING");
  });

  it("does not echo request values in the error body", () => {
    const request = { method: "POST", headers: { "x-csrf-token": "garbage-token-value" }, cookies: { csrf_binding: binding } };
    try {
      guard.canActivate(contextFor(request));
      assert.fail("expected ForbiddenException");
    } catch (error) {
      const body = JSON.stringify((error as ForbiddenException).getResponse());
      assert.equal(body.includes("garbage-token-value"), false);
      assert.equal(body.includes(binding), false);
      assert.equal(body.includes(CONFIG.csrfSecret), false);
    }
  });
});
