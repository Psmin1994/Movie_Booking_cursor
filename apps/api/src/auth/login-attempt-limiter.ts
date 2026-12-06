import { createHmac } from "node:crypto";
import type { OnApplicationShutdown } from "@nestjs/common";

export const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;
export const MAX_CONCURRENT_VERIFICATIONS_PER_ACCOUNT = 1;
export const MAX_QUEUED_VERIFICATIONS_PER_ACCOUNT = 2;
export const VERIFICATION_QUEUE_TIMEOUT_MS = 1000;
// The highest delay tier starts at 15 failures, so older entries never change the delay.
export const MAX_FAILURE_HISTORY = 15;
const SWEEP_INTERVAL_MS = 60_000;

// Domain-separates this HMAC from the CSRF MACs ("csrf.v1...") that share the secret.
const ACCOUNT_KEY_PREFIX = "login-attempt.v1.";

export interface LoginAttemptClock {
  now(): number;
  /** Failure-based delay before a request may queue for verification. */
  sleep(ms: number): Promise<void>;
  /** Schedules the queue timeout; returns a function that cancels it. */
  setTimer(ms: number, callback: () => void): () => void;
}

export type LoginAttemptOutcome<T> =
  | { readonly status: "succeeded"; readonly value: T }
  | { readonly status: "failed" }
  | { readonly status: "busy" };

interface Waiter {
  grant(acquired: boolean): void;
  cancelTimer(): void;
}

interface InFlight {
  /** Requests between entering and leaving, including delayed, queued, and verifying ones. */
  pending: number;
  verifying: number;
  readonly queue: Waiter[];
}

export function loginDelayMs(recentFailures: number): number {
  if (recentFailures >= 15) return 8000;
  if (recentFailures >= 11) return 4000;
  if (recentFailures >= 8) return 2000;
  if (recentFailures >= 5) return 1000;
  return 0;
}

/**
 * Account-based login protection, keyed by an HMAC of the normalized email so the
 * same policy applies whether or not the account exists. No lockout: the delay is
 * capped and failures expire individually after 15 minutes.
 *
 * Verification runs one at a time per account. Up to two more requests wait in FIFO
 * order for at most one second; beyond that, requests are rejected as busy.
 */
export class LoginAttemptLimiter implements OnApplicationShutdown {
  private readonly failures = new Map<string, number[]>();
  private readonly inFlight = new Map<string, InFlight>();
  private lastSweepAt: number;

  constructor(
    private readonly secret: string,
    private readonly clock: LoginAttemptClock = {
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      setTimer: (ms, callback) => {
        const timer = setTimeout(callback, ms);
        return () => clearTimeout(timer);
      },
    },
  ) {
    this.lastSweepAt = clock.now();
  }

  accountKey(normalizedEmail: string): string {
    return createHmac("sha256", this.secret)
      .update(`${ACCOUNT_KEY_PREFIX}${normalizedEmail}`)
      .digest("base64url");
  }

  /** Recent failures plus requests still in progress, which may yet fail. */
  effectiveFailures(key: string): number {
    return this.recentFailures(key) + (this.inFlight.get(key)?.pending ?? 0);
  }

  /**
   * Runs `verify` under the account policy. `verify` resolves to the authenticated
   * value, or null for invalid credentials; thrown errors propagate uncounted.
   */
  async attempt<T>(
    normalizedEmail: string,
    verify: () => Promise<T | null>,
  ): Promise<LoginAttemptOutcome<T>> {
    const key = this.accountKey(normalizedEmail);
    this.sweep();

    // Counting other in-flight requests stops concurrent requests from all starting at
    // the same failure count and skipping the delay.
    const delayMs = loginDelayMs(this.effectiveFailures(key));
    const state = this.enter(key);
    try {
      // The delay holds no verification slot or queue position.
      if (delayMs > 0) await this.clock.sleep(delayMs);

      if (!(await this.acquire(state))) {
        return { status: "busy" };
      }
      let value: T | null;
      try {
        value = await verify();
      } finally {
        this.release(state);
      }

      if (value === null) {
        this.recordFailure(key);
        return { status: "failed" };
      }
      this.failures.delete(key);
      return { status: "succeeded", value };
    } finally {
      this.leave(key, state);
    }
  }

  onApplicationShutdown(): void {
    for (const state of this.inFlight.values()) {
      for (const waiter of state.queue.splice(0)) {
        waiter.cancelTimer();
        waiter.grant(false);
      }
    }
    this.failures.clear();
    this.inFlight.clear();
  }

  /** Resolves true once this request holds the verification slot, false if busy. */
  private acquire(state: InFlight): Promise<boolean> | boolean {
    if (state.verifying < MAX_CONCURRENT_VERIFICATIONS_PER_ACCOUNT && state.queue.length === 0) {
      state.verifying += 1;
      return true;
    }
    if (state.queue.length >= MAX_QUEUED_VERIFICATIONS_PER_ACCOUNT) {
      return false;
    }
    return new Promise<boolean>((resolve) => {
      const waiter: Waiter = {
        grant: resolve,
        cancelTimer: this.clock.setTimer(VERIFICATION_QUEUE_TIMEOUT_MS, () => {
          const index = state.queue.indexOf(waiter);
          if (index === -1) return;
          state.queue.splice(index, 1);
          resolve(false);
        }),
      };
      state.queue.push(waiter);
    });
  }

  // Hands the slot straight to the next waiter so a new arrival cannot take it first.
  private release(state: InFlight): void {
    const next = state.queue.shift();
    if (next === undefined) {
      state.verifying -= 1;
      return;
    }
    next.cancelTimer();
    next.grant(true);
  }

  private recentFailures(key: string): number {
    const history = this.failures.get(key);
    if (history === undefined) return 0;
    const cutoff = this.clock.now() - LOGIN_FAILURE_WINDOW_MS;
    const live = history.filter((failedAt) => failedAt > cutoff);
    if (live.length === 0) this.failures.delete(key);
    else if (live.length !== history.length) this.failures.set(key, live);
    return live.length;
  }

  private recordFailure(key: string): void {
    this.recentFailures(key);
    const history = this.failures.get(key);
    if (history === undefined) {
      this.failures.set(key, [this.clock.now()]);
      return;
    }
    history.push(this.clock.now());
    if (history.length > MAX_FAILURE_HISTORY) history.shift();
  }

  private enter(key: string): InFlight {
    let state = this.inFlight.get(key);
    if (state === undefined) {
      state = { pending: 0, verifying: 0, queue: [] };
      this.inFlight.set(key, state);
    }
    state.pending += 1;
    return state;
  }

  private leave(key: string, state: InFlight): void {
    state.pending -= 1;
    if (state.pending === 0 && this.inFlight.get(key) === state) {
      this.inFlight.delete(key);
    }
  }

  private sweep(): void {
    const now = this.clock.now();
    if (now - this.lastSweepAt < SWEEP_INTERVAL_MS) return;
    this.lastSweepAt = now;
    for (const key of [...this.failures.keys()]) {
      this.recentFailures(key);
    }
  }
}
