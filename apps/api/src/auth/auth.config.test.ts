import "reflect-metadata";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Global, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { PrismaService } from "../database/prisma.service.js";
import {
  AUTH_CONFIG,
  AuthConfigError,
  loadAuthConfig,
  type AuthConfig,
} from "./auth.config.js";
import { AuthModule } from "./auth.module.js";

const JWT_SECRET = "test-jwt-secret-0123456789abcdef";
const CSRF_SECRET = "test-csrf-secret-0123456789abcdef";

function validEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: "test",
    JWT_SECRET,
    CSRF_SECRET,
    WEB_ORIGINS: "http://localhost:3000,http://localhost:4100",
    ...overrides,
  };
}

function assertConfigError(
  env: Record<string, string | undefined>,
  pattern: RegExp,
): void {
  assert.throws(
    () => loadAuthConfig(env),
    (error: unknown) =>
      error instanceof AuthConfigError && pattern.test(error.message),
  );
}

describe("loadAuthConfig", () => {
  it("returns config for a valid environment", () => {
    const config = loadAuthConfig(validEnv());
    assert.equal(config.nodeEnv, "test");
    assert.equal(config.isProduction, false);
    assert.equal(config.jwtSecret, JWT_SECRET);
    assert.equal(config.csrfSecret, CSRF_SECRET);
    assert.deepEqual(config.webOrigins, [
      "http://localhost:3000",
      "http://localhost:4100",
    ]);
  });

  it("derives isProduction from NODE_ENV", () => {
    assert.equal(
      loadAuthConfig(validEnv({ NODE_ENV: "development" })).isProduction,
      false,
    );
    assert.equal(
      loadAuthConfig(validEnv({ NODE_ENV: "production" })).isProduction,
      true,
    );
  });

  describe("NODE_ENV", () => {
    it("rejects a missing or empty value", () => {
      assertConfigError(validEnv({ NODE_ENV: undefined }), /^NODE_ENV is missing/);
      assertConfigError(validEnv({ NODE_ENV: "" }), /^NODE_ENV is missing/);
    });

    it("rejects values outside development, test, production", () => {
      for (const value of ["staging", "prod", "Production", " development"]) {
        assertConfigError(validEnv({ NODE_ENV: value }), /^NODE_ENV must be one of/);
      }
    });
  });

  describe("secrets", () => {
    it("rejects missing or empty secrets", () => {
      for (const name of ["JWT_SECRET", "CSRF_SECRET"]) {
        assertConfigError(validEnv({ [name]: undefined }), new RegExp(`^${name} is missing`));
        assertConfigError(validEnv({ [name]: "" }), new RegExp(`^${name} is missing`));
      }
    });

    it("rejects secrets shorter than 32 UTF-8 bytes", () => {
      const short = "a".repeat(31);
      assertConfigError(validEnv({ JWT_SECRET: short }), /^JWT_SECRET must be at least 32 bytes/);
      assertConfigError(validEnv({ CSRF_SECRET: short }), /^CSRF_SECRET must be at least 32 bytes/);
    });

    it("measures secret length in UTF-8 bytes", () => {
      const tenChars = "가".repeat(10);
      assert.equal(tenChars.length, 10);
      assert.equal(Buffer.byteLength(tenChars, "utf8"), 30);
      assertConfigError(validEnv({ JWT_SECRET: tenChars }), /^JWT_SECRET must be at least 32 bytes/);

      const elevenChars = "가".repeat(11);
      assert.equal(loadAuthConfig(validEnv({ JWT_SECRET: elevenChars })).jwtSecret, elevenChars);
    });

    it("accepts a secret of exactly 32 bytes", () => {
      const exact = "b".repeat(32);
      assert.equal(loadAuthConfig(validEnv({ CSRF_SECRET: exact })).csrfSecret, exact);
    });

    it("rejects identical JWT_SECRET and CSRF_SECRET", () => {
      assertConfigError(
        validEnv({ CSRF_SECRET: JWT_SECRET }),
        /^JWT_SECRET and CSRF_SECRET must be different$/,
      );
    });

    it("does not include secret values in error messages", () => {
      const secret = "s".repeat(20);
      assert.throws(
        () => loadAuthConfig(validEnv({ JWT_SECRET: secret })),
        (error: unknown) => error instanceof Error && !error.message.includes(secret),
      );
      assert.throws(
        () => loadAuthConfig(validEnv({ CSRF_SECRET: JWT_SECRET })),
        (error: unknown) => error instanceof Error && !error.message.includes(JWT_SECRET),
      );
    });
  });

  describe("WEB_ORIGINS", () => {
    it("rejects a missing or blank value", () => {
      for (const value of [undefined, "", "   "]) {
        assertConfigError(validEnv({ WEB_ORIGINS: value }), /^WEB_ORIGINS is missing/);
      }
    });

    it("rejects empty entries", () => {
      assertConfigError(
        validEnv({ WEB_ORIGINS: "http://localhost:3000,,http://localhost:4100" }),
        /empty entry/,
      );
    });

    it("rejects wildcards", () => {
      for (const value of ["*", "http://*.example.com", "http://localhost:3000,*"]) {
        assertConfigError(validEnv({ WEB_ORIGINS: value }), /wildcards/);
      }
    });

    it('rejects "null"', () => {
      assertConfigError(validEnv({ WEB_ORIGINS: "null" }), /"null"/);
    });

    it("rejects invalid URLs and non-http schemes", () => {
      assertConfigError(validEnv({ WEB_ORIGINS: "localhost:3000" }), /http or https|invalid URL/);
      assertConfigError(validEnv({ WEB_ORIGINS: "not a url" }), /invalid URL/);
      assertConfigError(validEnv({ WEB_ORIGINS: "ftp://localhost" }), /http or https/);
    });

    it("rejects entries with a path", () => {
      assertConfigError(validEnv({ WEB_ORIGINS: "http://localhost:3000/app" }), /normalized origin/);
    });

    it("rejects a trailing slash", () => {
      assertConfigError(validEnv({ WEB_ORIGINS: "http://localhost:3000/" }), /normalized origin/);
    });

    it("rejects non-normalized forms", () => {
      for (const value of [
        "http://LOCALHOST:3000",
        "http://localhost:80",
        "https://example.com:443",
        "http://localhost:3000?x=1",
        "http://user@localhost:3000",
      ]) {
        assertConfigError(validEnv({ WEB_ORIGINS: value }), /normalized origin/);
      }
    });

    it("accepts a list of valid origins and trims surrounding spaces", () => {
      const config = loadAuthConfig(
        validEnv({
          WEB_ORIGINS: "http://localhost:3000, http://localhost:4100 ,https://example.com",
        }),
      );
      assert.deepEqual(config.webOrigins, [
        "http://localhost:3000",
        "http://localhost:4100",
        "https://example.com",
      ]);
    });
  });

  it("returns an immutable config", () => {
    const config = loadAuthConfig(validEnv());
    assert.equal(Object.isFrozen(config), true);
    assert.equal(Object.isFrozen(config.webOrigins), true);
  });
});

