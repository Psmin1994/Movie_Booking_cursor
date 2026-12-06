import "reflect-metadata";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { Global, Module, ValidationPipe, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { getStorageToken, ThrottlerStorageService } from "@nestjs/throttler";
import { PrismaService } from "../database/prisma.service.js";
import { AuthModule } from "../auth/auth.module.js";
import { createCsrfToken, CSRF_AUTH_TTL_SECONDS } from "../auth/csrf.js";
import { applyHttpSecurity } from "../auth/http-security.js";
import { LoginAttemptLimiter } from "../auth/login-attempt-limiter.js";
import { hashPassword } from "../auth/password.js";
import { ScreeningModule } from "./screening.module.js";

const ENV_KEYS = ["NODE_ENV", "JWT_SECRET", "CSRF_SECRET", "WEB_ORIGINS", "ALLOW_DEV_SCREENING_CREATE"] as const;
const JWT_SECRET = "test-jwt-secret-0123456789abcdef";
const CSRF_SECRET = "test-csrf-secret-0123456789abcdef";
const WEB_ORIGIN = "http://localhost:3000";
const PASSWORD = "correct password";
const USER_ID = "ERERERERQRGBERERERERAQ";
const MOVIE_ID = "MMMMMMMMQRGBERERERERAQ";
const SCREEN_ID = "SSSSSSSSQRGBERERERERAQ";
const SCREENING_ID = "XXXXXXXXQRGBERERERERAQ";
const CREATE_BODY = { movieId: MOVIE_ID, screenId: SCREEN_ID, startAt: "2026-12-20T10:30:00.000Z" };
const DEV_GUARD_MESSAGE = "Screening create is not allowed in this environment";

let passwordHash: string;

before(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

/** Single-host cookie jar that applies Set-Cookie headers like a browser. */
class CookieJar {
  private readonly cookies = new Map<string, string>();

  store(response: Response): void {
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator).trim();
      const value = decodeURIComponent(pair.slice(separator + 1));
      if (value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}

function setEnv(nodeEnv: "test" | "production", allowDevCreate: boolean): Record<string, string | undefined> {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.NODE_ENV = nodeEnv;
  process.env.JWT_SECRET = JWT_SECRET;
  process.env.CSRF_SECRET = CSRF_SECRET;
  process.env.WEB_ORIGINS = WEB_ORIGIN;
  process.env.ALLOW_DEV_SCREENING_CREATE = allowDevCreate ? "true" : "false";
  return saved;
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
}

async function startApp() {
  const created: unknown[] = [];
  const fakePrisma = {
    client: {
      user: {
        findUnique: async ({ where }: { where: { email?: string } }) =>
          where.email === "user@example.com"
            ? { id: USER_ID, email: "user@example.com", name: "Kim", createdAt: new Date(0), passwordHash }
            : null,
      },
      movie: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === MOVIE_ID ? { id: MOVIE_ID } : null) },
      screen: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === SCREEN_ID ? { id: SCREEN_ID } : null) },
      seat: { findMany: async () => [{ id: "seat-1" }, { id: "seat-2" }] },
      screening: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          where.id === SCREENING_ID
            ? {
                id: SCREENING_ID,
                startAt: new Date(CREATE_BODY.startAt),
                movie: { id: MOVIE_ID, title: "Movie", posterUrl: null, runtime: 120 },
                screen: { id: SCREEN_ID, number: 1, floor: 1, screenType: "STANDARD" },
                seats: [],
              }
            : null,
      },
      screeningSeat: { findMany: async () => [] },
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> =>
        run({
          screening: {
            create: async ({ data }: { data: { id: string; movieId: string; screenId: string; startAt: Date } }) => {
              created.push(data);
              return { id: data.id, movieId: data.movieId, screenId: data.screenId, startAt: data.startAt };
            },
          },
          screeningSeat: { createMany: async ({ data }: { data: unknown[] }) => ({ count: data.length }) },
        }),
    },
  };

  @Global()
  @Module({ providers: [{ provide: PrismaService, useValue: fakePrisma }], exports: [PrismaService] })
  class FakeDatabaseModule {}

  @Module({ imports: [FakeDatabaseModule, AuthModule, ScreeningModule] })
  class TestAppModule {}

  const app: INestApplication = await NestFactory.create(TestAppModule, { logger: false });
  applyHttpSecurity(app);
  app.setGlobalPrefix("api");
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
  await app.listen(0, "127.0.0.1");
  const { port } = app.getHttpServer().address() as AddressInfo;

  const throttlerStorage = app.get<ThrottlerStorageService>(getStorageToken());
  assert.ok(throttlerStorage instanceof ThrottlerStorageService);
  const loginAttempts = app.get(LoginAttemptLimiter);
  const resetRateLimits = () => {
    throttlerStorage.onApplicationShutdown();
    loginAttempts.onApplicationShutdown();
  };

  return { app, base: `http://127.0.0.1:${port}/api`, created, resetRateLimits };
}

