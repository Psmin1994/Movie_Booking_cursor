import "reflect-metadata";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it, type TestContext } from "node:test";
import {
  Global,
  HttpException,
  Module,
  UnauthorizedException,
  ValidationPipe,
  type INestApplication,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { getStorageToken, type ThrottlerStorageService } from "@nestjs/throttler";
import { Prisma } from "@movie-booking/database-prisma";
import { PrismaService } from "../database/prisma.service.js";
import { AuthModule } from "./auth.module.js";
import { AuthService } from "./auth.service.js";
import { applyHttpSecurity } from "./http-security.js";
import { createJwtService } from "./jwt.js";
import { LoginAttemptLimiter, type LoginAttemptClock } from "./login-attempt-limiter.js";
import { createDummyPasswordHash, hashPassword } from "./password.js";
import { RATE_LIMITED_BODY } from "./security-error.js";

const CSRF_SECRET = "test-csrf-secret-0123456789abcdef";
const PASSWORD = "correct password";
const USER_EMAIL = "user@example.com";
const CREATED_AT = new Date("2026-12-06T00:00:00.000Z");

let passwordHash: string;
let dummyHash: string;

before(async () => {
  passwordHash = await hashPassword(PASSWORD);
  dummyHash = await createDummyPasswordHash();
});

function storedUser() {
  return { id: "ERERERERQRGBERERERERAQ", email: USER_EMAIL, name: "Kim", createdAt: CREATED_AT, passwordHash };
}

function fakeClock() {
  const sleeps: number[] = [];
  const clock: LoginAttemptClock = {
    now: () => 1_000_000,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    setTimer: () => () => {},
  };
  return { clock, sleeps };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type ScryptCallback = (error: Error | null, key: Buffer) => void;
type ScryptFunction = (...args: unknown[]) => void;

/** Wraps crypto.scrypt; `hold(call)` may return a promise that delays that call's callback. */
function spyScrypt(t: TestContext, hold: (call: number) => Promise<Error | void> | undefined) {
  const original = crypto.scrypt as unknown as ScryptFunction;
  const stats = { calls: 0, active: 0, maxActive: 0, passwords: [] as string[] };
  t.mock.method(crypto, "scrypt", ((...args: unknown[]) => {
    const call = stats.calls++;
    stats.active += 1;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    stats.passwords.push(String(args[0]));
    const callback = args[args.length - 1] as ScryptCallback;
    const finish: ScryptCallback = (error, key) => {
      stats.active -= 1;
      callback(error, key);
    };
    const held = hold(call);
    if (held === undefined) {
      original.call(crypto, ...args.slice(0, -1), finish);
      return;
    }
    void held.then((error) => {
      if (error) finish(error, Buffer.alloc(0));
      else original.call(crypto, ...args.slice(0, -1), finish);
    });
  }) as unknown as typeof crypto.scrypt);
  return stats;
}

function queueLength(limiter: LoginAttemptLimiter, email = USER_EMAIL): number {
  const { inFlight } = limiter as unknown as { inFlight: Map<string, { queue: unknown[] }> };
  return inFlight.get(limiter.accountKey(email))?.queue.length ?? 0;
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.fail("condition not reached");
}

function createService(findUnique: (email: string) => Promise<ReturnType<typeof storedUser> | null>) {
  const { clock, sleeps } = fakeClock();
  const limiter = new LoginAttemptLimiter(CSRF_SECRET, clock);
  const prisma = {
    client: { user: { findUnique: ({ where }: { where: { email: string } }) => findUnique(where.email) } },
  };
  const service = new AuthService(
    prisma as unknown as PrismaService,
    createJwtService({ jwtSecret: "test-jwt-secret-0123456789abcdef" }),
    dummyHash,
    limiter,
  );
  return { service, limiter, sleeps };
}

const existingOnly = async (email: string) => (email === USER_EMAIL ? storedUser() : null);

async function failLogin(service: AuthService, email: string): Promise<HttpException> {
  try {
    await service.login({ email, password: "wrong password" });
  } catch (error) {
    assert.ok(error instanceof HttpException);
    return error;
  }
  assert.fail("expected login to fail");
}

async function delaysOf(
  service: AuthService,
  sleeps: number[],
  emails: string[],
): Promise<number[]> {
  const delays: number[] = [];
  for (const email of emails) {
    const before = sleeps.length;
    await failLogin(service, email);
    delays.push(sleeps.length > before ? sleeps[sleeps.length - 1] : 0);
  }
  return delays;
}

const SIX_DELAYS = [0, 0, 0, 0, 0, 1000];

describe("AuthService.login account protection", () => {
  it("shares one history across case and whitespace variants of the email", async () => {
    const { service, sleeps } = createService(existingOnly);
    const variants = ["user@example.com", "  User@Example.COM", "USER@EXAMPLE.COM  ", "\tuser@EXAMPLE.com", "uSeR@example.com", " user@example.com "];

    assert.deepEqual(await delaysOf(service, sleeps, variants), SIX_DELAYS);
  });

  it("applies the same delays and the same 401 to existing and unknown accounts", async () => {
    const existing = createService(existingOnly);
    const unknown = createService(existingOnly);

    const existingDelays = await delaysOf(existing.service, existing.sleeps, Array(9).fill(USER_EMAIL));
    const unknownDelays = await delaysOf(unknown.service, unknown.sleeps, Array(9).fill("nobody@example.com"));
    assert.deepEqual(existingDelays, unknownDelays);
    assert.deepEqual(existingDelays, [0, 0, 0, 0, 0, 1000, 1000, 1000, 2000]);

    const existingError = await failLogin(existing.service, USER_EMAIL);
    const unknownError = await failLogin(unknown.service, "nobody@example.com");
    assert.ok(existingError instanceof UnauthorizedException);
    assert.deepEqual(existingError.getResponse(), unknownError.getResponse());
  });

  it("applies the delay before the user lookup", async () => {
    const order: string[] = [];
    const { service, limiter } = createService(async (email) => {
      order.push("lookup");
      return existingOnly(email);
    });
    for (let i = 0; i < 5; i++) await failLogin(service, USER_EMAIL);
    (limiter as unknown as { clock: LoginAttemptClock }).clock.sleep = async () => {
      order.push("sleep");
    };
    order.length = 0;

    await failLogin(service, USER_EMAIL);
    assert.deepEqual(order, ["sleep", "lookup"]);
  });

  it("resets the history after a successful login", async () => {
    const { service, limiter, sleeps } = createService(existingOnly);
    for (let i = 0; i < 7; i++) await failLogin(service, USER_EMAIL);

    const result = await service.login({ email: USER_EMAIL, password: PASSWORD });
    assert.equal(result.user.email, USER_EMAIL);
    assert.equal(limiter.effectiveFailures(limiter.accountKey(USER_EMAIL)), 0);
    assert.deepEqual(await delaysOf(service, sleeps, [USER_EMAIL]), [0]);
  });

  it("keeps different emails on separate histories", async () => {
    const { service, sleeps } = createService(existingOnly);
    await delaysOf(service, sleeps, Array(10).fill(USER_EMAIL));

    assert.deepEqual(await delaysOf(service, sleeps, ["nobody@example.com"]), [0]);
  });

  it("queues two concurrent logins for the same account and rejects the next with 429, not 401", async () => {
    const gate = deferred();
    let lookups = 0;
    const { service, limiter } = createService(async (email) => {
      lookups += 1;
      if (lookups === 1) await gate.promise;
      return existingOnly(email);
    });

    const running = failLogin(service, USER_EMAIL);
    const queued = [failLogin(service, " User@Example.com"), failLogin(service, "USER@EXAMPLE.COM")];
    for (const email of [USER_EMAIL, " USER@example.com "]) {
      const busy = await failLogin(service, email);
      assert.equal(busy.getStatus(), 429);
      assert.deepEqual(busy.getResponse(), RATE_LIMITED_BODY);
    }
    assert.equal(lookups, 1);
    assert.equal(queueLength(limiter), 2);

    gate.resolve();
    const statuses = (await Promise.all([running, ...queued])).map((error) => error.getStatus());
    assert.deepEqual(statuses, [401, 401, 401]);
    assert.equal(lookups, 3);
    assert.equal(limiter.effectiveFailures(limiter.accountKey(USER_EMAIL)), 3);
  });

  it("hands the slot to the queued login after a database error, without counting the error", async () => {
    const gate = deferred();
    let lookups = 0;
    const { service, limiter } = createService(async (email) => {
      lookups += 1;
      if (lookups === 1) {
        await gate.promise;
        throw new Error("connection lost");
      }
      return existingOnly(email);
    });

    const broken = service.login({ email: USER_EMAIL, password: "wrong password" });
    const queued = failLogin(service, USER_EMAIL);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(queueLength(limiter), 1);

    gate.resolve();
    await assert.rejects(broken, /connection lost/);
    assert.equal((await queued).getStatus(), 401);
    assert.equal(limiter.effectiveFailures(limiter.accountKey(USER_EMAIL)), 1);
    assert.equal(queueLength(limiter), 0);
  });

  it("hands the slot to the queued login after a scrypt error, without counting the error", async (t) => {
    const gate = deferred();
    const { service, limiter } = createService(existingOnly);
    const scrypt = spyScrypt(t, (call) =>
      call === 0 ? gate.promise.then(() => new Error("scrypt failed")) : undefined,
    );

    const broken = service.login({ email: USER_EMAIL, password: "wrong password" });
    const queued = failLogin(service, USER_EMAIL);
    await waitFor(() => scrypt.calls === 1 && queueLength(limiter) === 1);

    gate.resolve();
    await assert.rejects(broken, /scrypt failed/);
    assert.equal((await queued).getStatus(), 401);
    assert.equal(scrypt.calls, 2);
    assert.equal(scrypt.maxActive, 1);
    assert.equal(limiter.effectiveFailures(limiter.accountKey(USER_EMAIL)), 1);
  });
});

const ENV_KEYS = ["NODE_ENV", "JWT_SECRET", "CSRF_SECRET", "WEB_ORIGINS"] as const;
const WEB_ORIGIN = "http://localhost:3000";

async function startApp() {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef";
  process.env.CSRF_SECRET = CSRF_SECRET;
  process.env.WEB_ORIGINS = WEB_ORIGIN;

  const emails = new Set<string>([USER_EMAIL]);
  const fakePrisma = {
    client: {
      user: {
        findUnique: async ({ where }: { where: { email?: string } }) => existingOnly(where.email ?? ""),
        create: async ({ data }: { data: { id: string; email: string; name: string } }) => {
          if (emails.has(data.email)) {
            throw new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "test" });
          }
          emails.add(data.email);
          return { id: data.id, email: data.email, name: data.name, createdAt: CREATED_AT };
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
  return {
    app,
    port,
    storage: app.get<ThrottlerStorageService>(getStorageToken()),
    limiter: app.get(LoginAttemptLimiter),
  };
}

type App = Awaited<ReturnType<typeof startApp>>;

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function request(
  ctx: App,
  localAddress: string,
  method: "GET" | "POST",
  path: string,
  headers: Record<string, string> = {},
  body?: object,
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: ctx.port, localAddress, method, path: `/api${path}`, headers },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (data += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

interface Session {
  cookie: string;
  csrfToken: string;
}

async function anonymousSession(ctx: App, localAddress: string): Promise<Session> {
  const response = await request(ctx, localAddress, "GET", "/auth/csrf");
  const [pair] = (response.headers["set-cookie"] ?? [])[0].split(";");
  return { cookie: pair, csrfToken: (JSON.parse(response.body) as { csrfToken: string }).csrfToken };
}

function post(ctx: App, localAddress: string, path: string, session: Session, body: object): Promise<HttpResult> {
  return request(
    ctx,
    localAddress,
    "POST",
    path,
    { "content-type": "application/json", origin: WEB_ORIGIN, cookie: session.cookie, "x-csrf-token": session.csrfToken },
    body,
  );
}

function recordSleeps(t: TestContext, limiter: LoginAttemptLimiter): number[] {
  const sleeps: number[] = [];
  const { clock } = limiter as unknown as { clock: LoginAttemptClock };
  t.mock.method(clock, "sleep", async (ms: number) => {
    sleeps.push(ms);
  });
  return sleeps;
}

describe("account-based login protection (HTTP)", () => {
  let ctx: App;
  before(async () => {
    ctx = await startApp();
  });
  after(async () => {
    await ctx.app.close();
  });
  beforeEach(() => {
    ctx.storage.onApplicationShutdown();
    ctx.limiter.onApplicationShutdown();
  });

  it("shares the account history across client IPs while IP counters stay separate", async (t) => {
    const sleeps = recordSleeps(t, ctx.limiter);
    const ips = ["127.0.0.1", "127.0.0.2", "127.0.0.3"];
    const sessions = await Promise.all(ips.map((ip) => anonymousSession(ctx, ip)));

    for (let i = 0; i < 6; i++) {
      const ip = i % ips.length;
      const response = await post(ctx, ips[ip], "/auth/login", sessions[ip], {
        email: i % 2 === 0 ? USER_EMAIL : " User@Example.com ",
        password: "wrong password",
      });
      assert.equal(response.status, 401);
      assert.equal(response.headers["x-ratelimit-remaining"], String(29 - Math.floor(i / ips.length)));
    }

    assert.deepEqual(sleeps, [1000]);
    assert.equal(ctx.limiter.effectiveFailures(ctx.limiter.accountKey(USER_EMAIL)), 6);
  });

  it("does not let signup read or change the login history", async (t) => {
    const sleeps = recordSleeps(t, ctx.limiter);
    const key = ctx.limiter.accountKey(USER_EMAIL);
    const session = await anonymousSession(ctx, "127.0.0.1");
    for (let i = 0; i < 3; i++) {
      await post(ctx, "127.0.0.1", "/auth/login", session, { email: USER_EMAIL, password: "wrong password" });
    }

    const conflict = await post(ctx, "127.0.0.1", "/auth/signup", session, {
      email: USER_EMAIL,
      password: "new password",
      name: "Lee",
    });
    const created = await post(ctx, "127.0.0.1", "/auth/signup", session, {
      email: "fresh@example.com",
      password: "new password",
      name: "Lee",
    });
    assert.equal(conflict.status, 409);
    assert.equal(created.status, 201);

    assert.equal(ctx.limiter.effectiveFailures(key), 3);
    assert.equal(ctx.limiter.effectiveFailures(ctx.limiter.accountKey("fresh@example.com")), 0);
    assert.deepEqual(sleeps, []);
  });

  it("runs concurrent same-account logins one scrypt at a time in FIFO order", async (t) => {
    const { clock } = ctx.limiter as unknown as { clock: LoginAttemptClock };
    t.mock.method(clock, "setTimer", () => () => {});
    const sleeps = recordSleeps(t, ctx.limiter);
    const gate = deferred();
    const scrypt = spyScrypt(t, (call) => (call === 0 ? gate.promise : undefined));
    const session = await anonymousSession(ctx, "127.0.0.1");
    const login = (password: string) =>
      post(ctx, "127.0.0.1", "/auth/login", session, { email: USER_EMAIL, password });

    const first = login("wrong 1");
    await waitFor(() => scrypt.calls === 1);
    const second = login("wrong 2");
    await waitFor(() => queueLength(ctx.limiter) === 1);
    const third = login("wrong 3");
    await waitFor(() => queueLength(ctx.limiter) === 2);

    const fourth = await login("wrong 4");
    assert.equal(fourth.status, 429);
    assert.deepEqual(JSON.parse(fourth.body), RATE_LIMITED_BODY);
    assert.equal(fourth.headers["retry-after"], undefined);
    assert.equal(scrypt.calls, 1);

    gate.resolve();
    const responses = await Promise.all([first, second, third]);
    assert.deepEqual(responses.map((response) => response.status), [401, 401, 401]);
    assert.deepEqual(scrypt.passwords, ["wrong 1", "wrong 2", "wrong 3"]);
    assert.equal(scrypt.maxActive, 1);
    assert.deepEqual(sleeps, []);
    assert.equal(queueLength(ctx.limiter), 0);
  });

  it("returns the identical 401 response for existing and unknown accounts", async () => {
    const session = await anonymousSession(ctx, "127.0.0.1");
    const existing = await post(ctx, "127.0.0.1", "/auth/login", session, { email: USER_EMAIL, password: "wrong password" });
    const unknown = await post(ctx, "127.0.0.1", "/auth/login", session, {
      email: "nobody@example.com",
      password: "wrong password",
    });

    assert.equal(existing.status, 401);
    assert.equal(unknown.status, existing.status);
    assert.equal(unknown.body, existing.body);
    assert.equal(unknown.headers["set-cookie"], undefined);
  });
});
