import "reflect-metadata";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { Global, Module, ValidationPipe, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Prisma } from "@movie-booking/database-prisma";
import { PrismaService } from "../database/prisma.service.js";
import { AuthModule } from "./auth.module.js";
import { AuthService } from "./auth.service.js";
import { createCsrfBinding, createCsrfToken, verifyCsrfToken } from "./csrf.js";
import { applyHttpSecurity } from "./http-security.js";
import { hashPassword } from "./password.js";

const ENV_KEYS = ["NODE_ENV", "JWT_SECRET", "CSRF_SECRET", "WEB_ORIGINS"] as const;
const JWT_SECRET = "test-jwt-secret-0123456789abcdef";
const CSRF_SECRET = "test-csrf-secret-0123456789abcdef";
const WEB_ORIGIN = "http://localhost:3000";
const PASSWORD = "correct password";
const CREATED_AT = new Date("2026-12-06T00:00:00.000Z");

let passwordHash: string;

before(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

interface ParsedCookie {
  name: string;
  value: string;
  attributes: Map<string, string>;
}

function parseSetCookie(header: string): ParsedCookie {
  const [pair, ...rest] = header.split(";").map((part) => part.trim());
  const separator = pair.indexOf("=");
  const attributes = new Map<string, string>();
  for (const attribute of rest) {
    const [key, value = ""] = attribute.split("=");
    attributes.set(key.toLowerCase(), value);
  }
  return { name: pair.slice(0, separator), value: decodeURIComponent(pair.slice(separator + 1)), attributes };
}

function setCookies(response: Response): Map<string, ParsedCookie> {
  return new Map(response.headers.getSetCookie().map((header) => {
    const cookie = parseSetCookie(header);
    return [cookie.name, cookie];
  }));
}

function isDeletion(cookie: ParsedCookie): boolean {
  const expires = cookie.attributes.get("expires");
  return cookie.value === "" && expires !== undefined && new Date(expires).getTime() <= Date.now();
}

/** Minimal browser-like cookie jar for a single host. */
class CookieJar {
  private readonly cookies = new Map<string, string>();

  store(response: Response): void {
    for (const cookie of setCookies(response).values()) {
      if (isDeletion(cookie)) this.cookies.delete(cookie.name);
      else this.cookies.set(cookie.name, cookie.value);
    }
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }

  set(name: string, value: string): void {
    this.cookies.set(name, value);
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}

async function startApp(nodeEnv: "test" | "production") {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.NODE_ENV = nodeEnv;
  process.env.JWT_SECRET = JWT_SECRET;
  process.env.CSRF_SECRET = CSRF_SECRET;
  process.env.WEB_ORIGINS = `${WEB_ORIGIN},http://localhost:4100`;

  const users = new Map<string, { id: string; email: string; name: string; passwordHash: string; createdAt: Date }>();
  const fakePrisma = {
    client: {
      user: {
        findUnique: async ({ where }: { where: { email: string } }) => users.get(where.email) ?? null,
        create: async ({ data }: { data: { id: string; email: string; name: string; passwordHash: string } }) => {
          if (users.has(data.email)) {
            throw new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "test" });
          }
          const row = { ...data, createdAt: CREATED_AT };
          users.set(data.email, row);
          return { id: row.id, email: row.email, name: row.name, createdAt: row.createdAt };
        },
      },
    },
  };

  @Global()
  @Module({ providers: [{ provide: PrismaService, useValue: fakePrisma }], exports: [PrismaService] })
  class FakeDatabaseModule {}

  @Module({ imports: [FakeDatabaseModule, AuthModule] })
  class TestAppModule {}

  let app: INestApplication;
  try {
    app = await NestFactory.create(TestAppModule, { logger: false });
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
  applyHttpSecurity(app);
  app.setGlobalPrefix("api");
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
  await app.listen(0, "127.0.0.1");
  const { port } = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${port}/api`;

  const resetUsers = async () => {
    users.clear();
    users.set("user@example.com", {
      id: "ERERERERQRGBERERERERAQ",
      email: "user@example.com",
      name: "Kim",
      passwordHash,
      createdAt: CREATED_AT,
    });
  };

  return { app, base, resetUsers, authService: app.get(AuthService) };
}

type App = Awaited<ReturnType<typeof startApp>>;

async function getCsrf(ctx: App, jar: CookieJar): Promise<{ response: Response; csrfToken: string }> {
  const response = await fetch(`${ctx.base}/auth/csrf`, { headers: { cookie: jar.header() } });
  jar.store(response);
  const body = (await response.json()) as { csrfToken: string };
  return { response, csrfToken: body.csrfToken };
}

async function post(
  ctx: App,
  path: string,
  body: object,
  options: { jar?: CookieJar; csrfToken?: string; origin?: string | null; referer?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const origin = options.origin === undefined ? WEB_ORIGIN : options.origin;
  if (origin !== null) headers.origin = origin;
  if (options.referer !== undefined) headers.referer = options.referer;
  if (options.csrfToken !== undefined) headers["x-csrf-token"] = options.csrfToken;
  if (options.jar !== undefined) headers.cookie = options.jar.header();
  const response = await fetch(`${ctx.base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  options.jar?.store(response);
  return response;
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { code: string }).code;
}

const SIGNUP_BODY = { email: "new@example.com", password: "new password", name: "Lee" };
const LOGIN_BODY = { email: "user@example.com", password: PASSWORD };

describe("auth HTTP flow (development/test)", () => {
  let ctx: App;
  before(async () => {
    ctx = await startApp("test");
  });
  after(async () => {
    await ctx.app.close();
  });
  beforeEach(async () => {
    await ctx.resetUsers();
  });

  describe("GET /api/auth/csrf", () => {
    it("issues a binding cookie and an anonymous token on the first call", async () => {
      const jar = new CookieJar();
      const { response, csrfToken } = await getCsrf(ctx, jar);

      assert.equal(response.status, 200);
      const cookies = setCookies(response);
      assert.deepEqual([...cookies.keys()], ["csrf_binding"]);
      const binding = cookies.get("csrf_binding")!;
      assert.match(binding.value, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(binding.attributes.get("max-age"), String(7 * 24 * 60 * 60));
      assert.equal(binding.attributes.get("path"), "/");
      assert.equal(binding.attributes.get("samesite"), "Lax");
      assert.equal(binding.attributes.has("httponly"), true);
      assert.equal(binding.attributes.has("secure"), false);
      assert.equal(binding.attributes.has("domain"), false);

      assert.match(csrfToken, /^v1\.anon\./);
      assert.deepEqual(verifyCsrfToken(CSRF_SECRET, csrfToken, "anon", binding.value), { valid: true });
      assert.equal(csrfToken.includes(binding.value), false);
    });

    it("reuses a valid binding without setting a new cookie", async () => {
      const jar = new CookieJar();
      await getCsrf(ctx, jar);
      const binding = jar.get("csrf_binding")!;

      const { response, csrfToken } = await getCsrf(ctx, jar);

      assert.deepEqual(response.headers.getSetCookie(), []);
      assert.equal(jar.get("csrf_binding"), binding);
      assert.deepEqual(verifyCsrfToken(CSRF_SECRET, csrfToken, "anon", binding), { valid: true });
    });

    it("replaces a malformed binding cookie", async () => {
      const jar = new CookieJar();
      jar.set("csrf_binding", "anon");

      const { response, csrfToken } = await getCsrf(ctx, jar);

      const replaced = setCookies(response).get("csrf_binding")!;
      assert.notEqual(replaced.value, "anon");
      assert.deepEqual(verifyCsrfToken(CSRF_SECRET, csrfToken, "anon", replaced.value), { valid: true });
    });

    it("treats an invalid access cookie as anonymous and leaves it untouched", async () => {
      const jar = new CookieJar();
      jar.set("access_token", "not-a-jwt");

      const { response, csrfToken } = await getCsrf(ctx, jar);

      assert.match(csrfToken, /^v1\.anon\./);
      assert.deepEqual([...setCookies(response).keys()], ["csrf_binding"]);
      assert.equal(jar.get("access_token"), "not-a-jwt");
    });

    it("requires no Origin header", async () => {
      const response = await fetch(`${ctx.base}/auth/csrf`);
      assert.equal(response.status, 200);
    });
  });

  describe("POST /api/auth/signup", () => {
    it("succeeds with a valid anonymous token and keeps the binding", async () => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);

      const response = await post(ctx, "/auth/signup", SIGNUP_BODY, { jar, csrfToken });

      assert.equal(response.status, 201);
      const body = (await response.json()) as Record<string, unknown>;
      assert.deepEqual(Object.keys(body).sort(), ["createdAt", "email", "id", "name"]);
      assert.deepEqual(response.headers.getSetCookie(), []);
    });

    it("accepts an allowlisted Referer when Origin is absent", async () => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);

      const response = await post(ctx, "/auth/signup", SIGNUP_BODY, {
        jar,
        csrfToken,
        origin: null,
        referer: "http://localhost:3000/signup",
      });
      assert.equal(response.status, 201);
    });

    it("rejects a missing CSRF token", async () => {
      const jar = new CookieJar();
      await getCsrf(ctx, jar);
      const response = await post(ctx, "/auth/signup", SIGNUP_BODY, { jar });
      assert.equal(response.status, 403);
      assert.equal(await errorCode(response), "CSRF_TOKEN_MISSING");
    });

    it("rejects a missing binding cookie", async () => {
      const { csrfToken } = await getCsrf(ctx, new CookieJar());
      const response = await post(ctx, "/auth/signup", SIGNUP_BODY, { csrfToken });
      assert.equal(response.status, 403);
      assert.equal(await errorCode(response), "CSRF_BINDING_MISSING");
    });

    it("rejects a token issued for a different binding", async () => {
      const jar = new CookieJar();
      await getCsrf(ctx, jar);
      const { csrfToken: otherToken } = await getCsrf(ctx, new CookieJar());

      const response = await post(ctx, "/auth/signup", SIGNUP_BODY, { jar, csrfToken: otherToken });
      assert.equal(response.status, 403);
      assert.equal(await errorCode(response), "CSRF_TOKEN_INVALID");
    });

    it("rejects a missing or disallowed origin", async () => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);

      const missing = await post(ctx, "/auth/signup", SIGNUP_BODY, { jar, csrfToken, origin: null });
      assert.equal(missing.status, 403);
      assert.equal(await errorCode(missing), "ORIGIN_MISSING");

      const disallowed = await post(ctx, "/auth/signup", SIGNUP_BODY, { jar, csrfToken, origin: "http://evil.example" });
      assert.equal(disallowed.status, 403);
      assert.equal(await errorCode(disallowed), "ORIGIN_NOT_ALLOWED");

      const nullOrigin = await post(ctx, "/auth/signup", SIGNUP_BODY, { jar, csrfToken, origin: "null" });
      assert.equal(await errorCode(nullOrigin), "ORIGIN_NOT_ALLOWED");
    });

    it("checks Origin before CSRF", async () => {
      const response = await post(ctx, "/auth/signup", SIGNUP_BODY, { origin: "http://evil.example" });
      assert.equal(await errorCode(response), "ORIGIN_NOT_ALLOWED");
    });

    it("does not run scrypt when Origin or CSRF checks fail", async (t) => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);
      const scrypt = t.mock.method(crypto, "scrypt");

      const failures = [
        await post(ctx, "/auth/signup", SIGNUP_BODY, { jar }),
        await post(ctx, "/auth/signup", SIGNUP_BODY, { csrfToken }),
        await post(ctx, "/auth/signup", SIGNUP_BODY, { jar, csrfToken, origin: "http://evil.example" }),
        await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken: "garbage" }),
        await post(ctx, "/auth/login", LOGIN_BODY, { csrfToken }),
      ];

      assert.deepEqual(failures.map((response) => response.status), [403, 403, 403, 403, 403]);
      assert.equal(scrypt.mock.callCount(), 0);
    });

    it("keeps the 400 and 409 responses after the security checks pass", async () => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);

      const invalid = await post(ctx, "/auth/signup", { email: "bad", password: "x", name: "" }, { jar, csrfToken });
      assert.equal(invalid.status, 400);

      const duplicate = await post(
        ctx,
        "/auth/signup",
        { ...SIGNUP_BODY, email: "user@example.com" },
        { jar, csrfToken },
      );
      assert.equal(duplicate.status, 409);
    });
  });

  describe("POST /api/auth/login", () => {
    it("sets the access cookie, deletes the binding, and returns an authenticated token", async () => {
      const jar = new CookieJar();
      const { csrfToken: anonToken } = await getCsrf(ctx, jar);
      const binding = jar.get("csrf_binding")!;

      const response = await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken: anonToken });

      assert.equal(response.status, 200);
      const body = (await response.json()) as { user: Record<string, unknown>; csrfToken: string };
      assert.deepEqual(Object.keys(body).sort(), ["csrfToken", "user"]);
      assert.deepEqual(body.user, {
        id: "ERERERERQRGBERERERERAQ",
        email: "user@example.com",
        name: "Kim",
        createdAt: CREATED_AT.toISOString(),
      });

      const cookies = setCookies(response);
      assert.deepEqual([...cookies.keys()].sort(), ["access_token", "csrf_binding"]);

      const access = cookies.get("access_token")!;
      assert.equal(access.value.split(".").length, 3);
      assert.equal(access.attributes.get("max-age"), "3600");
      assert.equal(access.attributes.has("httponly"), true);
      assert.equal(JSON.stringify(body).includes(access.value), false);

      const deleted = cookies.get("csrf_binding")!;
      assert.equal(isDeletion(deleted), true);
      assert.equal(deleted.attributes.get("path"), "/");
      assert.equal(deleted.attributes.get("samesite"), "Lax");
      assert.equal(deleted.attributes.has("httponly"), true);
      assert.equal(deleted.attributes.has("domain"), false);
      assert.equal(jar.get("csrf_binding"), undefined);

      const subject = await ctx.authService.verifyAccessToken(access.value);
      assert.ok(subject);
      assert.match(body.csrfToken, /^v1\.auth\./);
      assert.deepEqual(verifyCsrfToken(CSRF_SECRET, body.csrfToken, "auth", subject.jti), { valid: true });
      assert.deepEqual(verifyCsrfToken(CSRF_SECRET, body.csrfToken, "anon", binding), { valid: false, reason: "invalid" });
    });

    it("invalidates the pre-login anonymous token", async () => {
      const jar = new CookieJar();
      const { csrfToken: anonToken } = await getCsrf(ctx, jar);
      const login = await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken: anonToken });
      const { csrfToken: authToken } = (await login.json()) as { csrfToken: string };
      const subject = await ctx.authService.verifyAccessToken(jar.get("access_token")!);

      const reuse = await post(ctx, "/auth/signup", SIGNUP_BODY, { jar, csrfToken: anonToken });
      assert.equal(reuse.status, 403);
      assert.equal(await errorCode(reuse), "CSRF_BINDING_MISSING");

      assert.deepEqual(verifyCsrfToken(CSRF_SECRET, anonToken, "auth", subject!.jti), { valid: false, reason: "invalid" });
      assert.notEqual(authToken, anonToken);
    });

    it("issues an authenticated token from GET /auth/csrf after login without touching cookies", async () => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);
      await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken });
      const subject = await ctx.authService.verifyAccessToken(jar.get("access_token")!);

      const { response, csrfToken: authToken } = await getCsrf(ctx, jar);

      assert.deepEqual(response.headers.getSetCookie(), []);
      assert.match(authToken, /^v1\.auth\./);
      assert.deepEqual(verifyCsrfToken(CSRF_SECRET, authToken, "auth", subject!.jti), { valid: true });
    });

    it("does not set the access cookie when the CSRF check fails", async () => {
      const jar = new CookieJar();
      await getCsrf(ctx, jar);

      const response = await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken: "v1.anon.0.x.y" });

      assert.equal(response.status, 403);
      assert.equal(await errorCode(response), "CSRF_TOKEN_INVALID");
      assert.deepEqual(response.headers.getSetCookie(), []);
      assert.ok(jar.get("csrf_binding"));
    });

    it("rejects an expired anonymous token", async () => {
      const jar = new CookieJar();
      await getCsrf(ctx, jar);
      const expired = createCsrfToken(
        CSRF_SECRET,
        "anon",
        jar.get("csrf_binding")!,
        Math.floor(Date.now() / 1000) - 24 * 60 * 60,
      );

      const response = await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken: expired });
      assert.equal(await errorCode(response), "CSRF_TOKEN_EXPIRED");
    });

    it("keeps the identical 401 for a wrong password and an unknown email", async () => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);

      const wrongPassword = await post(ctx, "/auth/login", { email: "user@example.com", password: "wrong password" }, { jar, csrfToken });
      const unknownEmail = await post(ctx, "/auth/login", { email: "nobody@example.com", password: "wrong password" }, { jar, csrfToken });

      assert.equal(wrongPassword.status, 401);
      assert.equal(unknownEmail.status, 401);
      const wrongBody = await wrongPassword.json();
      assert.deepEqual(await unknownEmail.json(), wrongBody);
      assert.equal((wrongBody as { message: string }).message, "Invalid email or password");
      assert.deepEqual(wrongPassword.headers.getSetCookie(), []);
      assert.deepEqual(unknownEmail.headers.getSetCookie(), []);
      assert.ok(jar.get("csrf_binding"));
    });
  });

  describe("CORS", () => {
    it("allows preflight from an allowlisted origin with credentials", async () => {
      const response = await fetch(`${ctx.base}/auth/login`, {
        method: "OPTIONS",
        headers: {
          origin: WEB_ORIGIN,
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type,x-csrf-token",
        },
      });
      assert.equal(response.headers.get("access-control-allow-origin"), WEB_ORIGIN);
      assert.equal(response.headers.get("access-control-allow-credentials"), "true");
      assert.equal(response.headers.get("access-control-allow-methods"), "GET,HEAD,POST");
      assert.equal(response.headers.get("access-control-allow-headers"), "Content-Type,X-CSRF-Token");
    });

    it("does not reflect a disallowed or null origin", async () => {
      for (const origin of ["http://evil.example", "null"]) {
        const response = await fetch(`${ctx.base}/auth/csrf`, { headers: { origin } });
        assert.equal(response.headers.get("access-control-allow-origin"), null, origin);
      }
    });
  });
});