type App = Awaited<ReturnType<typeof startApp>>;

async function post(
  ctx: App,
  path: string,
  body: object,
  options: { jar?: CookieJar; csrfToken?: string; origin?: string | null } = {},
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const origin = options.origin === undefined ? WEB_ORIGIN : options.origin;
  if (origin !== null) headers.origin = origin;
  if (options.csrfToken !== undefined) headers["x-csrf-token"] = options.csrfToken;
  if (options.jar !== undefined) headers.cookie = options.jar.header();
  const response = await fetch(`${ctx.base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  options.jar?.store(response);
  return response;
}

async function login(ctx: App): Promise<{ jar: CookieJar; authToken: string }> {
  const jar = new CookieJar();
  const csrf = await fetch(`${ctx.base}/auth/csrf`);
  jar.store(csrf);
  const { csrfToken } = (await csrf.json()) as { csrfToken: string };
  const response = await post(ctx, "/auth/login", { email: "user@example.com", password: PASSWORD }, { jar, csrfToken });
  assert.equal(response.status, 200);
  const { csrfToken: authToken } = (await response.json()) as { csrfToken: string };
  return { jar, authToken };
}

async function errorBody(response: Response): Promise<{ code?: string; message: string }> {
  return (await response.json()) as { code?: string; message: string };
}

function accessTokenJti(jar: CookieJar): string {
  const [, payload] = jar.get("access_token")!.split(".");
  return (JSON.parse(Buffer.from(payload, "base64url").toString()) as { jti: string }).jti;
}

function expiredAccessToken(): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const data = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: USER_ID, jti: "old", iat: now - 3601, exp: now - 1 })}`;
  return `${data}.${crypto.createHmac("sha256", JWT_SECRET).update(data).digest("base64url")}`;
}

describe("POST /api/screenings (development/test)", () => {
  let ctx: App;
  let saved: Record<string, string | undefined>;
  before(async () => {
    saved = setEnv("test", true);
    ctx = await startApp();
  });
  after(async () => {
    await ctx.app.close();
    restoreEnv(saved);
  });
  beforeEach(() => {
    process.env.ALLOW_DEV_SCREENING_CREATE = "true";
    ctx.created.length = 0;
    ctx.resetRateLimits();
  });

  it("creates the screening when the dev guard, origin, JWT, and authenticated CSRF all pass", async () => {
    const { jar, authToken } = await login(ctx);

    const response = await post(ctx, "/screenings", CREATE_BODY, { jar, csrfToken: authToken });

    assert.equal(response.status, 201);
    const body = (await response.json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ["id", "movieId", "screenId", "startAt"]);
    assert.equal(body.movieId, MOVIE_ID);
    assert.equal(ctx.created.length, 1);
  });

  it("keeps the dev guard first and rejecting when dev create is disabled", async () => {
    const { jar, authToken } = await login(ctx);
    process.env.ALLOW_DEV_SCREENING_CREATE = "false";

    const authorized = await post(ctx, "/screenings", CREATE_BODY, { jar, csrfToken: authToken });
    assert.equal(authorized.status, 403);
    assert.equal((await errorBody(authorized)).message, DEV_GUARD_MESSAGE);

    const anonymousNoOrigin = await post(ctx, "/screenings", CREATE_BODY, { origin: null });
    assert.equal(anonymousNoOrigin.status, 403);
    assert.equal((await errorBody(anonymousNoOrigin)).message, DEV_GUARD_MESSAGE);
    assert.equal(ctx.created.length, 0);
  });

  it("runs Origin before JWT and JWT before CSRF", async () => {
    const badOrigin = await post(ctx, "/screenings", CREATE_BODY, { origin: "http://evil.example" });
    assert.equal(badOrigin.status, 403);
    assert.equal((await errorBody(badOrigin)).code, "ORIGIN_NOT_ALLOWED");

    const unauthenticated = await post(ctx, "/screenings", CREATE_BODY);
    assert.equal(unauthenticated.status, 401);
    assert.deepEqual(await unauthenticated.json(), {
      statusCode: 401,
      message: "Authentication required",
      error: "Unauthorized",
    });
    assert.equal(ctx.created.length, 0);
  });

  it("rejects a missing or null Origin after the dev guard passes, even with a valid session", async () => {
    const { jar, authToken } = await login(ctx);

    const missing = await post(ctx, "/screenings", CREATE_BODY, { jar, csrfToken: authToken, origin: null });
    assert.equal(missing.status, 403);
    assert.equal((await errorBody(missing)).code, "ORIGIN_MISSING");

    const nullOrigin = await post(ctx, "/screenings", CREATE_BODY, { jar, csrfToken: authToken, origin: "null" });
    assert.equal(nullOrigin.status, 403);
    assert.equal((await errorBody(nullOrigin)).code, "ORIGIN_NOT_ALLOWED");
    assert.equal(ctx.created.length, 0);
  });

  it("returns 401 for an expired access JWT before checking the CSRF token", async () => {
    const { authToken } = await login(ctx);
    const jar = new CookieJar();
    jar.store(new Response(null, { headers: { "set-cookie": `access_token=${expiredAccessToken()}` } }));

    const response = await post(ctx, "/screenings", CREATE_BODY, { jar, csrfToken: authToken });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      statusCode: 401,
      message: "Authentication required",
      error: "Unauthorized",
    });
    assert.equal(ctx.created.length, 0);
  });

  it("rejects an authenticated CSRF token at the 60 minute TTL", async () => {
    const { jar } = await login(ctx);
    const jti = accessTokenJti(jar);
    const now = Math.floor(Date.now() / 1000);

    const expired = createCsrfToken(CSRF_SECRET, "auth", jti, now - CSRF_AUTH_TTL_SECONDS);
    const rejected = await post(ctx, "/screenings", CREATE_BODY, { jar, csrfToken: expired });
    assert.equal(rejected.status, 403);
    assert.equal((await errorBody(rejected)).code, "CSRF_TOKEN_EXPIRED");
    assert.equal(ctx.created.length, 0);

    const almostExpired = createCsrfToken(CSRF_SECRET, "auth", jti, now - CSRF_AUTH_TTL_SECONDS + 60);
    const accepted = await post(ctx, "/screenings", CREATE_BODY, { jar, csrfToken: almostExpired });
    assert.equal(accepted.status, 201);
    assert.equal(ctx.created.length, 1);
  });

  it("returns 401 for an invalid access cookie even with a CSRF token", async () => {
    const { authToken } = await login(ctx);
    const jar = new CookieJar();
    jar.store(new Response(null, { headers: { "set-cookie": "access_token=not-a-jwt" } }));

    const response = await post(ctx, "/screenings", CREATE_BODY, { jar, csrfToken: authToken });
    assert.equal(response.status, 401);
    assert.equal(ctx.created.length, 0);
  });

  it("returns 403 when the JWT is valid but the CSRF token is missing or invalid", async () => {
    const { jar } = await login(ctx);
    const other = await login(ctx);
    const anonBinding = "A".repeat(43);

    const cases: Array<[string | undefined, string]> = [
      [undefined, "CSRF_TOKEN_MISSING"],
      ["garbage", "CSRF_TOKEN_INVALID"],
      [other.authToken, "CSRF_TOKEN_INVALID"],
      [createCsrfToken(CSRF_SECRET, "anon", anonBinding), "CSRF_TOKEN_INVALID"],
      [createCsrfToken(CSRF_SECRET, "auth", "some-jti", Math.floor(Date.now() / 1000) - 3600), "CSRF_TOKEN_INVALID"],
    ];
    for (const [csrfToken, code] of cases) {
      const response = await post(ctx, "/screenings", CREATE_BODY, { jar, csrfToken });
      assert.equal(response.status, 403, code);
      assert.equal((await errorBody(response)).code, code);
    }
    assert.equal(ctx.created.length, 0);
  });

  it("keeps screening reads public", async () => {
    const screening = await fetch(`${ctx.base}/screenings/${SCREENING_ID}`);
    assert.equal(screening.status, 200);
    const seats = await fetch(`${ctx.base}/screenings/${SCREENING_ID}/seats`);
    assert.equal(seats.status, 200);
  });
});

describe("POST /api/screenings (production)", () => {
  let ctx: App;
  let saved: Record<string, string | undefined>;
  before(async () => {
    saved = setEnv("production", true);
    ctx = await startApp();
  });
  after(async () => {
    await ctx.app.close();
    restoreEnv(saved);
  });

  it("is rejected by the dev guard even with a valid session and CSRF token", async () => {
    const { jar, authToken } = await login(ctx);
    assert.ok(jar.get("__Host-access_token"));

    const response = await post(ctx, "/screenings", CREATE_BODY, { jar, csrfToken: authToken });

    assert.equal(response.status, 403);
    assert.equal((await errorBody(response)).message, DEV_GUARD_MESSAGE);
    assert.equal(ctx.created.length, 0);
  });
});
