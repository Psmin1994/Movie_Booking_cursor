/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: `CsrfGuard` (anonymous, authenticated, auto mode)
 * 보호 계약: 계약
 * 검증 범위: 안전한 메서드는 통과시키고, anonymous mode는 binding Cookie에 묶인 토큰만 허용하며 실패 원인마다 고유한 403 code를 반환한다.
 *   오류 응답에는 요청 값이나 Secret이 없다. authenticated mode는 세션 jti에 묶인 토큰만 허용한다.
 *   auto mode는 유효한 JWT가 있으면 authenticated 토큰을 요구하고, 없거나 무효·만료면 anonymous 검증으로 처리한다.
 * 검증 제외: Route의 `CsrfMode` 연결 (HTTP Integration에서 확인), AuthService의 Prisma·dummy hash·Limiter (null 의존성으로 대체)
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, test } from "node:test";
import { ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host.js";
import type { Request } from "express";
import type { AuthConfig } from "../auth.config.js";
import { AuthService } from "../auth.service.js";
import { createCsrfBinding, createCsrfToken } from "../csrf.js";
import { createJwtService } from "../jwt.js";
import { CsrfGuard, CsrfMode } from "./csrf.guard.js";

const JWT_SECRET = "jwt-secret-for-tests-0123456789abcdef";
const CSRF_SECRET = "csrf-secret-for-tests-0123456789abcdef";
const USER_ID = "ERERERERQRGBERERERERAQ";

const CONFIG: AuthConfig = {
  nodeEnv: "development",
  isProduction: false,
  jwtSecret: JWT_SECRET,
  csrfSecret: CSRF_SECRET,
  webOrigins: ["http://localhost:3000"],
};

// 토큰 검증은 DB, dummy hash, Limiter를 사용하지 않는다.
const authService = new AuthService(
  null as never,
  createJwtService({ jwtSecret: JWT_SECRET }),
  "",
  null as never,
);
const guard = new CsrfGuard(CONFIG, new Reflector(), authService);

class Routes {
  anonymous(): void {}

  @CsrfMode("authenticated")
  authenticated(): void {}

  @CsrfMode("auto")
  auto(): void {}
}

type Mode = "anonymous" | "authenticated" | "auto";

interface RequestParts {
  method?: string;
  cookies?: Record<string, string>;
  token?: string;
  user?: { id: string; jti: string };
}

function requestFrom(parts: RequestParts): Request {
  return {
    method: parts.method ?? "POST",
    headers: parts.token === undefined ? {} : { "x-csrf-token": parts.token },
    cookies: parts.cookies ?? {},
    user: parts.user,
  } as unknown as Request;
}

function contextFor(mode: Mode, parts: RequestParts): ExecutionContextHost {
  return new ExecutionContextHost([requestFrom(parts), {}, undefined], Routes, Routes.prototype[mode]);
}

async function rejectionOf(mode: Mode, parts: RequestParts): Promise<ForbiddenException> {
  let caught: unknown;
  await assert.rejects(
    async () => guard.canActivate(contextFor(mode, parts)),
    (error) => {
      caught = error;
      return error instanceof ForbiddenException;
    },
  );
  return caught as ForbiddenException;
}

async function rejectionCode(mode: Mode, parts: RequestParts): Promise<string> {
  const error = await rejectionOf(mode, parts);
  return (error.getResponse() as { code: string }).code;
}

function jtiOf(token: string): string {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).jti as string;
}