describe("auth HTTP flow (production)", () => {
  let ctx: App;
  before(async () => {
    ctx = await startApp("production");
    await ctx.resetUsers();
  });
  after(async () => {
    await ctx.app.close();
  });

  it("uses __Host- prefixed Secure cookies for binding, login, and deletion", async () => {
    const jar = new CookieJar();
    const { response: csrfResponse, csrfToken } = await getCsrf(ctx, jar);
    const binding = setCookies(csrfResponse).get("__Host-csrf_binding")!;
    assert.ok(binding);
    assert.equal(binding.attributes.has("secure"), true);
    assert.equal(binding.attributes.has("httponly"), true);
    assert.equal(binding.attributes.get("path"), "/");
    assert.equal(binding.attributes.has("domain"), false);

    const login = await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken });
    assert.equal(login.status, 200);
    const cookies = setCookies(login);
    assert.deepEqual([...cookies.keys()].sort(), ["__Host-access_token", "__Host-csrf_binding"]);
    assert.equal(cookies.get("__Host-access_token")!.attributes.has("secure"), true);
    const deleted = cookies.get("__Host-csrf_binding")!;
    assert.equal(isDeletion(deleted), true);
    assert.equal(deleted.attributes.has("secure"), true);
    assert.equal(deleted.attributes.get("path"), "/");
  });

  it("ignores the development cookie name in production", async () => {
    const binding = createCsrfBinding();
    const jar = new CookieJar();
    jar.set("csrf_binding", binding);
    const csrfToken = createCsrfToken(CSRF_SECRET, "anon", binding);

    const response = await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken });
    assert.equal(await errorCode(response), "CSRF_BINDING_MISSING");
  });
});
