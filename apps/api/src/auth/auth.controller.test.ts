import "reflect-metadata";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { Global, Module, ValidationPipe, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { getStorageToken, ThrottlerStorageService } from "@nestjs/throttler";
import { Prisma } from "@movie-booking/database-prisma";
import { PrismaService } from "../database/prisma.service.js";
import { AuthModule } from "./auth.module.js";
import { AuthService } from "./auth.service.js";
import { createCsrfBinding, createCsrfToken, CSRF_AUTH_TTL_SECONDS, verifyCsrfToken } from "./csrf.js";
import { applyHttpSecurity } from "./http-security.js";
import { LoginAttemptLimiter } from "./login-attempt-limiter.js";
import { hashPassword, parsePasswordHash, verifyPassword } from "./password.js";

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
        findUnique: async ({ where, select }: { where: { email?: string; id?: string }; select: Record<string, boolean> }) => {
          const row = where.email !== undefined
            ? users.get(where.email)
            : [...users.values()].find((user) => user.id === where.id);
          if (row === undefined) return null;
          return Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key as keyof typeof row]]));
        },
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

  // Each app owns its in-memory throttler storage. onApplicationShutdown() clears both the
  // records and the per-hit expirations; clearing `storage` alone would keep stale hits.
  const throttlerStorage = app.get<ThrottlerStorageService>(getStorageToken());
  assert.ok(throttlerStorage instanceof ThrottlerStorageService);
  const loginAttempts = app.get(LoginAttemptLimiter);
  const resetRateLimits = () => {
    throttlerStorage.onApplicationShutdown();
    loginAttempts.onApplicationShutdown();
  };

  return { app, base, users, resetUsers, resetRateLimits, authService: app.get(AuthService) };
}

type App = Awaited<ReturnType<typeof startApp>>;

async function loginWithJar(ctx: App, jar: CookieJar): Promise<{ authToken: string; jti: string }> {
  const { csrfToken } = await getCsrf(ctx, jar);
  const response = await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken });
  assert.equal(response.status, 200);
  const { csrfToken: authToken } = (await response.json()) as { csrfToken: string };
  const subject = await ctx.authService.verifyAccessToken(jar.get("access_token") ?? jar.get("__Host-access_token")!);
  return { authToken, jti: subject!.jti };
}

function getMe(ctx: App, jar: CookieJar): Promise<Response> {
  return fetch(`${ctx.base}/auth/me`, { headers: { cookie: jar.header() } });
}

