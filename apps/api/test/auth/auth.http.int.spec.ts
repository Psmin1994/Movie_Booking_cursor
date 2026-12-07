/**
 * 테스트 의도
 * 분류: Integration
 * 검증 대상: 인증 API와 `POST /screenings`의 HTTP 보안 경계
 * 보호 계약: 계약, 상태 전이
 * 검증 범위: 실제 Nest Application과 HTTP 요청으로 csrf, signup, login, me, logout 흐름에서 Cookie와 토큰의 발급·유지·삭제를 검증한다.
 *   Route별 Origin·CSRF·Access Cookie 요구, IP Rate Limit(signup 10회 초과 시 429와 60초 이하의 Retry-After,
 *   Origin 실패 요청은 미집계, login 한도와 독립),
 *   `POST /screenings`의 dev Guard, Origin, JWT, authenticated CSRF 순서를 검증한다. 응답에 `passwordHash`가 없음을 확인한다.
 * 검증 제외: 실제 PostgreSQL (Fake Prisma가 대체하며 `select`만 따르고 Unique 제약과 Transaction은 흉내 내지 않음),
 *   Screening 비즈니스 로직, `main.ts` bootstrap 자체 (prefix와 ValidationPipe 설정을 복제),
 *   Rate Limit 시간 창의 길이와 초기화 시점
 */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { Module, ValidationPipe, type DynamicModule, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AuthModule } from "../../src/auth/auth.module.js";
import { applyHttpSecurity } from "../../src/auth/http-security.js";
import { PrismaService } from "../../src/database/prisma.service.js";
import { ScreeningModule } from "../../src/screening/screening.module.js";

const WEB_ORIGIN = "http://localhost:3000";
const TEST_ENV: Record<string, string> = {
  NODE_ENV: "test",
  JWT_SECRET: "jwt-secret-for-tests-0123456789abcdef",
  CSRF_SECRET: "csrf-secret-for-tests-0123456789abcdef",
  WEB_ORIGINS: WEB_ORIGIN,
  ALLOW_DEV_SCREENING_CREATE: "true",
};
const PASSWORD = "correct horse battery staple";
const ANON_TOKEN = /^v1\.anon\./;
const AUTH_TOKEN = /^v1\.auth\./;

// ---------------------------------------------------------------------------
// Fake 영속성: 테스트하는 Route가 실행하는 쿼리만 대신한다.
// `select`는 따르지만 DB 제약과 Transaction은 흉내 내지 않는다.

interface StoredUser {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: Date;
}

function pick(row: StoredUser, select: Record<string, boolean>): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(select)
      .filter((key) => select[key])
      .map((key) => [key, row[key as keyof StoredUser]]),
  );
}

function createFakePrisma() {
  const users: StoredUser[] = [];
  return {
    client: {
      user: {
        create: async (args: { data: Omit<StoredUser, "createdAt">; select: Record<string, boolean> }) => {
          const row = { ...args.data, createdAt: new Date("2026-12-07T00:00:00.000Z") };
          users.push(row);
          return pick(row, args.select);
        },
        findUnique: async (args: { where: { email?: string; id?: string }; select: Record<string, boolean> }) => {
          const row = users.find((user) =>
            args.where.email !== undefined ? user.email === args.where.email : user.id === args.where.id,
          );
          return row === undefined ? null : pick(row, args.select);
        },
      },
      movie: {
        findUnique: async () => null,
      },
    },
  };
}

function fakeDatabaseModule(): DynamicModule {
  return {
    module: class FakeDatabaseModule {},
    global: true,
    providers: [{ provide: PrismaService, useValue: createFakePrisma() }],
    exports: [PrismaService],
  };
}

// ---------------------------------------------------------------------------
// Application lifecycle. 테스트마다 새 app을 만들므로 Throttler 저장소,
// Login 시도 Limiter, Fake DB의 상태가 테스트 사이에 이어지지 않는다.

interface TestApp {
  app: INestApplication;
  base: string;
}

