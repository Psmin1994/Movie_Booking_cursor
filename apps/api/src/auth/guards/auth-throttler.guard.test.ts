import "reflect-metadata";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it, type TestContext } from "node:test";
import {
  Global,
  HttpException,
  Module,
  ValidationPipe,
  type ExecutionContext,
  type INestApplication,
} from "@nestjs/common";
import { NestFactory, Reflector } from "@nestjs/core";
import {
  getStorageToken,
  normalizeIp,
  Throttle,
  ThrottlerStorageService,
  type ThrottlerModuleOptions,
} from "@nestjs/throttler";
import { PrismaService } from "../../database/prisma.service.js";
import { AuthModule } from "../auth.module.js";
import { applyHttpSecurity } from "../http-security.js";
import { LoginAttemptLimiter } from "../login-attempt-limiter.js";
import { hashPassword } from "../password.js";
import { RATE_LIMITED_BODY } from "../security-error.js";
import {
  AuthThrottlerGuard,
  IP_RATE_LIMIT_TTL_MS,
  LOGIN_IP_LIMIT,
  SIGNUP_IP_LIMIT,
} from "./auth-throttler.guard.js";
import { CsrfGuard } from "./csrf.guard.js";

const OPTIONS: ThrottlerModuleOptions = {
  throttlers: [{ name: "default", ttl: IP_RATE_LIMIT_TTL_MS, limit: LOGIN_IP_LIMIT }],
};
const EXPOSED_HEADERS = "Retry-After,X-RateLimit-Limit,X-RateLimit-Remaining,X-RateLimit-Reset";

class AuthRoutes {
  login(): void {}

  @Throttle({ default: { limit: SIGNUP_IP_LIMIT, ttl: IP_RATE_LIMIT_TTL_MS } })
  signup(): void {}
}

interface FakeResponse {
  headers: Record<string, string | number>;
  header(name: string, value: string | number): void;
}

function createGuard(storage = new ThrottlerStorageService()) {
  return { guard: new AuthThrottlerGuard(OPTIONS, storage, new Reflector()), storage };
}

function call(guard: AuthThrottlerGuard, ip: string, route: "login" | "signup" = "login") {
  const res: FakeResponse = {
    headers: {},
    header(name, value) {
      this.headers[name] = value;
    },
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => ({ ip, headers: {} }), getResponse: () => res }),
    getHandler: () => AuthRoutes.prototype[route],
    getClass: () => AuthRoutes,
  } as unknown as ExecutionContext;
  return { promise: guard.canActivate(context), res };
}

async function isAllowed(guard: AuthThrottlerGuard, ip: string, route: "login" | "signup" = "login"): Promise<boolean> {
  try {
    return await call(guard, ip, route).promise;
  } catch (error) {
    if (error instanceof HttpException && error.getStatus() === 429) return false;
    throw error;
  }
}

async function hits(guard: AuthThrottlerGuard, ip: string, count: number, route: "login" | "signup" = "login") {
  const results: boolean[] = [];
  for (let i = 0; i < count; i++) results.push(await isAllowed(guard, ip, route));
  return results;
}

function enableDateMock(t: TestContext): void {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
}

