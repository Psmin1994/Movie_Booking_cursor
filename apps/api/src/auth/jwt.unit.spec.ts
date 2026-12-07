/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: Access Token 발급·검증 (`AuthService.issueAccessToken`, `verifyAccessToken`)
 * 보호 계약: 계약
 * 검증 범위: HS256 토큰은 `sub`, `jti`, `iat`, `exp`만 담고 수명은 3600초다. 토큰마다 jti가 다르다.
 *   변조, 다른 Secret, 만료, 무서명·비 HS256, claim 누락, 형식 오류 토큰은 모두 null이다.
 * 검증 제외: Prisma, dummy hash, Limiter (토큰 처리와 무관해 null 의존성으로 대체)
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, test } from "node:test";
import { AuthService } from "./auth.service.js";
import { createJwtService } from "./jwt.js";

const JWT_SECRET = "jwt-secret-for-tests-0123456789abcdef";
const OTHER_SECRET = "another-jwt-secret-0123456789abcdef";
const USER_ID = "ERERERERQRGBERERERERAQ";

// 토큰 발급과 검증은 DB, dummy hash, Limiter를 사용하지 않는다.
function createService(secret: string = JWT_SECRET): AuthService {
  return new AuthService(null as never, createJwtService({ jwtSecret: secret }), "", null as never);
}

function decodeSegment(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as Record<string, unknown>;
}

function encodeSegment(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signToken(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  secret: string,
  digest: "sha256" | "sha512" | null,
): string {
  const signingInput = `${encodeSegment(header)}.${encodeSegment(payload)}`;
  const signature =
    digest === null ? "" : createHmac(digest, secret).update(signingInput).digest("base64url");
  return `${signingInput}.${signature}`;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function validClaims(): Record<string, unknown> {
  const iat = nowSeconds();
  return { sub: USER_ID, jti: "manual-jti", iat, exp: iat + 3600 };
}

describe("access token issuance", () => {
  test("issues an HS256 token carrying only sub, jti, iat, and exp with a 3600-second lifetime", async () => {
    const token = await createService().issueAccessToken(USER_ID);
    const [header, payload] = token.split(".");

    assert.equal(decodeSegment(header).alg, "HS256");
    const claims = decodeSegment(payload);
    assert.deepEqual(Object.keys(claims).sort(), ["exp", "iat", "jti", "sub"]);
    assert.equal(claims.sub, USER_ID);
    assert.match(claims.jti as string, /^[A-Za-z0-9_-]{22}$/);
    assert.equal((claims.exp as number) - (claims.iat as number), 3600);
  });

  test("verifies an issued token back to its subject id and jti", async () => {
    const service = createService();
    const token = await service.issueAccessToken(USER_ID);
    const { jti } = decodeSegment(token.split(".")[1]);

    assert.deepEqual(await service.verifyAccessToken(token), { id: USER_ID, jti });
  });

  test("issues a different jti for each token", async () => {
    const service = createService();
    const first = decodeSegment((await service.issueAccessToken(USER_ID)).split(".")[1]);
    const second = decodeSegment((await service.issueAccessToken(USER_ID)).split(".")[1]);
    assert.notEqual(first.jti, second.jti);
  });
});

describe("access token rejection", () => {
  test("rejects tampered tokens and tokens signed with another secret", async () => {
    const service = createService();
    const token = await service.issueAccessToken(USER_ID);
    const [header, payload, signature] = token.split(".");
    const tamperedPayload = encodeSegment({ ...decodeSegment(payload), sub: "someone-else" });
    const foreignToken = await createService(OTHER_SECRET).issueAccessToken(USER_ID);

    for (const candidate of [
      `${header}.${tamperedPayload}.${signature}`,
      `${header}.${payload}.${foreignToken.split(".")[2]}`,
      foreignToken,
    ]) {
      assert.equal(await service.verifyAccessToken(candidate), null, candidate);
    }
  });

  test("rejects expired, unsigned, and non-HS256 tokens", async () => {
    const service = createService();
    // 대조군: 로컬 서명 함수가 만든 토큰을 서비스가 정상적으로 받아들이는지 먼저 확인한다.
    assert.notEqual(
      await service.verifyAccessToken(
        signToken({ alg: "HS256", typ: "JWT" }, validClaims(), JWT_SECRET, "sha256"),
      ),
      null,
    );

    const expired = { ...validClaims(), iat: nowSeconds() - 7200, exp: nowSeconds() - 1 };
    for (const candidate of [
      signToken({ alg: "HS256", typ: "JWT" }, expired, JWT_SECRET, "sha256"),
      signToken({ alg: "none", typ: "JWT" }, validClaims(), JWT_SECRET, null),
      signToken({ alg: "HS512", typ: "JWT" }, validClaims(), JWT_SECRET, "sha512"),
    ]) {
      assert.equal(await service.verifyAccessToken(candidate), null, candidate);
    }
  });

  test("rejects correctly signed tokens with missing or invalid claims", async () => {
    const service = createService();
    const variants: Array<Record<string, unknown>> = [
      { sub: undefined },
      { jti: undefined },
      { exp: undefined },
      { sub: "" },
      { jti: "" },
      { sub: 123 },
      { jti: 456 },
    ];
    for (const variant of variants) {
      const claims = { ...validClaims(), ...variant };
      const token = signToken({ alg: "HS256", typ: "JWT" }, claims, JWT_SECRET, "sha256");
      assert.equal(await service.verifyAccessToken(token), null, JSON.stringify(variant));
    }
  });

  test("rejects malformed token strings", async () => {
    const service = createService();
    for (const candidate of ["", "abc", "a.b", "a.b.c", "not.a.jwt.token"]) {
      assert.equal(await service.verifyAccessToken(candidate), null, candidate);
    }
  });
});
