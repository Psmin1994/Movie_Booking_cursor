/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: Auth Cookie 정책 (`accessTokenCookie`, `csrfBindingCookie`, `clearCookieOptions`)
 * 보호 계약: 계약
 * 검증 범위: production이 아니면 접두사 없는 이름과 Secure 없음, production이면 `__Host-` 접두사와 Secure를 쓴다.
 *   HttpOnly, SameSite, Path, Max-Age 속성이 정책과 같고, 삭제 옵션은 Max-Age만 뺀 같은 속성이다.
 * 검증 제외: 실제 응답 Header 직렬화 (HTTP Integration에서 확인)
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { accessTokenCookie, clearCookieOptions, csrfBindingCookie } from "./cookie.js";

const DEVELOPMENT = { isProduction: false };
const PRODUCTION = { isProduction: true };

const ONE_HOUR_MS = 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

describe("auth cookies", () => {
  test("outside production, uses unprefixed names without Secure", () => {
    assert.deepEqual(accessTokenCookie(DEVELOPMENT), {
      name: "access_token",
      options: { httpOnly: true, secure: false, sameSite: "lax", path: "/", maxAge: ONE_HOUR_MS },
    });
    assert.deepEqual(csrfBindingCookie(DEVELOPMENT), {
      name: "csrf_binding",
      options: { httpOnly: true, secure: false, sameSite: "lax", path: "/", maxAge: SEVEN_DAYS_MS },
    });
  });

  test("in production, uses the __Host- prefix with Secure", () => {
    assert.deepEqual(accessTokenCookie(PRODUCTION), {
      name: "__Host-access_token",
      options: { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: ONE_HOUR_MS },
    });
    assert.deepEqual(csrfBindingCookie(PRODUCTION), {
      name: "__Host-csrf_binding",
      options: { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: SEVEN_DAYS_MS },
    });
  });

  test("clear options keep every attribute except Max-Age", () => {
    for (const config of [DEVELOPMENT, PRODUCTION]) {
      for (const cookie of [accessTokenCookie(config), csrfBindingCookie(config)]) {
        assert.deepEqual(clearCookieOptions(cookie), {
          httpOnly: true,
          secure: config.isProduction,
          sameSite: "lax",
          path: "/",
        });
      }
    }
  });
});
