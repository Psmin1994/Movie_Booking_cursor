import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import {
  LOGIN_FAILURE_WINDOW_MS,
  LoginAttemptLimiter,
  loginDelayMs,
  MAX_CONCURRENT_VERIFICATIONS_PER_ACCOUNT,
  MAX_FAILURE_HISTORY,
  MAX_QUEUED_VERIFICATIONS_PER_ACCOUNT,
  VERIFICATION_QUEUE_TIMEOUT_MS,
  type LoginAttemptClock,
  type LoginAttemptOutcome,
} from "./login-attempt-limiter.js";

const SECRET = "test-csrf-secret-0123456789abcdef";
const EMAIL = "victim@example.com";
const fail = async () => null;

interface FakeTimer {
  due: number;
  ms: number;
  callback: () => void;
  active: boolean;
}

/** Virtual time: timers fire only from tick(); sleep() records the delay and returns at once. */
function fakeClock(options: { sleepAdvancesTime?: boolean } = {}) {
  const sleeps: number[] = [];
  const timers: FakeTimer[] = [];
  let current = 1_000_000;
  const clock: LoginAttemptClock = {
    now: () => current,
    sleep: async (ms) => {
      sleeps.push(ms);
      if (options.sleepAdvancesTime) current += ms;
    },
    setTimer: (ms, callback) => {
      const timer: FakeTimer = { due: current + ms, ms, callback, active: true };
      timers.push(timer);
      return () => {
        timer.active = false;
      };
    },
  };
  return {
    clock,
    sleeps,
    timers,
    activeTimers: () => timers.filter((timer) => timer.active).length,
    tick(ms: number) {
      current += ms;
      for (const timer of timers) {
        if (timer.active && timer.due <= current) {
          timer.active = false;
          timer.callback();
        }
      }
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A verification that logs when it starts and settles only when the test says so. */
function controlled(log: string[], name: string) {
  const result = deferred<string | null>();
  return {
    verify: () => {
      log.push(name);
      return result.promise;
    },
    resolve: result.resolve,
    reject: result.reject,
  };
}

function internals(limiter: LoginAttemptLimiter) {
  return limiter as unknown as {
    failures: Map<string, number[]>;
    inFlight: Map<string, { verifying: number; queue: unknown[] }>;
  };
}

function queueLength(limiter: LoginAttemptLimiter, email = EMAIL): number {
  return internals(limiter).inFlight.get(limiter.accountKey(email))?.queue.length ?? 0;
}

async function delayOfNextAttempt(
  limiter: LoginAttemptLimiter,
  sleeps: number[],
  email: string,
  verify: () => Promise<unknown> = fail,
): Promise<number> {
  const before = sleeps.length;
  await limiter.attempt(email, verify);
  return sleeps.length > before ? sleeps[sleeps.length - 1] : 0;
}

const BUSY: LoginAttemptOutcome<never> = { status: "busy" };
const FAILED: LoginAttemptOutcome<never> = { status: "failed" };

describe("loginDelayMs", () => {
  it("maps recent failure counts to the approved delay tiers", () => {
    const expected: Array<[failures: number, delayMs: number]> = [
      [0, 0], [1, 0], [4, 0],
      [5, 1000], [7, 1000],
      [8, 2000], [10, 2000],
      [11, 4000], [14, 4000],
      [15, 8000], [100, 8000],
    ];
    for (const [failures, delayMs] of expected) {
      assert.equal(loginDelayMs(failures), delayMs, `${failures} failures`);
    }
  });
});

describe("LoginAttemptLimiter", () => {
  it("delays each attempt by the tier of the failures before it, capped at 8 seconds", async () => {
    const { clock, sleeps } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const delays: number[] = [];
    for (let i = 0; i < 17; i++) delays.push(await delayOfNextAttempt(limiter, sleeps, EMAIL));

    assert.deepEqual(delays, [
      0, 0, 0, 0, 0,
      1000, 1000, 1000,
      2000, 2000, 2000,
      4000, 4000, 4000, 4000,
      8000, 8000,
    ]);
  });

  it("never locks the account: a correct password still succeeds at the highest tier", async () => {
    const { clock, sleeps } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    for (let i = 0; i < 30; i++) await limiter.attempt(EMAIL, fail);

    const outcome = await limiter.attempt(EMAIL, async () => "user");
    assert.deepEqual(outcome, { status: "succeeded", value: "user" });
    assert.equal(sleeps.at(-1), 8000);
  });

  it("resets the account history after a successful login", async () => {
    const { clock, sleeps } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    for (let i = 0; i < 6; i++) await limiter.attempt(EMAIL, fail);
    assert.equal(await delayOfNextAttempt(limiter, sleeps, EMAIL, async () => "user"), 1000);

    assert.equal(limiter.effectiveFailures(limiter.accountKey(EMAIL)), 0);
    assert.equal(await delayOfNextAttempt(limiter, sleeps, EMAIL), 0);
  });

  it("forgets failures 15 minutes after each one, as a sliding window", async () => {
    const { clock, sleeps, tick } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const key = limiter.accountKey(EMAIL);
    for (let i = 0; i < 3; i++) await limiter.attempt(EMAIL, fail);
    tick(5 * 60_000);
    for (let i = 0; i < 2; i++) await limiter.attempt(EMAIL, fail);
    assert.equal(limiter.effectiveFailures(key), 5);

    tick(LOGIN_FAILURE_WINDOW_MS - 5 * 60_000 - 1);
    assert.equal(limiter.effectiveFailures(key), 5);
    tick(1);
    assert.equal(limiter.effectiveFailures(key), 2);
    assert.equal(await delayOfNextAttempt(limiter, sleeps, EMAIL), 0);

    tick(LOGIN_FAILURE_WINDOW_MS);
    assert.equal(limiter.effectiveFailures(key), 0);
    assert.equal(internals(limiter).failures.size, 0);
  });

  it("keeps separate histories for different accounts", async () => {
    const { clock, sleeps } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    for (let i = 0; i < 15; i++) await limiter.attempt(EMAIL, fail);

    assert.equal(await delayOfNextAttempt(limiter, sleeps, "other@example.com"), 0);
    assert.equal(await delayOfNextAttempt(limiter, sleeps, EMAIL), 8000);
  });

  it("keys accounts by a domain-separated HMAC, never by the email itself", () => {
    const limiter = new LoginAttemptLimiter(SECRET);
    const key = limiter.accountKey(EMAIL);

    assert.match(key, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(!key.includes("victim"));
    assert.equal(key, limiter.accountKey(EMAIL));
    assert.notEqual(key, limiter.accountKey("other@example.com"));
    assert.notEqual(key, new LoginAttemptLimiter("another-secret-0123456789abcdef!").accountKey(EMAIL));

    const plain = createHmac("sha256", SECRET).update(EMAIL).digest("base64url");
    const csrfDomain = createHmac("sha256", SECRET).update(`csrf.v1.${EMAIL}`).digest("base64url");
    assert.notEqual(key, plain);
    assert.notEqual(key, csrfDomain);
  });

  it("stores only HMAC keys, so no raw email is held in memory", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    await limiter.attempt(EMAIL, fail);

    assert.deepEqual([...internals(limiter).failures.keys()], [limiter.accountKey(EMAIL)]);
  });

  it("does not count unexpected verification errors as failures and still cleans up", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    await assert.rejects(
      limiter.attempt(EMAIL, async () => {
        throw new Error("database down");
      }),
      /database down/,
    );

    assert.equal(limiter.effectiveFailures(limiter.accountKey(EMAIL)), 0);
    assert.equal(internals(limiter).inFlight.size, 0);
  });

  it("is fully reset by onApplicationShutdown()", async () => {
    const { clock, sleeps } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    for (let i = 0; i < 10; i++) await limiter.attempt(EMAIL, fail);

    limiter.onApplicationShutdown();
    assert.equal(await delayOfNextAttempt(limiter, sleeps, EMAIL), 0);
  });

  it("sweeps expired histories of idle accounts", async () => {
    const { clock, tick } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    for (let i = 0; i < 50; i++) await limiter.attempt(`user${i}@example.com`, fail);
    assert.equal(internals(limiter).failures.size, 50);

    tick(LOGIN_FAILURE_WINDOW_MS);
    await limiter.attempt(EMAIL, async () => "user");
    assert.equal(internals(limiter).failures.size, 0);
  });
});

describe("LoginAttemptLimiter failure history cap", () => {
  it("keeps only the latest 15 failures per account", async () => {
    const { clock, tick } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const failedAt: number[] = [];
    for (let i = 0; i < 20; i++) {
      failedAt.push(clock.now());
      await limiter.attempt(EMAIL, fail);
      tick(1000);
    }

    assert.equal(MAX_FAILURE_HISTORY, 15);
    assert.deepEqual(internals(limiter).failures.get(limiter.accountKey(EMAIL)), failedAt.slice(-15));
  });

  it("keeps the 15-minute window boundary when older failures were dropped", async () => {
    const { clock, sleeps, tick } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const key = limiter.accountKey(EMAIL);
    for (let i = 0; i < 10; i++) await limiter.attempt(EMAIL, fail);
    tick(10 * 60_000);
    for (let i = 0; i < 10; i++) await limiter.attempt(EMAIL, fail);

    assert.equal(internals(limiter).failures.get(key)?.length, 15);
    assert.equal(limiter.effectiveFailures(key), 15);

    tick(5 * 60_000 - 1);
    assert.equal(limiter.effectiveFailures(key), 15);
    tick(1);
    assert.equal(limiter.effectiveFailures(key), 10);
    assert.equal(await delayOfNextAttempt(limiter, sleeps, EMAIL), 2000);
  });

  it("makes the same delay decision as an uncapped history", async () => {
    const { clock, sleeps, tick } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const allFailures: number[] = [];
    let seed = 12345;
    const random = (bound: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % bound;
    };

    for (let step = 0; step < 400; step++) {
      tick(random(4) === 0 ? random(5 * 60_000) : random(10_000));
      const cutoff = clock.now() - LOGIN_FAILURE_WINDOW_MS;
      const expected = loginDelayMs(allFailures.filter((failedAt) => failedAt > cutoff).length);

      assert.equal(await delayOfNextAttempt(limiter, sleeps, EMAIL), expected, `step ${step}`);
      allFailures.push(clock.now());
    }
  });
});

describe("LoginAttemptLimiter verification queue", () => {
  it("uses the approved limits: 1 verifying, 2 queued, 1 second queue timeout", () => {
    assert.equal(MAX_CONCURRENT_VERIFICATIONS_PER_ACCOUNT, 1);
    assert.equal(MAX_QUEUED_VERIFICATIONS_PER_ACCOUNT, 2);
    assert.equal(VERIFICATION_QUEUE_TIMEOUT_MS, 1000);
  });

  it("verifies the first request at once, queues the next two in FIFO order, and rejects the fourth", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const log: string[] = [];
    const [a, b, c, d] = ["a", "b", "c", "d"].map((name) => controlled(log, name));

    const first = limiter.attempt(EMAIL, a.verify);
    const second = limiter.attempt(EMAIL, b.verify);
    const third = limiter.attempt(EMAIL, c.verify);
    assert.deepEqual(await limiter.attempt(EMAIL, d.verify), BUSY);

    await flush();
    assert.deepEqual(log, ["a"]);
    assert.equal(queueLength(limiter), 2);

    a.resolve(null);
    await flush();
    assert.deepEqual(log, ["a", "b"]);
    assert.equal(queueLength(limiter), 1);

    b.resolve(null);
    await flush();
    assert.deepEqual(log, ["a", "b", "c"]);

    c.resolve("user");
    assert.deepEqual(await Promise.all([first, second, third]), [
      FAILED,
      FAILED,
      { status: "succeeded", value: "user" },
    ]);
    assert.equal(internals(limiter).inFlight.size, 0);
  });

  it("hands the slot to the queue head before a new arrival can take it", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const log: string[] = [];
    const [a, b, c] = ["a", "b", "c"].map((name) => controlled(log, name));

    const first = limiter.attempt(EMAIL, a.verify);
    const second = limiter.attempt(EMAIL, b.verify);
    await flush();

    a.resolve(null);
    assert.deepEqual(await first, FAILED);
    const third = limiter.attempt(EMAIL, c.verify);
    await flush();
    assert.deepEqual(log, ["a", "b"]);
    assert.equal(queueLength(limiter), 1);

    b.resolve(null);
    await flush();
    c.resolve(null);
    await Promise.all([second, third]);
    assert.deepEqual(log, ["a", "b", "c"]);
  });

  it("keeps queues of different accounts independent", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const log: string[] = [];
    const [a, b, c] = ["a", "b", "c"].map((name) => controlled(log, name));
    const pending = [a, b, c].map((request) => limiter.attempt(EMAIL, request.verify));
    assert.deepEqual(await limiter.attempt(EMAIL, fail), BUSY);

    assert.deepEqual(await limiter.attempt("other@example.com", async () => "other"), {
      status: "succeeded",
      value: "other",
    });
    assert.equal(queueLength(limiter, "other@example.com"), 0);

    for (const request of [a, b, c]) {
      request.resolve(null);
      await flush();
    }
    await Promise.all(pending);
  });

  it("counts in-flight requests toward the delay so a burst cannot skip it", async () => {
    const { clock, sleeps } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    for (let i = 0; i < 4; i++) await limiter.attempt(EMAIL, fail);

    const log: string[] = [];
    const a = controlled(log, "a");
    const first = limiter.attempt(EMAIL, a.verify);
    await flush();
    assert.deepEqual(sleeps, []);

    const second = limiter.attempt(EMAIL, fail);
    await flush();
    assert.deepEqual(sleeps, [1000]);

    a.resolve(null);
    assert.deepEqual(await Promise.all([first, second]), [FAILED, FAILED]);
  });

  it("verifies a simultaneous burst one at a time: one running, two queued, the rest busy", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const { stats, verify } = trackedVerify();

    const outcomes = await Promise.all(Array.from({ length: 40 }, () => limiter.attempt(EMAIL, verify)));

    assert.deepEqual(countOutcomes(outcomes), { failed: 3, busy: 37 });
    assert.equal(stats.verifications, 3);
    assert.equal(stats.maxActive, 1);
    assert.equal(limiter.effectiveFailures(limiter.accountKey(EMAIL)), 3);
    assert.equal(internals(limiter).inFlight.size, 0);
  });

  it("records every failed verification of overlapping delayed requests, one at a time", async () => {
    // Each second of delay takes one event-loop turn, so requests wake in delay order.
    const clock: LoginAttemptClock = {
      now: () => 1_000_000,
      sleep: async (ms) => {
        for (let i = 0; i < ms / 1000; i++) await flush();
      },
      setTimer: () => () => {},
    };
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    for (let i = 0; i < 4; i++) await limiter.attempt(EMAIL, fail);
    const { stats, verify } = trackedVerify();

    const outcomes = await Promise.all(Array.from({ length: 20 }, () => limiter.attempt(EMAIL, verify)));
    const { failed, busy } = countOutcomes(outcomes);

    assert.equal(stats.maxActive, 1);
    assert.ok(stats.verifications >= 3);
    assert.equal(failed, stats.verifications);
    assert.equal(failed + busy, 20);
    assert.equal(limiter.effectiveFailures(limiter.accountKey(EMAIL)), 4 + failed);
    assert.equal(internals(limiter).inFlight.size, 0);
  });

  it("does not let the failure delay use up the queue timeout", async () => {
    const { clock, sleeps, timers, tick } = fakeClock({ sleepAdvancesTime: true });
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    for (let i = 0; i < 5; i++) await limiter.attempt(EMAIL, fail);

    const log: string[] = [];
    const a = controlled(log, "a");
    const first = limiter.attempt(EMAIL, a.verify);
    const second = limiter.attempt(EMAIL, fail);
    await flush();

    assert.deepEqual(sleeps, [1000, 1000]);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, VERIFICATION_QUEUE_TIMEOUT_MS);
    assert.equal(timers[0].due, clock.now() + VERIFICATION_QUEUE_TIMEOUT_MS);

    tick(999);
    assert.equal(queueLength(limiter), 1);
    a.resolve(null);
    assert.deepEqual(await Promise.all([first, second]), [FAILED, FAILED]);
  });
});

