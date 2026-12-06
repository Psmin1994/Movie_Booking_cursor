import "reflect-metadata";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { ForbiddenException, UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { PrismaService } from "../../database/prisma.service.js";
import type { AuthConfig } from "../auth.config.js";
import { AuthService } from "../auth.service.js";
import { createCsrfBinding, createCsrfToken } from "../csrf.js";
import { createJwtService } from "../jwt.js";
import { LoginAttemptLimiter } from "../login-attempt-limiter.js";
import { CsrfGuard, CsrfMode } from "./csrf.guard.js";
import { JwtAuthGuard } from "./jwt-auth.guard.js";
import { OriginGuard } from "./origin.guard.js";

const CONFIG: AuthConfig = {
  nodeEnv: "test",
  isProduction: false,
  jwtSecret: "test-jwt-secret-0123456789abcdef",
  csrfSecret: "test-csrf-secret-0123456789abcdef",
  webOrigins: ["http://localhost:3000"],
};
const USER_ID = "ERERERERQRGBERERERERAQ";

interface FakeRequest {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  cookies?: Record<string, unknown>;
  user?: { id: string; jti: string };
}

class Handlers {
  anonymous(): void {}

  @CsrfMode("authenticated")
  authenticated(): void {}

  @CsrfMode("auto")
  auto(): void {}
}

type Mode = "anonymous" | "authenticated" | "auto";

function contextFor(request: FakeRequest, mode: Mode = "anonymous"): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => Handlers.prototype[mode],
    getClass: () => Handlers,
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

async function forbiddenCodeAsync(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof ForbiddenException, String(error));
    assert.equal(error.getStatus(), 403);
    return (error.getResponse() as { code: string }).code;
  }
  assert.fail("expected ForbiddenException");
}

function createAuthService(): AuthService {
  return new AuthService(
    {} as PrismaService,
    createJwtService(CONFIG),
    "unused",
    new LoginAttemptLimiter(CONFIG.csrfSecret),
  );
}

function signManually(payload: object, secret = CONFIG.jwtSecret): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const data = `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}`;
  return `${data}.${crypto.createHmac("sha256", secret).update(data).digest("base64url")}`;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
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

describe("CsrfGuard (anonymous mode)", () => {
  const guard = new CsrfGuard(CONFIG, new Reflector(), createAuthService());
  const binding = createCsrfBinding();
  const token = createCsrfToken(CONFIG.csrfSecret, "anon", binding);

  it("skips GET, HEAD, and OPTIONS in every mode", async () => {
    for (const mode of ["anonymous", "authenticated", "auto"] as const) {
      for (const method of ["GET", "HEAD", "OPTIONS"]) {
        assert.equal(await guard.canActivate(contextFor({ method, headers: {} }, mode)), true);
      }
    }
  });

  it("allows a valid anonymous token bound to the cookie", async () => {
    const request = { method: "POST", headers: { "x-csrf-token": token }, cookies: { csrf_binding: binding } };
    assert.equal(await guard.canActivate(contextFor(request)), true);
  });

  it("distinguishes each failure reason", async () => {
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
          headers: { "x-csrf-token": createCsrfToken(CONFIG.csrfSecret, "anon", binding, nowSeconds() - 86_400) },
          cookies: { csrf_binding: binding },
        },
        "CSRF_TOKEN_EXPIRED",
      ],
    ];
    for (const [request, code] of cases) {
      assert.equal(await forbiddenCodeAsync(() => guard.canActivate(contextFor(request))), code, code);
    }
  });

  it("reads the __Host- binding cookie in production", async () => {
    const productionGuard = new CsrfGuard(
      { ...CONFIG, nodeEnv: "production", isProduction: true },
      new Reflector(),
      createAuthService(),
    );
    const ok = { method: "POST", headers: { "x-csrf-token": token }, cookies: { "__Host-csrf_binding": binding } };
    assert.equal(await productionGuard.canActivate(contextFor(ok)), true);

    const devName = { method: "POST", headers: { "x-csrf-token": token }, cookies: { csrf_binding: binding } };
    assert.equal(await forbiddenCodeAsync(() => productionGuard.canActivate(contextFor(devName))), "CSRF_BINDING_MISSING");
  });

  it("does not echo request values in the error body", async () => {
    const request = { method: "POST", headers: { "x-csrf-token": "garbage-token-value" }, cookies: { csrf_binding: binding } };
    await assert.rejects(guard.canActivate(contextFor(request)), (error: ForbiddenException) => {
      const body = JSON.stringify(error.getResponse());
      assert.equal(body.includes("garbage-token-value"), false);
      assert.equal(body.includes(binding), false);
      assert.equal(body.includes(CONFIG.csrfSecret), false);
      return true;
    });
  });
});

