/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: `JwtAuthGuard`
 * 보호 계약: 계약
 * 검증 범위: Access Token Cookie가 없거나 비었거나 무효하면 401로 거부한다. 유효하면 `request.user`에 토큰의 id와 jti를 설정한다.
 *   production에서는 `__Host-access_token` Cookie만 읽는다.
 * 검증 제외: Route 연결 (HTTP Integration에서 확인), AuthService의 Prisma·dummy hash·Limiter (null 의존성으로 대체)
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { UnauthorizedException } from "@nestjs/common";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host.js";
import type { Request } from "express";
import type { AuthConfig } from "../auth.config.js";
import { AuthService } from "../auth.service.js";
import { createJwtService } from "../jwt.js";
import { JwtAuthGuard } from "./jwt-auth.guard.js";

const JWT_SECRET = "jwt-secret-for-tests-0123456789abcdef";
const USER_ID = "ERERERERQRGBERERERERAQ";

function configFor(isProduction: boolean): AuthConfig {
  return {
    nodeEnv: isProduction ? "production" : "development",
    isProduction,
    jwtSecret: JWT_SECRET,
    csrfSecret: "csrf-secret-for-tests-0123456789abcdef",
    webOrigins: ["http://localhost:3000"],
  };
}

// 토큰 검증은 DB, dummy hash, Limiter를 사용하지 않는다.
function authServiceWith(secret: string): AuthService {
  return new AuthService(null as never, createJwtService({ jwtSecret: secret }), "", null as never);
}

const authService = authServiceWith(JWT_SECRET);

function requestWith(cookies: Record<string, string> | undefined): Request {
  return { method: "GET", headers: {}, cookies } as unknown as Request;
}

function contextFor(request: Request): ExecutionContextHost {
  return new ExecutionContextHost([request, {}, undefined]);
}

function decodeJti(token: string): string {
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  return payload.jti as string;
}

describe("JwtAuthGuard", () => {
  test("rejects a missing, empty, or invalid access token cookie with 401", async () => {
    const guard = new JwtAuthGuard(configFor(false), authService);
    const foreignToken = await authServiceWith("another-jwt-secret-0123456789abcdef").issueAccessToken(USER_ID);

    const cookieCases: Array<Record<string, string> | undefined> = [
      undefined,
      {},
      { access_token: "" },
      { access_token: "not-a-jwt" },
      { access_token: foreignToken },
    ];
    for (const cookies of cookieCases) {
      const request = requestWith(cookies);
      try {
        await assert.rejects(
          guard.canActivate(contextFor(request)),
          (error) => error instanceof UnauthorizedException && error.getStatus() === 401,
        );
      } catch (failure) {
        throw new Error(`expected 401 for cookies ${JSON.stringify(cookies)}`, { cause: failure });
      }
      assert.equal(request.user, undefined);
    }
  });

  test("sets request.user to the token subject id and jti for a valid token", async () => {
    const guard = new JwtAuthGuard(configFor(false), authService);
    const token = await authService.issueAccessToken(USER_ID);
    const request = requestWith({ access_token: token });

    assert.equal(await guard.canActivate(contextFor(request)), true);
    assert.deepEqual(request.user, { id: USER_ID, jti: decodeJti(token) });
  });

  test("in production, reads only the __Host-access_token cookie", async () => {
    const guard = new JwtAuthGuard(configFor(true), authService);
    const token = await authService.issueAccessToken(USER_ID);

    await assert.rejects(
      guard.canActivate(contextFor(requestWith({ access_token: token }))),
      (error) => error instanceof UnauthorizedException,
    );

    const request = requestWith({ "__Host-access_token": token });
    assert.equal(await guard.canActivate(contextFor(request)), true);
    assert.deepEqual(request.user, { id: USER_ID, jti: decodeJti(token) });
  });
});