describe("AuthThrottlerGuard (unit)", () => {
  it("uses the approved limits: login 30 and signup 10 per 60 seconds", () => {
    assert.equal(LOGIN_IP_LIMIT, 30);
    assert.equal(SIGNUP_IP_LIMIT, 10);
    assert.equal(IP_RATE_LIMIT_TTL_MS, 60_000);
  });

  it("allows 30 login requests per IP, then throws the approved 429 with Retry-After", async () => {
    const { guard } = createGuard();
    assert.deepEqual(await hits(guard, "203.0.113.1", 30), Array(30).fill(true));

    const { promise, res } = call(guard, "203.0.113.1");
    await assert.rejects(promise, (error) => {
      assert.ok(error instanceof HttpException);
      assert.equal(error.getStatus(), 429);
      assert.deepEqual(error.getResponse(), RATE_LIMITED_BODY);
      return true;
    });
    assert.equal(res.headers["Retry-After"], 60);
  });

  it("keeps separate counters for different IPs and one counter per IP", async () => {
    const { guard } = createGuard();
    await hits(guard, "203.0.113.1", 31);

    assert.equal(await isAllowed(guard, "203.0.113.1"), false);
    assert.equal(await isAllowed(guard, "203.0.113.2"), true);
    assert.equal(await isAllowed(guard, "198.51.100.7"), true);
  });

  it("normalizes IPv4-mapped IPv6 and groups IPv6 by /64 like the default tracker", async () => {
    assert.equal(normalizeIp("::ffff:203.0.113.1"), "203.0.113.1");
    assert.equal(normalizeIp("2001:db8:1:2::1"), "2001:db8:1:2::/64");
    assert.equal(normalizeIp("2001:db8:1:2:ffff::9"), "2001:db8:1:2::/64");
    assert.equal(normalizeIp("::1"), "::1");

    const { guard } = createGuard();
    await hits(guard, "203.0.113.1", 30);
    assert.equal(await isAllowed(guard, "::ffff:203.0.113.1"), false);

    await hits(guard, "2001:db8:1:2::1", 30);
    assert.equal(await isAllowed(guard, "2001:db8:1:2:ffff::9"), false);
    assert.equal(await isAllowed(guard, "2001:db8:1:3::1"), true);
  });

  it("applies the @Throttle limit of 10 to signup with a counter independent of login", async () => {
    const { guard } = createGuard();
    assert.deepEqual(await hits(guard, "203.0.113.1", 11, "signup"), [...Array(10).fill(true), false]);
    assert.equal(await isAllowed(guard, "203.0.113.1", "login"), true);
    assert.equal(await isAllowed(guard, "203.0.113.2", "signup"), true);

    await hits(guard, "203.0.113.9", 31, "login");
    assert.equal(await isAllowed(guard, "203.0.113.9", "signup"), true);
  });

  it("keeps blocking until the block expires, then allows again (Date mock)", async (t) => {
    enableDateMock(t);
    const { guard } = createGuard();
    await hits(guard, "203.0.113.1", 31);

    t.mock.timers.tick(59_000);
    const { promise, res } = call(guard, "203.0.113.1");
    await assert.rejects(promise, HttpException);
    assert.equal(res.headers["Retry-After"], 1);

    t.mock.timers.tick(1_000);
    assert.deepEqual(await hits(guard, "203.0.113.1", 30), Array(30).fill(true));
    assert.equal(await isAllowed(guard, "203.0.113.1"), false);
  });

  it("uses a sliding window: hits expire individually 60s after they were made", async (t) => {
    enableDateMock(t);
    const { guard } = createGuard();
    await hits(guard, "203.0.113.1", 15);
    t.mock.timers.tick(30_000);
    await hits(guard, "203.0.113.1", 15);

    t.mock.timers.tick(30_000);
    assert.deepEqual(await hits(guard, "203.0.113.1", 15), Array(15).fill(true));
    assert.equal(await isAllowed(guard, "203.0.113.1"), false);
  });

  it("is fully reset by onApplicationShutdown(), but not by clearing storage alone", async () => {
    const { guard, storage } = createGuard();
    await hits(guard, "203.0.113.1", 30);
    storage.storage.clear();
    assert.equal(await isAllowed(guard, "203.0.113.1"), false);

    storage.onApplicationShutdown();
    assert.deepEqual(await hits(guard, "203.0.113.1", 30), Array(30).fill(true));
  });
});

const ENV_KEYS = ["NODE_ENV", "JWT_SECRET", "CSRF_SECRET", "WEB_ORIGINS"] as const;
const WEB_ORIGIN = "http://localhost:3000";
const PASSWORD = "correct password";
const LOGIN_FAIL = { email: "user@example.com", password: "wrong password" };
const LOGIN_INVALID = { email: "bad", password: "" };

// Distinct emails keep IP-limit tests clear of the per-account delay.
function loginFail(index: number): object {
  return { email: `unknown${index}@example.com`, password: "wrong password" };
}

let passwordHash: string;