describe("CsrfGuard (authenticated mode)", () => {
  const guard = new CsrfGuard(CONFIG, new Reflector(), createAuthService());
  const user = { id: USER_ID, jti: "session-jti" };
  const authToken = createCsrfToken(CONFIG.csrfSecret, "auth", user.jti);

  it("allows an authenticated token bound to request.user.jti", async () => {
    const request = { method: "POST", headers: { "x-csrf-token": authToken }, user };
    assert.equal(await guard.canActivate(contextFor(request, "authenticated")), true);
  });

  it("rejects missing, anonymous, other-session, and expired tokens", async () => {
    const binding = createCsrfBinding();
    const cases: Array<[FakeRequest, string]> = [
      [{ method: "POST", headers: {}, user }, "CSRF_TOKEN_MISSING"],
      [
        {
          method: "POST",
          headers: { "x-csrf-token": createCsrfToken(CONFIG.csrfSecret, "anon", binding) },
          cookies: { csrf_binding: binding },
          user,
        },
        "CSRF_TOKEN_INVALID",
      ],
      [
        { method: "POST", headers: { "x-csrf-token": createCsrfToken(CONFIG.csrfSecret, "auth", "other-jti") }, user },
        "CSRF_TOKEN_INVALID",
      ],
      [
        {
          method: "POST",
          headers: { "x-csrf-token": createCsrfToken(CONFIG.csrfSecret, "auth", user.jti, nowSeconds() - 3600) },
          user,
        },
        "CSRF_TOKEN_EXPIRED",
      ],
    ];
    for (const [request, code] of cases) {
      assert.equal(await forbiddenCodeAsync(() => guard.canActivate(contextFor(request, "authenticated"))), code, code);
    }
  });

  it("fails closed with an internal error when JwtAuthGuard did not run", async () => {
    const request = { method: "POST", headers: { "x-csrf-token": authToken } };
    await assert.rejects(guard.canActivate(contextFor(request, "authenticated")), (error: Error) => {
      assert.equal(error instanceof ForbiddenException || error instanceof UnauthorizedException, false);
      assert.match(error.message, /JwtAuthGuard must run before/);
      return true;
    });
  });
});

describe("CsrfGuard (auto mode)", () => {
  const authService = createAuthService();
  const guard = new CsrfGuard(CONFIG, new Reflector(), authService);
  const binding = createCsrfBinding();
  const anonToken = createCsrfToken(CONFIG.csrfSecret, "anon", binding);

  async function session() {
    const accessToken = await authService.issueAccessToken(USER_ID);
    const subject = await authService.verifyAccessToken(accessToken);
    return { accessToken, authToken: createCsrfToken(CONFIG.csrfSecret, "auth", subject!.jti) };
  }

  it("requires the authenticated token when the access JWT is valid", async () => {
    const { accessToken, authToken } = await session();
    const ok = { method: "POST", headers: { "x-csrf-token": authToken }, cookies: { access_token: accessToken } };
    assert.equal(await guard.canActivate(contextFor(ok, "auto")), true);

    const anonymous = {
      method: "POST",
      headers: { "x-csrf-token": anonToken },
      cookies: { access_token: accessToken, csrf_binding: binding },
    };
    assert.equal(await forbiddenCodeAsync(() => guard.canActivate(contextFor(anonymous, "auto"))), "CSRF_TOKEN_INVALID");

    const missing = { method: "POST", headers: {}, cookies: { access_token: accessToken } };
    assert.equal(await forbiddenCodeAsync(() => guard.canActivate(contextFor(missing, "auto"))), "CSRF_TOKEN_MISSING");
  });

  it("falls back to the anonymous token without a usable access JWT", async () => {
    const expired = signManually({ sub: USER_ID, jti: "old", iat: nowSeconds() - 3601, exp: nowSeconds() - 1 });
    for (const cookies of [
      { csrf_binding: binding },
      { csrf_binding: binding, access_token: "" },
      { csrf_binding: binding, access_token: "not-a-jwt" },
      { csrf_binding: binding, access_token: expired },
    ]) {
      const request = { method: "POST", headers: { "x-csrf-token": anonToken }, cookies };
      assert.equal(await guard.canActivate(contextFor(request, "auto")), true, JSON.stringify(Object.keys(cookies)));
    }
  });

  it("rejects the anonymous path without a valid binding or token", async () => {
    const { authToken } = await session();
    const cases: Array<[FakeRequest, string]> = [
      [{ method: "POST", headers: { "x-csrf-token": anonToken }, cookies: {} }, "CSRF_BINDING_MISSING"],
      [{ method: "POST", headers: { "x-csrf-token": anonToken }, cookies: { csrf_binding: "anon" } }, "CSRF_BINDING_INVALID"],
      [{ method: "POST", headers: {}, cookies: { csrf_binding: binding } }, "CSRF_TOKEN_MISSING"],
      [{ method: "POST", headers: { "x-csrf-token": authToken }, cookies: { csrf_binding: binding } }, "CSRF_TOKEN_INVALID"],
    ];
    for (const [request, code] of cases) {
      assert.equal(await forbiddenCodeAsync(() => guard.canActivate(contextFor(request, "auto"))), code, code);
    }
  });

  it("propagates unexpected verification errors", async () => {
    const failure = new Error("unexpected");
    const failing = { verifyAccessToken: async () => { throw failure; } } as unknown as AuthService;
    const failingGuard = new CsrfGuard(CONFIG, new Reflector(), failing);
    const request = { method: "POST", headers: { "x-csrf-token": anonToken }, cookies: { access_token: "x", csrf_binding: binding } };
    await assert.rejects(failingGuard.canActivate(contextFor(request, "auto")), (error) => error === failure);
  });
});

