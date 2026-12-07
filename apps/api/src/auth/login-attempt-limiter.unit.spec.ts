/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: `LoginAttemptLimiter`, `loginDelayMs`
 * 보호 계약: 계약, 상태 전이
 * 검증 범위: 계정별 실패 횟수에 따라 승인된 지연 단계를 적용하고, 성공하면 실패 이력을 지우며, 각 실패는 15분 뒤 잊는다.
 *   검증 오류는 실패로 세지 않고 그대로 전파한다. 계정당 검증 1개와 대기 2개만 허용하고, 그 이상이나 1초 넘게 대기한 요청은 busy다.
 * 검증 제외: 실제 시간 경과와 sleep (주입한 fake clock으로 대체)
 */
import assert from "node:assert/strict";
import { setImmediate as flushIo } from "node:timers/promises";
import { describe, test } from "node:test";
import {
  LoginAttemptLimiter,
  loginDelayMs,
  type LoginAttemptClock,
} from "./login-attempt-limiter.js";

const SECRET = "csrf-secret-for-tests-0123456789abcdef";
const EMAIL = "user@example.com";
const FIFTEEN_MINUTES_MS = 15 * 60_000;

function fakeClock() {
  let current = 1_800_000_000_000;
  const sleeps: number[] = [];
  const timers: Array<{ due: number; callback: () => void; active: boolean }> = [];
  const clock: LoginAttemptClock = {
    now: () => current,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    setTimer: (ms, callback) => {
      const timer = { due: current + ms, callback, active: true };
      timers.push(timer);
      return () => {
        timer.active = false;
      };
    },
  };
  const tick = (ms: number) => {
    current += ms;
    for (const timer of timers) {
      if (timer.active && timer.due <= current) {
        timer.active = false;
        timer.callback();
      }
    }
  };
  return { clock, sleeps, tick };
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

const fail = async (): Promise<string | null> => null;
const succeed = async (): Promise<string | null> => "user";

async function failTimes(limiter: LoginAttemptLimiter, count: number, email = EMAIL) {
  for (let i = 0; i < count; i += 1) {
    assert.deepEqual(await limiter.attempt(email, fail), { status: "failed" });
  }
}

describe("loginDelayMs", () => {
  test("maps recent failure counts to the approved delay tiers", () => {
    const expected: Array<[failures: number, delayMs: number]> = [
      [0, 0],
      [4, 0],
      [5, 1000],
      [7, 1000],
      [8, 2000],
      [10, 2000],
      [11, 4000],
      [14, 4000],
      [15, 8000],
      [100, 8000],
    ];
    for (const [failures, delayMs] of expected) {
      assert.equal(loginDelayMs(failures), delayMs, `${failures} failures`);
    }
  });
});

describe("LoginAttemptLimiter failure history", () => {
  test("records invalid credentials per account", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);

    await failTimes(limiter, 3);

    assert.equal(limiter.effectiveFailures(limiter.accountKey(EMAIL)), 3);
    assert.equal(limiter.effectiveFailures(limiter.accountKey("other@example.com")), 0);
  });

  test("delays the next attempt by the tier of the recorded failures", async () => {
    const { clock, sleeps } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);

    await failTimes(limiter, 5);
    assert.deepEqual(sleeps, [], "no delay below 5 failures");

    await limiter.attempt(EMAIL, fail);
    assert.deepEqual(sleeps, [1000]);
  });

  test("clears the failure history after a successful attempt", async () => {
    const { clock, sleeps } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    await failTimes(limiter, 6);
    sleeps.length = 0;

    assert.deepEqual(await limiter.attempt(EMAIL, succeed), { status: "succeeded", value: "user" });
    assert.equal(limiter.effectiveFailures(limiter.accountKey(EMAIL)), 0);

    await limiter.attempt(EMAIL, succeed);
    assert.deepEqual(sleeps, [1000], "only the successful attempt itself was delayed");
  });

  test("forgets each failure 15 minutes after it happened", async () => {
    const { clock, tick } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const key = limiter.accountKey(EMAIL);
    await failTimes(limiter, 5);

    tick(FIFTEEN_MINUTES_MS - 1);
    assert.equal(limiter.effectiveFailures(key), 5);

    tick(1);
    assert.equal(limiter.effectiveFailures(key), 0);
  });

  test("propagates errors thrown by verification without recording a failure", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const error = new Error("database unavailable");

    await assert.rejects(
      limiter.attempt(EMAIL, async () => {
        throw error;
      }),
      (thrown) => thrown === error,
    );
    assert.equal(limiter.effectiveFailures(limiter.accountKey(EMAIL)), 0);
    assert.deepEqual(await limiter.attempt(EMAIL, succeed), { status: "succeeded", value: "user" });
  });
});

describe("LoginAttemptLimiter verification concurrency", () => {
  function startAttempts(limiter: LoginAttemptLimiter, labels: string[]) {
    const started: string[] = [];
    const gates = new Map(labels.map((label) => [label, deferred<string | null>()]));
    const outcomes = labels.map((label) =>
      limiter.attempt(EMAIL, () => {
        started.push(label);
        return gates.get(label)!.promise;
      }),
    );
    return { started, gates, outcomes };
  }

  test("runs one verification per account, queues two, and rejects a fourth as busy", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const { started, gates, outcomes } = startAttempts(limiter, ["a", "b", "c", "d"]);
    await flushIo();

    assert.deepEqual(started, ["a"]);
    assert.deepEqual(await outcomes[3], { status: "busy" });

    for (const label of ["a", "b", "c"]) gates.get(label)!.resolve(label);
    assert.deepEqual(await Promise.all(outcomes.slice(0, 3)), [
      { status: "succeeded", value: "a" },
      { status: "succeeded", value: "b" },
      { status: "succeeded", value: "c" },
    ]);
  });

  test("hands the verification slot to queued requests in arrival order", async () => {
    const { clock } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const { started, gates, outcomes } = startAttempts(limiter, ["a", "b", "c"]);
    await flushIo();
    assert.deepEqual(started, ["a"]);

    gates.get("a")!.resolve("a");
    await outcomes[0];
    await flushIo();
    assert.deepEqual(started, ["a", "b"]);

    gates.get("b")!.resolve("b");
    await outcomes[1];
    await flushIo();
    assert.deepEqual(started, ["a", "b", "c"]);

    gates.get("c")!.resolve("c");
    await outcomes[2];
  });

  test("rejects a request still queued after one second as busy without verifying it", async () => {
    const { clock, tick } = fakeClock();
    const limiter = new LoginAttemptLimiter(SECRET, clock);
    const { started, gates, outcomes } = startAttempts(limiter, ["a", "b"]);
    await flushIo();

    let queuedSettled = false;
    void outcomes[1].then(() => {
      queuedSettled = true;
    });
    tick(999);
    await flushIo();
    assert.equal(queuedSettled, false, "still queued just before one second");

    tick(1);
    assert.deepEqual(await outcomes[1], { status: "busy" });

    gates.get("a")!.resolve("a");
    assert.deepEqual(await outcomes[0], { status: "succeeded", value: "a" });
    assert.deepEqual(started, ["a"]);
  });
});
