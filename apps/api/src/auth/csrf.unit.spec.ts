/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: CSRF Token (`createCsrfToken`, `verifyCsrfToken`)
 * 보호 계약: 계약
 * 검증 범위: anonymous 토큰은 binding에, authenticated 토큰은 세션 jti에 묶여 검증된다. 다른 binding·kind·Secret,
 *   변조, 미래 발급, 형식 오류는 invalid다. 수명은 anonymous 24시간, authenticated 60분이며 위조 토큰은 만료가 아닌 invalid다.
 * 검증 제외: 실제 시계 (`nowSeconds` 인자로 고정)
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createCsrfBinding, createCsrfToken, verifyCsrfToken } from "./csrf.js";

const SECRET = "csrf-secret-for-tests-0123456789abcdef";
const OTHER_SECRET = "another-csrf-secret-0123456789abcdef";
const NOW = 1_800_000_000;
const JTI = "session-jti_123";
const ANON_TTL = 24 * 60 * 60;
const AUTH_TTL = 60 * 60;

const TOKEN_FORMAT = /^v1\.(anon|auth)\.\d+\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;
const VALID = { valid: true };
const INVALID = { valid: false, reason: "invalid" };
const EXPIRED = { valid: false, reason: "expired" };

function replacePart(token: string, index: number, value: string): string {
  const parts = token.split(".");
  parts[index] = value;
  return parts.join(".");
}

// segment 중간의 문자 하나를 바꿔, 형식은 유지한 채 값만 변조한다.
function flipMiddleChar(segment: string): string {
  const middle = Math.floor(segment.length / 2);
  const replacement = segment[middle] === "A" ? "B" : "A";
  return segment.slice(0, middle) + replacement + segment.slice(middle + 1);
}

describe("CSRF token issuance and verification", () => {
  test("verifies an anonymous token bound to its binding", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW);

    assert.match(token, TOKEN_FORMAT);
    assert.ok(token.startsWith(`v1.anon.${NOW}.`));
    assert.deepEqual(verifyCsrfToken(SECRET, token, "anon", binding, NOW), VALID);
  });

  test("verifies an authenticated token bound to the session jti", () => {
    const token = createCsrfToken(SECRET, "auth", JTI, NOW);

    assert.match(token, TOKEN_FORMAT);
    assert.ok(token.startsWith(`v1.auth.${NOW}.`));
    assert.deepEqual(verifyCsrfToken(SECRET, token, "auth", JTI, NOW), VALID);
  });
});

describe("CSRF token rejection", () => {
  test("rejects tokens checked against another binding, kind, or secret", () => {
    const binding = createCsrfBinding();
    const anonToken = createCsrfToken(SECRET, "anon", binding, NOW);
    const authToken = createCsrfToken(SECRET, "auth", JTI, NOW);

    const cases: Array<[label: string, result: ReturnType<typeof verifyCsrfToken>]> = [
      ["other binding", verifyCsrfToken(SECRET, anonToken, "anon", createCsrfBinding(), NOW)],
      ["other jti", verifyCsrfToken(SECRET, authToken, "auth", "other-jti", NOW)],
      ["anon token as auth", verifyCsrfToken(SECRET, anonToken, "auth", binding, NOW)],
      ["auth token as anon", verifyCsrfToken(SECRET, authToken, "anon", binding, NOW)],
      ["other secret", verifyCsrfToken(OTHER_SECRET, anonToken, "anon", binding, NOW)],
    ];
    for (const [label, result] of cases) {
      assert.deepEqual(result, INVALID, label);
    }
  });

  test("rejects tokens with a tampered MAC, nonce, iat, or kind", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW);
    const [, , iat, nonce, mac] = token.split(".");

    for (const tampered of [
      replacePart(token, 4, flipMiddleChar(mac)),
      replacePart(token, 3, flipMiddleChar(nonce)),
      replacePart(token, 2, String(Number(iat) - 1)),
      replacePart(token, 1, "auth"),
    ]) {
      assert.deepEqual(verifyCsrfToken(SECRET, tampered, "anon", binding, NOW), INVALID, tampered);
    }
  });

  test("rejects a token issued in the future", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW + 10);
    assert.deepEqual(verifyCsrfToken(SECRET, token, "anon", binding, NOW), INVALID);
  });

  test("rejects malformed tokens and non-string values", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW);

    for (const candidate of [
      "",
      "v1.anon",
      replacePart(token, 0, "v2"),
      `${token}.extra`,
      replacePart(token, 2, `0${NOW}`),
      replacePart(token, 3, "short"),
      undefined,
      null,
      42,
      [token],
    ]) {
      assert.deepEqual(
        verifyCsrfToken(SECRET, candidate, "anon", binding, NOW),
        INVALID,
        String(candidate),
      );
    }
  });
});

describe("CSRF token lifetime", () => {
  test("anonymous tokens are valid until 24 hours after issuance", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW);

    assert.deepEqual(verifyCsrfToken(SECRET, token, "anon", binding, NOW + ANON_TTL - 1), VALID);
    assert.deepEqual(verifyCsrfToken(SECRET, token, "anon", binding, NOW + ANON_TTL), EXPIRED);
  });

  test("authenticated tokens are valid until 60 minutes after issuance", () => {
    const token = createCsrfToken(SECRET, "auth", JTI, NOW);

    assert.deepEqual(verifyCsrfToken(SECRET, token, "auth", JTI, NOW + AUTH_TTL - 1), VALID);
    assert.deepEqual(verifyCsrfToken(SECRET, token, "auth", JTI, NOW + AUTH_TTL), EXPIRED);
  });

  test("reports a forged token past its lifetime as invalid, not expired", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW);
    const forged = replacePart(token, 4, flipMiddleChar(token.split(".")[4]));

    assert.deepEqual(verifyCsrfToken(SECRET, forged, "anon", binding, NOW + ANON_TTL), INVALID);
  });
});