describe("AuthModule", () => {
  const KEYS = ["NODE_ENV", "JWT_SECRET", "CSRF_SECRET", "WEB_ORIGINS"] as const;
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
  });

  function setProcessEnv(env: Record<string, string | undefined>): void {
    for (const key of KEYS) {
      const value = env[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }

  @Global()
  @Module({
    providers: [{ provide: PrismaService, useValue: {} }],
    exports: [PrismaService],
  })
  class FakeDatabaseModule {}

  @Module({ imports: [FakeDatabaseModule, AuthModule] })
  class TestAppModule {}

  function createContext() {
    return NestFactory.createApplicationContext(TestAppModule, {
      logger: false,
      abortOnError: false,
    });
  }

  it("provides the validated config on initialization", async () => {
    setProcessEnv(validEnv());
    const app = await createContext();
    try {
      const config = app.get<AuthConfig>(AUTH_CONFIG);
      assert.equal(config.nodeEnv, "test");
      assert.equal(config.jwtSecret, JWT_SECRET);
    } finally {
      await app.close();
    }
  });

  it("fails initialization when the config is invalid", async () => {
    setProcessEnv(validEnv({ NODE_ENV: "staging" }));
    await assert.rejects(createContext(), AuthConfigError);

    setProcessEnv(validEnv({ JWT_SECRET: undefined }));
    await assert.rejects(createContext(), AuthConfigError);
  });
});