function expiredAccessToken(): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const data = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: "ERERERERQRGBERERERERAQ", jti: "old", iat: now - 3601, exp: now - 1 })}`;
  return `${data}.${crypto.createHmac("sha256", JWT_SECRET).update(data).digest("base64url")}`;
}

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
    ctx.resetRateLimits();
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

    it("rejects a disallowed or malformed Referer when Origin is absent", async () => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);

      for (const referer of ["http://evil.example/signup", "not a url", "ftp://localhost:3000/signup"]) {
        const response = await post(ctx, "/auth/signup", SIGNUP_BODY, { jar, csrfToken, origin: null, referer });
        assert.equal(response.status, 403, referer);
        assert.equal(await errorCode(response), "ORIGIN_NOT_ALLOWED", referer);
      }
      assert.equal(ctx.users.has(SIGNUP_BODY.email), false);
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

  describe("GET /api/auth/me", () => {
    it("returns only the public profile fields for an authenticated user", async () => {
      const jar = new CookieJar();
      await loginWithJar(ctx, jar);

      const response = await getMe(ctx, jar);

      assert.equal(response.status, 200);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), {
        id: "ERERERERQRGBERERERERAQ",
        email: "user@example.com",
        name: "Kim",
        createdAt: CREATED_AT.toISOString(),
      });
      assert.equal(text.includes("passwordHash"), false);
      assert.equal(text.includes(passwordHash), false);
      assert.deepEqual(response.headers.getSetCookie(), []);
    });

    it("returns the same 401 without a cookie, with an expired or forged JWT, or for a deleted user", async () => {
      const responses: Response[] = [];
      responses.push(await getMe(ctx, new CookieJar()));

      const expired = new CookieJar();
      expired.set("access_token", expiredAccessToken());
      responses.push(await getMe(ctx, expired));

      const forged = new CookieJar();
      forged.set("access_token", "not-a-jwt");
      responses.push(await getMe(ctx, forged));

      const orphan = new CookieJar();
      await loginWithJar(ctx, orphan);
      ctx.users.clear();
      responses.push(await getMe(ctx, orphan));

      const bodies = [];
      for (const response of responses) {
        assert.equal(response.status, 401);
        assert.deepEqual(response.headers.getSetCookie(), []);
        bodies.push(await response.json());
      }
      for (const body of bodies) {
        assert.deepEqual(body, { statusCode: 401, message: "Authentication required", error: "Unauthorized" });
      }
    });
  });

  describe("POST /api/auth/logout", () => {
    function assertLogoutResponse(response: Response, previousBinding: string | undefined): Promise<string> {
      assert.equal(response.status, 200);
      const cookies = setCookies(response);
      assert.deepEqual([...cookies.keys()].sort(), ["access_token", "csrf_binding"]);

      const deleted = cookies.get("access_token")!;
      assert.equal(isDeletion(deleted), true);
      assert.equal(deleted.attributes.get("path"), "/");
      assert.equal(deleted.attributes.get("samesite"), "Lax");
      assert.equal(deleted.attributes.has("httponly"), true);
      assert.equal(deleted.attributes.has("secure"), false);
      assert.equal(deleted.attributes.has("domain"), false);

      const binding = cookies.get("csrf_binding")!;
      assert.equal(isDeletion(binding), false);
      assert.match(binding.value, /^[A-Za-z0-9_-]{43}$/);
      assert.notEqual(binding.value, previousBinding);
      assert.equal(binding.attributes.get("max-age"), String(7 * 24 * 60 * 60));
      assert.equal(binding.attributes.get("path"), "/");
      assert.equal(binding.attributes.get("samesite"), "Lax");
      assert.equal(binding.attributes.has("httponly"), true);
      assert.equal(binding.attributes.has("domain"), false);

      return response.json().then((body) => {
        const { csrfToken } = body as { csrfToken: string };
        assert.deepEqual(Object.keys(body as object), ["csrfToken"]);
        assert.match(csrfToken, /^v1\.anon\./);
        assert.deepEqual(verifyCsrfToken(CSRF_SECRET, csrfToken, "anon", binding.value), { valid: true });
        return csrfToken;
      });
    }

    it("logs out with the authenticated token and restores an anonymous CSRF state", async () => {
      const jar = new CookieJar();
      const { authToken } = await loginWithJar(ctx, jar);

      const response = await post(ctx, "/auth/logout", {}, { jar, csrfToken: authToken });
      const anonToken = await assertLogoutResponse(response, undefined);

      assert.equal(jar.get("access_token"), undefined);
      assert.equal((await getMe(ctx, jar)).status, 401);

      const reuse = await post(ctx, "/auth/logout", {}, { jar, csrfToken: authToken });
      assert.equal(reuse.status, 403);
      assert.equal(await errorCode(reuse), "CSRF_TOKEN_INVALID");
      assert.deepEqual(reuse.headers.getSetCookie(), []);

      const relogin = await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken: anonToken });
      assert.equal(relogin.status, 200);
    });

    it("rejects an authenticated token at the 60 minute TTL while the session is valid", async () => {
      const jar = new CookieJar();
      const { jti } = await loginWithJar(ctx, jar);
      const accessToken = jar.get("access_token");
      const now = Math.floor(Date.now() / 1000);

      const expired = createCsrfToken(CSRF_SECRET, "auth", jti, now - CSRF_AUTH_TTL_SECONDS);
      const rejected = await post(ctx, "/auth/logout", {}, { jar, csrfToken: expired });
      assert.equal(rejected.status, 403);
      assert.equal(await errorCode(rejected), "CSRF_TOKEN_EXPIRED");
      assert.deepEqual(rejected.headers.getSetCookie(), []);
      assert.equal(jar.get("access_token"), accessToken);

      const almostExpired = createCsrfToken(CSRF_SECRET, "auth", jti, now - CSRF_AUTH_TTL_SECONDS + 60);
      const accepted = await post(ctx, "/auth/logout", {}, { jar, csrfToken: almostExpired });
      assert.equal(accepted.status, 200);
      assert.equal(jar.get("access_token"), undefined);
    });

    it("rejects an anonymous token while the session is valid", async () => {
      const jar = new CookieJar();
      const { csrfToken: anonToken } = await getCsrf(ctx, jar);
      const binding = jar.get("csrf_binding")!;
      await post(ctx, "/auth/login", LOGIN_BODY, { jar, csrfToken: anonToken });
      jar.set("csrf_binding", binding);

      const response = await post(ctx, "/auth/logout", {}, { jar, csrfToken: anonToken });
      assert.equal(response.status, 403);
      assert.equal(await errorCode(response), "CSRF_TOKEN_INVALID");
      assert.deepEqual(response.headers.getSetCookie(), []);
    });

    it("logs out with an anonymous binding and token when there is no session", async () => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);
      const previous = jar.get("csrf_binding");

      const response = await post(ctx, "/auth/logout", {}, { jar, csrfToken });
      await assertLogoutResponse(response, previous);
      assert.deepEqual(verifyCsrfToken(CSRF_SECRET, csrfToken, "anon", jar.get("csrf_binding")!), { valid: false, reason: "invalid" });
    });

    it("recovers through the anonymous path when the access JWT has expired", async () => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);
      jar.set("access_token", expiredAccessToken());
      const previous = jar.get("csrf_binding");

      const response = await post(ctx, "/auth/logout", {}, { jar, csrfToken });
      await assertLogoutResponse(response, previous);
      assert.equal(jar.get("access_token"), undefined);
    });

    it("rejects missing binding, missing token, invalid token, and bad origin without changing cookies", async () => {
      const jar = new CookieJar();
      const { csrfToken } = await getCsrf(ctx, jar);

      const cases: Array<[Response, string]> = [
        [await post(ctx, "/auth/logout", {}, { csrfToken }), "CSRF_BINDING_MISSING"],
        [await post(ctx, "/auth/logout", {}, { jar }), "CSRF_TOKEN_MISSING"],
        [await post(ctx, "/auth/logout", {}, { jar, csrfToken: "v1.anon.0.x.y" }), "CSRF_TOKEN_INVALID"],
        [await post(ctx, "/auth/logout", {}, { jar, csrfToken, origin: "http://evil.example" }), "ORIGIN_NOT_ALLOWED"],
        [await post(ctx, "/auth/logout", {}, { jar, csrfToken, origin: null }), "ORIGIN_MISSING"],
      ];
      for (const [response, code] of cases) {
        assert.equal(response.status, 403, code);
        assert.equal(await errorCode(response), code);
        assert.deepEqual(response.headers.getSetCookie(), [], code);
      }

      const loggedIn = new CookieJar();
      const { authToken } = await loginWithJar(ctx, loggedIn);
      const accessToken = loggedIn.get("access_token");
      const rejected = await post(ctx, "/auth/logout", {}, { jar: loggedIn, csrfToken: authToken, origin: "http://evil.example" });
      assert.equal(rejected.status, 403);
      assert.deepEqual(rejected.headers.getSetCookie(), []);
      assert.equal(loggedIn.get("access_token"), accessToken);
    });
  });

  describe("auth lifecycle", () => {
    it("signs up, logs in as the new user, reads the profile, and logs out over one cookie jar", async () => {
      const jar = new CookieJar();
      const { csrfToken: anonToken } = await getCsrf(ctx, jar);
      const binding = jar.get("csrf_binding");
      assert.ok(binding);
      assert.equal(ctx.users.has(SIGNUP_BODY.email), false);

      const signup = await post(ctx, "/auth/signup", SIGNUP_BODY, { jar, csrfToken: anonToken });
      assert.equal(signup.status, 201);
      const profile = (await signup.json()) as { id: string; email: string; name: string; createdAt: string };
      assert.deepEqual(signup.headers.getSetCookie(), []);
      assert.equal(jar.get("csrf_binding"), binding);

      const stored = ctx.users.get(SIGNUP_BODY.email);
      assert.ok(stored);
      assert.equal(stored.id, profile.id);
      assert.notEqual(stored.passwordHash, SIGNUP_BODY.password);
      assert.equal(stored.passwordHash.includes(SIGNUP_BODY.password), false);
      assert.doesNotThrow(() => parsePasswordHash(stored.passwordHash));
      assert.equal(await verifyPassword(SIGNUP_BODY.password, stored.passwordHash), true);

      const login = await post(
        ctx,
        "/auth/login",
        { email: SIGNUP_BODY.email, password: SIGNUP_BODY.password },
        { jar, csrfToken: anonToken },
      );
      assert.equal(login.status, 200);
      const loginBody = (await login.json()) as { user: typeof profile; csrfToken: string };
      assert.deepEqual(loginBody.user, profile);
      const loginCookies = setCookies(login);
      assert.equal(isDeletion(loginCookies.get("csrf_binding")!), true);
      const accessToken = jar.get("access_token");
      assert.ok(accessToken);
      assert.equal(loginCookies.get("access_token")!.attributes.has("httponly"), true);
      assert.equal(jar.get("csrf_binding"), undefined);

      const subject = await ctx.authService.verifyAccessToken(accessToken);
      assert.ok(subject);
      assert.equal(subject.id, profile.id);
      assert.match(loginBody.csrfToken, /^v1\.auth\./);
      assert.deepEqual(verifyCsrfToken(CSRF_SECRET, loginBody.csrfToken, "auth", subject.jti), { valid: true });

      const me = await getMe(ctx, jar);
      assert.equal(me.status, 200);
      const meText = await me.text();
      assert.deepEqual(JSON.parse(meText), profile);
      assert.equal(meText.includes("passwordHash"), false);
      assert.equal(meText.includes(stored.passwordHash), false);

      const logout = await post(ctx, "/auth/logout", {}, { jar, csrfToken: loginBody.csrfToken });
      assert.equal(logout.status, 200);
      const logoutCookies = setCookies(logout);
      assert.equal(isDeletion(logoutCookies.get("access_token")!), true);
      assert.equal(jar.get("access_token"), undefined);
      const newBinding = logoutCookies.get("csrf_binding")!;
      assert.equal(isDeletion(newBinding), false);
      assert.notEqual(newBinding.value, binding);
      assert.equal(jar.get("csrf_binding"), newBinding.value);
      const { csrfToken: newAnonToken } = (await logout.json()) as { csrfToken: string };
      assert.match(newAnonToken, /^v1\.anon\./);
      assert.deepEqual(verifyCsrfToken(CSRF_SECRET, newAnonToken, "anon", newBinding.value), { valid: true });

      assert.equal((await getMe(ctx, jar)).status, 401);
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
  beforeEach(() => {
    ctx.resetRateLimits();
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

  it("deletes __Host-access_token and reissues __Host-csrf_binding on logout", async () => {
    const jar = new CookieJar();
    const { authToken } = await loginWithJar(ctx, jar);

    const response = await post(ctx, "/auth/logout", {}, { jar, csrfToken: authToken });

    assert.equal(response.status, 200);
    const cookies = setCookies(response);
    assert.deepEqual([...cookies.keys()].sort(), ["__Host-access_token", "__Host-csrf_binding"]);
    const deleted = cookies.get("__Host-access_token")!;
    assert.equal(isDeletion(deleted), true);
    assert.equal(deleted.attributes.has("secure"), true);
    assert.equal(deleted.attributes.get("path"), "/");
    assert.equal(deleted.attributes.has("domain"), false);
    const binding = cookies.get("__Host-csrf_binding")!;
    assert.equal(isDeletion(binding), false);
    assert.equal(binding.attributes.has("secure"), true);
    assert.equal(binding.attributes.has("httponly"), true);
    assert.equal(binding.attributes.get("path"), "/");
    const { csrfToken } = (await response.json()) as { csrfToken: string };
    assert.deepEqual(verifyCsrfToken(CSRF_SECRET, csrfToken, "anon", binding.value), { valid: true });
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