before(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

async function startApp() {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef";
  process.env.CSRF_SECRET = "test-csrf-secret-0123456789abcdef";
  process.env.WEB_ORIGINS = WEB_ORIGIN;

  const emails = new Set<string>();
  const fakePrisma = {
    client: {
      user: {
        findUnique: async ({ where }: { where: { email?: string } }) =>
          where.email === "user@example.com"
            ? { id: "ERERERERQRGBERERERERAQ", email: "user@example.com", name: "Kim", createdAt: new Date(0), passwordHash }
            : null,
        create: async ({ data }: { data: { id: string; email: string; name: string } }) => {
          emails.add(data.email);
          return { id: data.id, email: data.email, name: data.name, createdAt: new Date(0) };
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
  const storage = app.get<ThrottlerStorageService>(getStorageToken());
  const loginAttempts = app.get(LoginAttemptLimiter);
  return { app, base: `http://127.0.0.1:${port}/api`, storage, loginAttempts };
}

type App = Awaited<ReturnType<typeof startApp>>;

interface Session {
  cookie: string;
  csrfToken: string;
}

async function anonymousSession(ctx: App): Promise<Session> {
  const response = await fetch(`${ctx.base}/auth/csrf`);
  const [pair] = response.headers.getSetCookie()[0].split(";");
  const { csrfToken } = (await response.json()) as { csrfToken: string };
  return { cookie: pair, csrfToken };
}

function post(
  ctx: App,
  path: "/auth/login" | "/auth/signup",
  body: object,
  session: Session,
  options: { origin?: string; csrfToken?: string | null } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    origin: options.origin ?? WEB_ORIGIN,
    cookie: session.cookie,
  };
  const csrfToken = options.csrfToken === undefined ? session.csrfToken : options.csrfToken;
  if (csrfToken !== null) headers["x-csrf-token"] = csrfToken;
  return fetch(`${ctx.base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

async function postMany(
  ctx: App,
  path: "/auth/login" | "/auth/signup",
  bodies: object[],
  session: Session,
  options: { origin?: string; csrfToken?: string | null } = {},
): Promise<Response[]> {
  const responses: Response[] = [];
  for (const body of bodies) {
    const response = await post(ctx, path, body, session, options);
    await response.arrayBuffer();
    responses.push(response);
  }
  return responses;
}

function signupBody(index: number): object {
  return { email: `new${index}@example.com`, password: "new password", name: "Lee" };
}

function range(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index);
}

async function assertRateLimited(response: Response): Promise<void> {
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), RATE_LIMITED_BODY);
  assert.equal(response.headers.get("retry-after"), "60");
  assert.equal(response.headers.get("access-control-expose-headers"), EXPOSED_HEADERS);
  assert.deepEqual(response.headers.getSetCookie(), []);
}

describe("auth rate limiting (HTTP)", () => {
  let ctx: App;
  before(async () => {
    ctx = await startApp();
  });
  after(async () => {
    await ctx.app.close();
  });
  beforeEach(() => {
    ctx.storage.onApplicationShutdown();
    ctx.loginAttempts.onApplicationShutdown();
  });

  it("allows 30 logins per minute per IP and rejects the 31st with the approved 429", async () => {
    const session = await anonymousSession(ctx);
    const allowed = await postMany(ctx, "/auth/login", range(30).map(loginFail), session);

    allowed.forEach((response, index) => {
      assert.equal(response.status, 401, `request ${index + 1}`);
      assert.equal(response.headers.get("x-ratelimit-limit"), "30");
      assert.equal(response.headers.get("x-ratelimit-remaining"), String(29 - index));
      assert.ok(Number(response.headers.get("x-ratelimit-reset")) > 0);
      assert.equal(response.headers.get("access-control-expose-headers"), EXPOSED_HEADERS);
    });

    await assertRateLimited(await post(ctx, "/auth/login", loginFail(30), session));
  });

  it("allows 10 signups per minute per IP and rejects the 11th", async () => {
    const session = await anonymousSession(ctx);
    const allowed = await postMany(ctx, "/auth/signup", range(10).map(signupBody), session);

    assert.deepEqual(allowed.map((response) => response.status), Array(10).fill(201));
    assert.deepEqual(allowed.map((response) => response.headers.get("x-ratelimit-limit")), Array(10).fill("10"));
    assert.equal(allowed[9].headers.get("x-ratelimit-remaining"), "0");

    await assertRateLimited(await post(ctx, "/auth/signup", signupBody(10), session));
  });

  it("keeps login and signup counters independent", async () => {
    const session = await anonymousSession(ctx);
    await postMany(ctx, "/auth/login", Array(30).fill(LOGIN_INVALID), session);
    assert.equal((await post(ctx, "/auth/login", LOGIN_INVALID, session)).status, 429);

    const signup = await post(ctx, "/auth/signup", signupBody(0), session);
    assert.equal(signup.status, 201);
    assert.equal(signup.headers.get("x-ratelimit-remaining"), "9");
  });

  it("keeps login available after signup is exhausted", async () => {
    const session = await anonymousSession(ctx);
    await postMany(ctx, "/auth/signup", Array(10).fill({}), session);
    assert.equal((await post(ctx, "/auth/signup", signupBody(0), session)).status, 429);

    const login = await post(ctx, "/auth/login", LOGIN_INVALID, session);
    assert.equal(login.status, 400);
    assert.equal(login.headers.get("x-ratelimit-remaining"), "29");
  });

  it("keeps rejecting while blocked and allows again after the block expires (Date mock)", async (t) => {
    enableDateMock(t);
    const session = await anonymousSession(ctx);
    await postMany(ctx, "/auth/login", Array(31).fill(LOGIN_INVALID), session);

    const steps: Array<[advanceMs: number, retryAfter: string]> = [
      [0, "60"],
      [30_000, "30"],
      [29_000, "1"],
    ];
    for (const [advanceMs, retryAfter] of steps) {
      t.mock.timers.tick(advanceMs);
      const blocked = await post(ctx, "/auth/login", LOGIN_INVALID, session);
      assert.equal(blocked.status, 429);
      assert.equal(blocked.headers.get("retry-after"), retryAfter);
      await blocked.arrayBuffer();
    }

    t.mock.timers.tick(1_000);
    const allowed = await post(ctx, "/auth/login", LOGIN_FAIL, session);
    assert.equal(allowed.status, 401);
    assert.equal(allowed.headers.get("x-ratelimit-remaining"), "29");
  });

  it("does not count Origin failures", async () => {
    const session = await anonymousSession(ctx);
    const rejected = await postMany(ctx, "/auth/login", Array(35).fill(LOGIN_FAIL), session, {
      origin: "http://evil.example",
    });
    assert.ok(rejected.every((response) => response.status === 403));
    assert.ok(rejected.every((response) => response.headers.get("x-ratelimit-remaining") === null));

    const allowed = await post(ctx, "/auth/login", LOGIN_FAIL, session);
    assert.equal(allowed.status, 401);
    assert.equal(allowed.headers.get("x-ratelimit-remaining"), "29");
  });

  it("counts CSRF failures and 400 validation failures", async () => {
    const session = await anonymousSession(ctx);
    const csrfFailures = await postMany(ctx, "/auth/login", Array(15).fill(LOGIN_FAIL), session, { csrfToken: "garbage" });
    const invalid = await postMany(ctx, "/auth/login", Array(15).fill(LOGIN_INVALID), session);

    assert.ok(csrfFailures.every((response) => response.status === 403));
    assert.ok(invalid.every((response) => response.status === 400));
    assert.equal(invalid[14].headers.get("x-ratelimit-remaining"), "0");

    await assertRateLimited(await post(ctx, "/auth/login", LOGIN_FAIL, session));
  });

  it("blocks over-limit requests before the CSRF guard and scrypt run", async (t) => {
    const session = await anonymousSession(ctx);
    await postMany(ctx, "/auth/login", Array(30).fill(LOGIN_INVALID), session);
    await postMany(ctx, "/auth/signup", Array(10).fill({}), session);

    const csrf = t.mock.method(CsrfGuard.prototype, "canActivate");
    const scrypt = t.mock.method(crypto, "scrypt");

    await assertRateLimited(await post(ctx, "/auth/login", LOGIN_FAIL, session));
    await assertRateLimited(await post(ctx, "/auth/login", LOGIN_FAIL, session, { csrfToken: null }));
    await assertRateLimited(await post(ctx, "/auth/signup", signupBody(0), session));

    assert.equal(csrf.mock.callCount(), 0);
    assert.equal(scrypt.mock.callCount(), 0);

    ctx.storage.onApplicationShutdown();
    const allowed = await post(ctx, "/auth/login", LOGIN_FAIL, session);
    assert.equal(allowed.status, 401);
    assert.equal(csrf.mock.callCount(), 1);
    assert.ok(scrypt.mock.callCount() >= 1);
  });

  it("does not rate limit csrf, me, or logout", async () => {
    const session = await anonymousSession(ctx);
    for (let i = 0; i < 35; i++) {
      const csrf = await fetch(`${ctx.base}/auth/csrf`, { headers: { cookie: session.cookie } });
      assert.equal(csrf.status, 200);
      assert.equal(csrf.headers.get("x-ratelimit-limit"), null);
      await csrf.arrayBuffer();
    }

    const me = await fetch(`${ctx.base}/auth/me`);
    assert.equal(me.status, 401);
    assert.equal(me.headers.get("x-ratelimit-limit"), null);

    const logout = await fetch(`${ctx.base}/auth/logout`, {
      method: "POST",
      headers: { origin: WEB_ORIGIN, cookie: session.cookie, "x-csrf-token": session.csrfToken },
    });
    assert.equal(logout.status, 200);
    assert.equal(logout.headers.get("x-ratelimit-limit"), null);
  });
});