async function startApp(): Promise<TestApp> {
  @Module({ imports: [fakeDatabaseModule(), AuthModule, ScreeningModule] })
  class TestAppModule {}

  const app = await NestFactory.create(TestAppModule, { logger: false });
  try {
    // main.ts의 bootstrap 설정을 그대로 따른다.
    applyHttpSecurity(app);
    app.setGlobalPrefix("api");
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0, "127.0.0.1");
    const { port } = app.getHttpServer().address() as AddressInfo;
    return { app, base: `http://127.0.0.1:${port}/api` };
  } catch (error) {
    // 정리 실패가 원래의 기동 오류를 가리면 안 된다.
    await app.close().catch(() => undefined);
    throw error;
  }
}

let savedEnv: Record<string, string | undefined>;

before(() => {
  savedEnv = Object.fromEntries(Object.keys(TEST_ENV).map((key) => [key, process.env[key]]));
  Object.assign(process.env, TEST_ENV);
});

after(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

let ctx: TestApp | undefined;

beforeEach(async () => {
  ctx = undefined;
  ctx = await startApp();
});

afterEach(async () => {
  const current = ctx;
  ctx = undefined;
  if (current !== undefined) await current.app.close();
});

// ---------------------------------------------------------------------------
// 최소한의 cookie jar를 가진 HTTP client.

interface SetCookie {
  name: string;
  value: string;
  attributes: Map<string, string>;
  raw: string;
}

function parseSetCookie(raw: string): SetCookie {
  const [pair, ...rest] = raw.split(";").map((part) => part.trim());
  const separator = pair.indexOf("=");
  const attributes = new Map<string, string>();
  for (const attribute of rest) {
    const index = attribute.indexOf("=");
    if (index === -1) attributes.set(attribute.toLowerCase(), "");
    else attributes.set(attribute.slice(0, index).toLowerCase(), attribute.slice(index + 1));
  }
  return { name: pair.slice(0, separator), value: pair.slice(separator + 1), attributes, raw };
}

function isCleared(cookie: SetCookie): boolean {
  const expires = cookie.attributes.get("expires");
  return (
    cookie.value === "" ||
    cookie.attributes.get("max-age") === "0" ||
    (expires !== undefined && Date.parse(expires) <= Date.now())
  );
}

class Session {
  readonly cookies = new Map<string, string>();

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  store(response: Response): SetCookie[] {
    const set = response.headers.getSetCookie().map(parseSetCookie);
    for (const cookie of set) {
      if (isCleared(cookie)) this.cookies.delete(cookie.name);
      else this.cookies.set(cookie.name, cookie.value);
    }
    return set;
  }
}

interface RequestOptions {
  session?: Session;
  origin?: string | null;
  csrfToken?: string;
  body?: unknown;
}

interface HttpResult {
  status: number;
  headers: Headers;
  body: Record<string, unknown>;
  text: string;
  cookies: SetCookie[];
}

async function request(method: string, path: string, options: RequestOptions = {}): Promise<HttpResult> {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? WEB_ORIGIN : options.origin;
  if (origin !== null) headers.origin = origin;
  if (options.csrfToken !== undefined) headers["x-csrf-token"] = options.csrfToken;
  if (options.session !== undefined && options.session.cookies.size > 0) headers.cookie = options.session.header();
  if (options.body !== undefined) headers["content-type"] = "application/json";

  assert.ok(ctx, "test app is not running");
  const response = await fetch(`${ctx.base}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const cookies = options.session?.store(response) ?? response.headers.getSetCookie().map(parseSetCookie);
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: text === "" ? {} : (JSON.parse(text) as Record<string, unknown>),
    text,
    cookies,
  };
}

function cookieNamed(cookies: SetCookie[], name: string): SetCookie {
  const cookie = cookies.find((candidate) => candidate.name === name);
  assert.ok(cookie, `expected Set-Cookie for ${name}`);
  return cookie;
}

function assertAuthCookieAttributes(cookie: SetCookie, maxAgeSeconds: number): void {
  assert.equal(cookie.attributes.has("httponly"), true, cookie.raw);
  assert.equal(cookie.attributes.get("samesite")?.toLowerCase(), "lax", cookie.raw);
  assert.equal(cookie.attributes.get("path"), "/", cookie.raw);
  assert.equal(cookie.attributes.get("max-age"), String(maxAgeSeconds), cookie.raw);
  assert.equal(cookie.attributes.has("secure"), false, cookie.raw);
  assert.equal(cookie.attributes.has("domain"), false, cookie.raw);
}

async function anonymousSession(): Promise<{ session: Session; csrfToken: string }> {
  const session = new Session();
  const response = await request("GET", "/auth/csrf", { session, origin: null });
  assert.equal(response.status, 200);
  return { session, csrfToken: response.body.csrfToken as string };
}

async function loggedInSession(email = "user@example.com"): Promise<{ session: Session; csrfToken: string }> {
  const { session, csrfToken } = await anonymousSession();
  const signup = await request("POST", "/auth/signup", {
    session,
    csrfToken,
    body: { email, password: PASSWORD, name: "홍길동" },
  });
  assert.equal(signup.status, 201);
  const login = await request("POST", "/auth/login", {
    session,
    csrfToken,
    body: { email, password: PASSWORD },
  });
  assert.equal(login.status, 200);
  return { session, csrfToken: login.body.csrfToken as string };
}

function securityCode(result: HttpResult): unknown {
  return result.body.code;
}

// ---------------------------------------------------------------------------

describe("auth lifecycle over HTTP", () => {
  test("csrf, signup, login, me, and logout issue, keep, and clear cookies and tokens as specified", async () => {
    const session = new Session();

    // 1. 새 binding Cookie와 함께 anonymous CSRF 토큰을 발급한다.
    const csrf = await request("GET", "/auth/csrf", { session, origin: null });
    assert.equal(csrf.status, 200);
    assert.deepEqual(Object.keys(csrf.body), ["csrfToken"]);
    assert.match(csrf.body.csrfToken as string, ANON_TOKEN);
    const firstBinding = cookieNamed(csrf.cookies, "csrf_binding");
    assertAuthCookieAttributes(firstBinding, 7 * 24 * 60 * 60);
    const anonToken = csrf.body.csrfToken as string;

    // 2. Signup은 passwordHash 없는 user를 반환하고 Cookie를 설정하지 않는다.
    const signup = await request("POST", "/auth/signup", {
      session,
      csrfToken: anonToken,
      body: { email: "  New.User@Example.COM ", password: PASSWORD, name: "  홍길동 " },
    });
    assert.equal(signup.status, 201);
    assert.deepEqual(Object.keys(signup.body).sort(), ["createdAt", "email", "id", "name"]);
    assert.equal(signup.body.email, "new.user@example.com");
    assert.equal(signup.body.name, "홍길동");
    assert.deepEqual(signup.cookies, []);

    // 3. Login은 access Cookie를 설정하고 binding을 삭제하며 authenticated 토큰을 반환한다.
    const login = await request("POST", "/auth/login", {
      session,
      csrfToken: anonToken,
      body: { email: "new.user@example.com", password: PASSWORD },
    });
    assert.equal(login.status, 200);
    assert.deepEqual(Object.keys(login.body).sort(), ["csrfToken", "user"]);
    assert.deepEqual(login.body.user, signup.body);
    assert.match(login.body.csrfToken as string, AUTH_TOKEN);
    const accessCookie = cookieNamed(login.cookies, "access_token");
    assertAuthCookieAttributes(accessCookie, 60 * 60);
    assert.equal(isCleared(cookieNamed(login.cookies, "csrf_binding")), true);
    assert.equal(login.text.includes(accessCookie.value), false, "access token must not appear in the body");
    assert.deepEqual([...session.cookies.keys()], ["access_token"]);

    // 4. access Cookie로 /auth/me 인증에 성공한다.
    const me = await request("GET", "/auth/me", { session, origin: null });
    assert.equal(me.status, 200);
    assert.deepEqual(me.body, signup.body);

    // 5. Logout은 access Cookie를 삭제하고 새 binding과 anonymous 토큰을 발급한다.
    const logout = await request("POST", "/auth/logout", {
      session,
      csrfToken: login.body.csrfToken as string,
    });
    assert.equal(logout.status, 200);
    assert.deepEqual(Object.keys(logout.body), ["csrfToken"]);
    assert.match(logout.body.csrfToken as string, ANON_TOKEN);
    assert.equal(isCleared(cookieNamed(logout.cookies, "access_token")), true);
    const newBinding = cookieNamed(logout.cookies, "csrf_binding");
    assertAuthCookieAttributes(newBinding, 7 * 24 * 60 * 60);
    assert.notEqual(newBinding.value, firstBinding.value);
    assert.deepEqual([...session.cookies.keys()], ["csrf_binding"]);

    const afterLogout = await request("GET", "/auth/me", { session, origin: null });
    assert.equal(afterLogout.status, 401);

    for (const result of [signup, login, me]) {
      assert.equal(result.text.includes("passwordHash"), false);
    }
  });
});

describe("auth route security over HTTP", () => {
  test("signup, login, and logout reject a missing or disallowed Origin", async () => {
    const { session, csrfToken } = await anonymousSession();
    const body = { email: "user@example.com", password: PASSWORD, name: "홍길동" };

    for (const path of ["/auth/signup", "/auth/login", "/auth/logout"]) {
      const missing = await request("POST", path, { session, csrfToken, body, origin: null });
      assert.equal(missing.status, 403, path);
      assert.equal(securityCode(missing), "ORIGIN_MISSING", path);

      const foreign = await request("POST", path, { session, csrfToken, body, origin: "https://evil.example" });
      assert.equal(foreign.status, 403, path);
      assert.equal(securityCode(foreign), "ORIGIN_NOT_ALLOWED", path);
    }
  });

  test("signup, login, and logout require a CSRF token", async () => {
    const { session } = await anonymousSession();
    const body = { email: "user@example.com", password: PASSWORD, name: "홍길동" };

    for (const path of ["/auth/signup", "/auth/login", "/auth/logout"]) {
      const result = await request("POST", path, { session, body });
      assert.equal(result.status, 403, path);
      assert.equal(securityCode(result), "CSRF_TOKEN_MISSING", path);
    }
  });

  test("logout accepts an anonymous token without a session but requires the authenticated token with one", async () => {
    const anonymous = await anonymousSession();
    const anonymousLogout = await request("POST", "/auth/logout", anonymous);
    assert.equal(anonymousLogout.status, 200);
    assert.match(anonymousLogout.body.csrfToken as string, ANON_TOKEN);

    const { session, csrfToken } = await loggedInSession();
    const binding = await request("GET", "/auth/csrf", { origin: null });
    session.cookies.set("csrf_binding", cookieNamed(binding.cookies, "csrf_binding").value);
    const withAnonToken = await request("POST", "/auth/logout", {
      session,
      csrfToken: binding.body.csrfToken as string,
    });
    assert.equal(withAnonToken.status, 403);
    assert.equal(securityCode(withAnonToken), "CSRF_TOKEN_INVALID");

    const withAuthToken = await request("POST", "/auth/logout", { session, csrfToken });
    assert.equal(withAuthToken.status, 200);
  });

  test("/auth/me requires a valid access cookie", async () => {
    const noCookie = await request("GET", "/auth/me", { origin: null });
    assert.equal(noCookie.status, 401);

    const session = new Session();
    session.cookies.set("access_token", "not-a-jwt");
    const invalidCookie = await request("GET", "/auth/me", { session, origin: null });
    assert.equal(invalidCookie.status, 401);
  });
});

describe("auth IP rate limiting over HTTP", () => {
  test("limits signup to 10 requests per minute with Retry-After, not counting Origin failures", async () => {
    const { session } = await anonymousSession();
    const body = (i: number) => ({ email: `signup${i}@example.com`, password: PASSWORD, name: "홍길동" });

    for (let i = 0; i < 5; i += 1) {
      const rejected = await request("POST", "/auth/signup", { session, body: body(i), origin: null });
      assert.equal(securityCode(rejected), "ORIGIN_MISSING");
    }
    // Origin 검사를 통과한 요청은 이후 CSRF에서 실패해도 횟수에 포함된다.
    for (let i = 0; i < 10; i += 1) {
      const counted = await request("POST", "/auth/signup", { session, body: body(i) });
      assert.equal(counted.status, 403, `request ${i + 1}`);
      assert.equal(securityCode(counted), "CSRF_TOKEN_MISSING", `request ${i + 1}`);
    }

    const limited = await request("POST", "/auth/signup", { session, body: body(10) });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.code, "RATE_LIMITED");
    const retryAfter = Number(limited.headers.get("retry-after"));
    assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 60, `Retry-After=${retryAfter}`);
  });

  test("keeps the login limit independent of an exhausted signup limit", async () => {
    const { session } = await anonymousSession();
    for (let i = 0; i <= 10; i += 1) {
      await request("POST", "/auth/signup", {
        session,
        body: { email: `signup${i}@example.com`, password: PASSWORD, name: "홍길동" },
      });
    }
    const signupLimited = await request("POST", "/auth/signup", {
      session,
      body: { email: "signup-final@example.com", password: PASSWORD, name: "홍길동" },
    });
    assert.equal(signupLimited.status, 429);

    // 카운터가 공유된다면 signup 12회와 login 30회가 login 한도 30회를 넘는다.
    // login마다 다른 email을 써서 계정 기반 지연이 결과에 영향을 주지 않게 한다.
    for (let i = 0; i < 30; i += 1) {
      const login = await request("POST", "/auth/login", {
        session,
        body: { email: `login${i}@example.com`, password: PASSWORD },
      });
      assert.equal(login.status, 403, `login ${i + 1}`);
      assert.equal(securityCode(login), "CSRF_TOKEN_MISSING", `login ${i + 1}`);
    }
  });
});

describe("POST /screenings security boundary over HTTP", () => {
  const SCREENING_BODY = {
    movieId: "ERERERERQRGBERERERERAQ",
    screenId: "IiIiIiIiQiKCIiIiIiIiAQ",
    startAt: "2026-09-20T10:30:00.000Z",
  };

  test("is blocked by the dev guard when screening creation is disabled", async () => {
    const { session, csrfToken } = await loggedInSession();
    const previous = process.env.ALLOW_DEV_SCREENING_CREATE;
    process.env.ALLOW_DEV_SCREENING_CREATE = "false";
    try {
      const result = await request("POST", "/screenings", { session, csrfToken, body: SCREENING_BODY });
      assert.equal(result.status, 403);
    } finally {
      if (previous === undefined) delete process.env.ALLOW_DEV_SCREENING_CREATE;
      else process.env.ALLOW_DEV_SCREENING_CREATE = previous;
    }
  });

  test("requires an allowed Origin, an access cookie, and an authenticated CSRF token before reaching the service", async () => {
    const { session, csrfToken } = await loggedInSession();

    const noOrigin = await request("POST", "/screenings", { session, csrfToken, body: SCREENING_BODY, origin: null });
    assert.equal(noOrigin.status, 403);
    assert.equal(securityCode(noOrigin), "ORIGIN_MISSING");

    const anonymous = await anonymousSession();
    const noAccessCookie = await request("POST", "/screenings", { ...anonymous, body: SCREENING_BODY });
    assert.equal(noAccessCookie.status, 401);

    const binding = await request("GET", "/auth/csrf", { origin: null });
    session.cookies.set("csrf_binding", cookieNamed(binding.cookies, "csrf_binding").value);
    const anonToken = await request("POST", "/screenings", {
      session,
      csrfToken: binding.body.csrfToken as string,
      body: SCREENING_BODY,
    });
    assert.equal(anonToken.status, 403);
    assert.equal(securityCode(anonToken), "CSRF_TOKEN_INVALID");

    // 모든 Guard를 통과하면 요청이 ScreeningService에 도달하고,
    // Fake DB가 movie 조회에 "not found"로 응답한다.
    const allowed = await request("POST", "/screenings", { session, csrfToken, body: SCREENING_BODY });
    assert.equal(allowed.status, 404);
    assert.equal(allowed.body.message, "Movie not found");
  });
});