describe("JwtAuthGuard", () => {
  const authService = createAuthService();
  const guard = new JwtAuthGuard(CONFIG, authService);

  async function expectUnauthorized(cookies: Record<string, unknown> | undefined): Promise<void> {
    const request: FakeRequest = { method: "GET", headers: {}, cookies };
    await assert.rejects(guard.canActivate(contextFor(request)), (error) => {
      assert.ok(error instanceof UnauthorizedException);
      const body = JSON.stringify(error.getResponse());
      for (const value of Object.values(cookies ?? {})) {
        if (typeof value === "string" && value !== "") assert.equal(body.includes(value), false);
      }
      assert.equal(body.includes(CONFIG.jwtSecret), false);
      return true;
    });
    assert.equal(request.user, undefined);
  }

  it("sets request.user from a valid access cookie", async () => {
    const accessToken = await authService.issueAccessToken(USER_ID);
    const request: FakeRequest = { method: "GET", headers: {}, cookies: { access_token: accessToken } };

    assert.equal(await guard.canActivate(contextFor(request)), true);
    assert.equal(request.user?.id, USER_ID);
    assert.match(request.user?.jti ?? "", /^[A-Za-z0-9_-]{22}$/);
  });

  it("returns 401 when the access cookie is missing or empty", async () => {
    await expectUnauthorized(undefined);
    await expectUnauthorized({});
    await expectUnauthorized({ access_token: "" });
  });

  it("returns 401 for expired, forged, and malformed tokens", async () => {
    const valid = await authService.issueAccessToken(USER_ID);
    const [header, , signature] = valid.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: "attacker", jti: "j", iat: nowSeconds(), exp: nowSeconds() + 600 }),
    ).toString("base64url");

    await expectUnauthorized({ access_token: signManually({ sub: USER_ID, jti: "j", iat: nowSeconds() - 3601, exp: nowSeconds() - 1 }) });
    await expectUnauthorized({ access_token: `${header}.${forgedPayload}.${signature}` });
    await expectUnauthorized({ access_token: signManually({ sub: USER_ID, jti: "j", exp: nowSeconds() + 600 }, "other-jwt-secret-0123456789abcdef") });
    await expectUnauthorized({ access_token: "not-a-jwt" });
    await expectUnauthorized({ access_token: "a.b.c" });
  });

  it("uses the __Host- access cookie in production", async () => {
    const productionGuard = new JwtAuthGuard({ ...CONFIG, nodeEnv: "production", isProduction: true }, authService);
    const accessToken = await authService.issueAccessToken(USER_ID);

    const ok: FakeRequest = { method: "GET", headers: {}, cookies: { "__Host-access_token": accessToken } };
    assert.equal(await productionGuard.canActivate(contextFor(ok)), true);

    const devName: FakeRequest = { method: "GET", headers: {}, cookies: { access_token: accessToken } };
    await assert.rejects(productionGuard.canActivate(contextFor(devName)), UnauthorizedException);
  });

  it("propagates unexpected verification errors instead of returning 401", async () => {
    const failure = new Error("unexpected");
    const failing = { verifyAccessToken: async () => { throw failure; } } as unknown as AuthService;
    const failingGuard = new JwtAuthGuard(CONFIG, failing);
    const request: FakeRequest = { method: "GET", headers: {}, cookies: { access_token: "x" } };
    await assert.rejects(failingGuard.canActivate(contextFor(request)), (error) => error === failure);
  });
});