describe("LoginAttemptLimiter queue timeout and cleanup", () => {
  it("rejects a request still queued after one second as busy, without counting a failure", async () => {
    const { clock, tick, activeTimers } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const log: string[] = [];
    const [a, b] = ["a", "b"].map((name) => controlled(log, name));
    const first = limiter.attempt(EMAIL, a.verify);
    const second = limiter.attempt(EMAIL, b.verify);
    await flush();

    tick(VERIFICATION_QUEUE_TIMEOUT_MS - 1);
    assert.equal(queueLength(limiter), 1);
    tick(1);
    assert.deepEqual(await second, BUSY);
    assert.equal(queueLength(limiter), 0);
    assert.equal(activeTimers(), 0);

    a.resolve(null);
    assert.deepEqual(await first, FAILED);
    assert.deepEqual(log, ["a"]);
    assert.equal(limiter.effectiveFailures(limiter.accountKey(EMAIL)), 1);
    assert.equal(internals(limiter).inFlight.size, 0);
  });

  it("never grants the slot to a timed-out request and frees its queue position", async () => {
    const { clock, tick } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const log: string[] = [];
    const [a, b, c, d] = ["a", "b", "c", "d"].map((name) => controlled(log, name));
    const first = limiter.attempt(EMAIL, a.verify);
    const second = limiter.attempt(EMAIL, b.verify);
    tick(500);
    const third = limiter.attempt(EMAIL, c.verify);
    tick(500);
    assert.deepEqual(await second, BUSY);

    const fourth = limiter.attempt(EMAIL, d.verify);
    assert.equal(queueLength(limiter), 2);
    assert.deepEqual(await limiter.attempt(EMAIL, fail), BUSY);

    a.resolve(null);
    await flush();
    c.resolve(null);
    await flush();
    d.resolve(null);
    await Promise.all([first, third, fourth]);

    assert.deepEqual(log, ["a", "c", "d"]);
    assert.equal(internals(limiter).inFlight.size, 0);
  });

  const endings: Array<[label: string, settle: (request: ReturnType<typeof controlled>) => void]> = [
    ["success", (request) => request.resolve("user")],
    ["invalid credentials", (request) => request.resolve(null)],
    ["a database error", (request) => request.reject(new Error("database down"))],
    ["a scrypt error", (request) => request.reject(new Error("scrypt failed"))],
  ];
  for (const [label, settle] of endings) {
    it(`releases the slot to the queue and cleans up after ${label}`, async () => {
      const { clock, activeTimers } = fakeClock();
      const limiter = new LoginAttemptLimiter(SECRET, clock);
      const log: string[] = [];
      const [head, next] = ["head", "next"].map((name) => controlled(log, name));
      const first = limiter.attempt(EMAIL, head.verify).catch((error: Error) => error.message);
      const second = limiter.attempt(EMAIL, next.verify);
      await flush();

      settle(head);
      await first;
      await flush();
      assert.deepEqual(log, ["head", "next"]);
      next.resolve(null);
      assert.deepEqual(await second, FAILED);

      const headFailed = label === "invalid credentials" ? 1 : 0;
      assert.equal(limiter.effectiveFailures(limiter.accountKey(EMAIL)), headFailed + 1);
      assert.equal(internals(limiter).inFlight.size, 0);
      assert.equal(activeTimers(), 0);
      assert.deepEqual(await limiter.attempt(EMAIL, async () => "user"), { status: "succeeded", value: "user" });
    });
  }

  it("rejects queued requests as busy and cancels their timers on shutdown", async () => {
    const { clock, activeTimers } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const log: string[] = [];
    const [a, b, c] = ["a", "b", "c"].map((name) => controlled(log, name));
    const first = limiter.attempt(EMAIL, a.verify);
    const queued = [b, c].map((request) => limiter.attempt(EMAIL, request.verify));
    await flush();

    limiter.onApplicationShutdown();
    assert.deepEqual(await Promise.all(queued), [BUSY, BUSY]);
    assert.equal(activeTimers(), 0);

    a.resolve("user");
    assert.deepEqual(await first, { status: "succeeded", value: "user" });
    assert.deepEqual(log, ["a"]);
    assert.equal(internals(limiter).inFlight.size, 0);
    assert.deepEqual(await limiter.attempt(EMAIL, async () => "user"), { status: "succeeded", value: "user" });
  });

  it("removes per-account in-flight state once requests settle", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const log: string[] = [];
    const a = controlled(log, "a");
    const first = limiter.attempt(EMAIL, a.verify);
    await flush();
    assert.equal(internals(limiter).inFlight.size, 1);
    assert.equal(limiter.effectiveFailures(limiter.accountKey(EMAIL)), 1);

    a.resolve(null);
    await first;
    assert.equal(internals(limiter).inFlight.size, 0);
  });
});

function trackedVerify() {
  const stats = { active: 0, maxActive: 0, verifications: 0 };
  const verify = async () => {
    stats.verifications += 1;
    stats.active += 1;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    await flush();
    stats.active -= 1;
    return null;
  };
  return { stats, verify };
}

function countOutcomes(outcomes: Array<{ status: string }>) {
  return {
    failed: outcomes.filter((outcome) => outcome.status === "failed").length,
    busy: outcomes.filter((outcome) => outcome.status === "busy").length,
  };
}
