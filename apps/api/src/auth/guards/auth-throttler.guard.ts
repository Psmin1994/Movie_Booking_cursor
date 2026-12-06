import { Injectable } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";
import { rateLimited } from "../security-error.js";

export const IP_RATE_LIMIT_TTL_MS = 60_000;
export const LOGIN_IP_LIMIT = 30;
export const SIGNUP_IP_LIMIT = 10;

/**
 * Per-route IP rate limit for unauthenticated auth endpoints.
 * Retry-After is set by ThrottlerGuard before this exception is thrown.
 */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  protected override async throwThrottlingException(): Promise<void> {
    throw rateLimited();
  }
}
