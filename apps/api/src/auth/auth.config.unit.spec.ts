/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: `loadAuthConfig`
 * 보호 계약: 계약
 * 검증 범위: 유효한 환경변수는 고정된(frozen) 설정으로 파싱한다. `NODE_ENV`, Secret 길이(UTF-8 32바이트),
 *   Secret 중복, `WEB_ORIGINS` 형식이 잘못되면 `AuthConfigError`로 즉시 실패하고, 오류 메시지에 Secret 값을 담지 않는다.
 * 검증 제외: 실제 프로세스 환경변수 로딩(입력 객체로 대체), 앱 기동 과정
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AuthConfigError, loadAuthConfig } from "./auth.config.js";

const JWT_SECRET = "jwt-secret-for-tests-0123456789abcdef";
const CSRF_SECRET = "csrf-secret-for-tests-0123456789abcdef";

const VALID_ENV = {
  NODE_ENV: "development",
  JWT_SECRET,
  CSRF_SECRET,
  WEB_ORIGINS: "http://localhost:3000",
};

function envWith(overrides: Record<string, string | undefined>): Record<string, string | undefined> {
  return { ...VALID_ENV, ...overrides };
}

function assertConfigError(env: Record<string, string | undefined>, label: string): AuthConfigError {
  let caught: unknown;
  try {
    assert.throws(
      () => loadAuthConfig(env),
      (error) => {
        caught = error;
        return error instanceof AuthConfigError;
      },
    );
  } catch (failure) {
    // assert에 custom message를 주면 실제 오류 보고가 사라지므로, 대신 label로 감싼다.
    throw new Error(`expected AuthConfigError for ${label}`, { cause: failure });
  }
  return caught as AuthConfigError;
}

describe("loadAuthConfig with a valid environment", () => {
  test("returns the parsed config and derives isProduction from NODE_ENV", () => {
    for (const [nodeEnv, isProduction] of [
      ["development", false],
      ["test", false],
      ["production", true],
    ] as const) {
      const config = loadAuthConfig(envWith({ NODE_ENV: nodeEnv }));
      assert.deepEqual(
        { ...config, webOrigins: [...config.webOrigins] },
        {
          nodeEnv,
          isProduction,
          jwtSecret: JWT_SECRET,
          csrfSecret: CSRF_SECRET,
          webOrigins: ["http://localhost:3000"],
        },
        nodeEnv,
      );
    }
  });

  test("returns a frozen config with a frozen origin list", () => {
    const config = loadAuthConfig(VALID_ENV);
    assert.equal(Object.isFrozen(config), true);
    assert.equal(Object.isFrozen(config.webOrigins), true);
  });

  test("trims whitespace around each WEB_ORIGINS entry", () => {
    const config = loadAuthConfig(
      envWith({ WEB_ORIGINS: " http://localhost:3000 ,  https://app.example.com " }),
    );
    assert.deepEqual([...config.webOrigins], ["http://localhost:3000", "https://app.example.com"]);
  });
});

describe("loadAuthConfig NODE_ENV and secret validation", () => {
  test("rejects a missing or unsupported NODE_ENV", () => {
    for (const value of [undefined, "", "prod", "Production", " development"]) {
      assertConfigError(envWith({ NODE_ENV: value }), `NODE_ENV=${String(value)}`);
    }
  });

  test("rejects missing secrets and secrets shorter than 32 UTF-8 bytes", () => {
    const thirtyOneBytes = "a".repeat(31);
    // "가"는 UTF-8로 3바이트다. 10개에 ASCII 문자 하나를 더하면 31바이트지만 문자는 11개뿐이다.
    const thirtyOneMultibyte = `${"가".repeat(10)}a`;
    for (const name of ["JWT_SECRET", "CSRF_SECRET"]) {
      for (const value of [undefined, "", thirtyOneBytes, thirtyOneMultibyte]) {
        assertConfigError(envWith({ [name]: value }), `${name}=${String(value)}`);
      }
    }
  });

  test("accepts secrets of exactly 32 UTF-8 bytes", () => {
    const config = loadAuthConfig(
      envWith({ JWT_SECRET: "a".repeat(32), CSRF_SECRET: `${"가".repeat(10)}ab` }),
    );
    assert.equal(config.jwtSecret, "a".repeat(32));
    assert.equal(config.csrfSecret, `${"가".repeat(10)}ab`);
  });

  test("rejects identical JWT_SECRET and CSRF_SECRET", () => {
    assertConfigError(envWith({ CSRF_SECRET: JWT_SECRET }), "identical secrets");
  });

  test("never includes secret values in error messages", () => {
    const shortSecret = "short-secret-value";
    const cases: Array<[Record<string, string | undefined>, string]> = [
      [envWith({ JWT_SECRET: shortSecret }), shortSecret],
      [envWith({ CSRF_SECRET: shortSecret }), shortSecret],
      [envWith({ CSRF_SECRET: JWT_SECRET }), JWT_SECRET],
    ];
    for (const [env, secret] of cases) {
      const error = assertConfigError(env, "secret error");
      assert.equal(error.message.includes(secret), false, error.message);
    }
  });
});

describe("loadAuthConfig WEB_ORIGINS validation", () => {
  test("rejects missing, empty, wildcard, null, non-http, and non-normalized origins", () => {
    for (const value of [
      undefined,
      "",
      "   ",
      "http://localhost:3000,",
      "http://localhost:3000,,https://app.example.com",
      "*",
      "https://*.example.com",
      "null",
      "not a url",
      "ftp://example.com",
      "http://localhost:3000/",
      "http://localhost:3000/path",
      "HTTP://LOCALHOST:3000",
      "http://localhost:80",
    ]) {
      assertConfigError(envWith({ WEB_ORIGINS: value }), `WEB_ORIGINS=${String(value)}`);
    }
  });
});
