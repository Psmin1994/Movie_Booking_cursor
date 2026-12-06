import type { CorsOptions } from "@nestjs/common";
import type { SecurityErrorCode } from "./security-error.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export type OriginCheckResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly code: SecurityErrorCode };

export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase());
}

export function checkRequestOrigin(
  headers: { origin?: string | string[]; referer?: string | string[] },
  allowedOrigins: readonly string[],
): OriginCheckResult {
  let candidate: string | null;
  if (headers.origin !== undefined) {
    const origin = typeof headers.origin === "string" ? parseOrigin(headers.origin) : null;
    candidate = origin === headers.origin ? origin : null;
  } else if (headers.referer !== undefined) {
    candidate = typeof headers.referer === "string" ? parseOrigin(headers.referer) : null;
  } else {
    return { allowed: false, code: "ORIGIN_MISSING" };
  }

  if (candidate === null || !allowedOrigins.includes(candidate)) {
    return { allowed: false, code: "ORIGIN_NOT_ALLOWED" };
  }
  return { allowed: true };
}

// Opaque origins serialize to "null" and are rejected like the literal "null" header.
// The Origin header must already be a serialized origin; only Referer may carry a path.
function parseOrigin(value: string): string | null {
  if (value === "" || value === "null") {
    return null;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function createCorsOptions(allowedOrigins: readonly string[]): CorsOptions {
  return {
    origin: [...allowedOrigins],
    credentials: true,
    methods: ["GET", "HEAD", "POST"],
    allowedHeaders: ["Content-Type", "X-CSRF-Token"],
    exposedHeaders: ["Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"],
  };
}