function expiredAccessToken(): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: USER_ID, jti: "expired-jti", iat: now - 7200, exp: now - 3600 })}`;
  return `${input}.${createHmac("sha256", JWT_SECRET).update(input).digest("base64url")}`;
}

describe("CsrfGuard in anonymous mode", () => {
  test("allows safe methods without a binding or token", async () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      assert.equal(await guard.canActivate(contextFor("anonymous", { method })), true, method);
    }
  });

  test("allows a valid anonymous token bound to the csrf_binding cookie", async () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(CSRF_SECRET, "anon", binding);

    assert.equal(
      await guard.canActivate(contextFor("anonymous", { cookies: { csrf_binding: binding }, token })),
      true,
    );
  });

  test("rejects each failure with its own 403 code", async () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(CSRF_SECRET, "anon", binding);
    const expired = createCsrfToken(CSRF_SECRET, "anon", binding, Math.floor(Date.now() / 1000) - 24 * 60 * 60 - 1);
    const cookies = { csrf_binding: binding };

    const cases: Array<[RequestParts, string]> = [
      [{ token }, "CSRF_BINDING_MISSING"],
      [{ cookies: { csrf_binding: "" }, token }, "CSRF_BINDING_MISSING"],
      [{ cookies: { csrf_binding: "not-a-binding" }, token }, "CSRF_BINDING_INVALID"],
      [{ cookies }, "CSRF_TOKEN_MISSING"],
      [{ cookies, token: "" }, "CSRF_TOKEN_MISSING"],
      [{ cookies: { csrf_binding: createCsrfBinding() }, token }, "CSRF_TOKEN_INVALID"],
      [{ cookies, token: "garbage" }, "CSRF_TOKEN_INVALID"],
      [{ cookies, token: expired }, "CSRF_TOKEN_EXPIRED"],
    ];
    for (const [parts, code] of cases) {
      assert.equal(await rejectionCode("anonymous", parts), code, code);
    }
  });

  test("returns only a fixed code and message, without request values or the secret", async () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(CSRF_SECRET, "anon", createCsrfBinding());

    const error = await rejectionOf("anonymous", { cookies: { csrf_binding: binding }, token });
    const body = error.getResponse() as Record<string, unknown>;
    const serialized = JSON.stringify(body);

    assert.deepEqual(Object.keys(body).sort(), ["code", "error", "message", "statusCode"]);
    assert.equal(body.statusCode, 403);
    for (const secretOrInput of [binding, token, CSRF_SECRET]) {
      assert.equal(serialized.includes(secretOrInput), false);
    }
  });
});

describe("CsrfGuard in authenticated mode", () => {
  const user = { id: USER_ID, jti: "session-jti" };

  test("allows a token bound to the authenticated session jti", async () => {
    const token = createCsrfToken(CSRF_SECRET, "auth", user.jti);
    assert.equal(await guard.canActivate(contextFor("authenticated", { user, token })), true);
  });

  test("rejects an anonymous token even with a valid binding cookie", async () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(CSRF_SECRET, "anon", binding);
    assert.equal(
      await rejectionCode("authenticated", { user, cookies: { csrf_binding: binding }, token }),
      "CSRF_TOKEN_INVALID",
    );
  });

  test("rejects a token bound to a different jti", async () => {
    const token = createCsrfToken(CSRF_SECRET, "auth", "other-session-jti");
    assert.equal(await rejectionCode("authenticated", { user, token }), "CSRF_TOKEN_INVALID");
  });
});

describe("CsrfGuard in auto mode", () => {
  test("requires an authenticated token when the access cookie holds a valid JWT", async () => {
    const accessToken = await authService.issueAccessToken(USER_ID);
    const binding = createCsrfBinding();
    const cookies = { access_token: accessToken, csrf_binding: binding };

    const authToken = createCsrfToken(CSRF_SECRET, "auth", jtiOf(accessToken));
    assert.equal(await guard.canActivate(contextFor("auto", { cookies, token: authToken })), true);

    const anonToken = createCsrfToken(CSRF_SECRET, "anon", binding);
    assert.equal(await rejectionCode("auto", { cookies, token: anonToken }), "CSRF_TOKEN_INVALID");
  });

  test("falls back to anonymous verification when the access cookie is missing, invalid, or expired", async () => {
    const binding = createCsrfBinding();
    const anonToken = createCsrfToken(CSRF_SECRET, "anon", binding);

    const accessCookies: Array<Record<string, string>> = [
      {},
      { access_token: "" },
      { access_token: "not-a-jwt" },
      { access_token: expiredAccessToken() },
    ];
    for (const accessCookie of accessCookies) {
      const cookies = { ...accessCookie, csrf_binding: binding };
      assert.equal(
        await guard.canActivate(contextFor("auto", { cookies, token: anonToken })),
        true,
        JSON.stringify(accessCookie),
      );
      const authToken = createCsrfToken(CSRF_SECRET, "auth", "expired-jti");
      assert.equal(
        await rejectionCode("auto", { cookies, token: authToken }),
        "CSRF_TOKEN_INVALID",
        JSON.stringify(accessCookie),
      );
    }
  });
});
