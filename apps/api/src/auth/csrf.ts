import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type CsrfKind = "anon" | "auth";

export const CSRF_TOKEN_VERSION = "v1";
export const CSRF_ANON_TTL_SECONDS = 24 * 60 * 60;
export const CSRF_AUTH_TTL_SECONDS = 60 * 60;

const CSRF_TTL_SECONDS: Record<CsrfKind, number> = {
  anon: CSRF_ANON_TTL_SECONDS,
  auth: CSRF_AUTH_TTL_SECONDS,
};

const BINDING_BYTES = 32;
const NONCE_BYTES = 16;
const MAC_BYTES = 32;

const BINDING_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const AUTH_BINDING_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

// Every field uses a charset without ".", so the dot-separated form is unambiguous.
const TOKEN_PATTERN =
  /^v1\.(anon|auth)\.(0|[1-9]\d{0,11})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

export type CsrfVerificationResult =
  | { readonly valid: true }
  | { readonly valid: false; readonly reason: "invalid" | "expired" };

export function createCsrfBinding(): string {
  return randomBytes(BINDING_BYTES).toString("base64url");
}

export function isValidCsrfBinding(value: unknown): value is string {
  return (
    typeof value === "string" &&
    BINDING_PATTERN.test(value) &&
    Buffer.from(value, "base64url").toString("base64url") === value
  );
}

export function createCsrfToken(
  secret: string,
  kind: CsrfKind,
  binding: string,
  nowSeconds: number = currentSeconds(),
): string {
  assertBinding(kind, binding);
  const iat = Math.floor(nowSeconds);
  const nonce = randomBytes(NONCE_BYTES).toString("base64url");
  const mac = computeMac(secret, kind, binding, iat, nonce).toString("base64url");
  return `${CSRF_TOKEN_VERSION}.${kind}.${iat}.${nonce}.${mac}`;
}

// The MAC is checked before expiry so unauthenticated input never reaches time checks.
export function verifyCsrfToken(
  secret: string,
  token: unknown,
  expectedKind: CsrfKind,
  binding: string,
  nowSeconds: number = currentSeconds(),
): CsrfVerificationResult {
  if (typeof token !== "string" || !isBindingFor(expectedKind, binding)) {
    return { valid: false, reason: "invalid" };
  }
  const match = TOKEN_PATTERN.exec(token);
  if (match === null) {
    return { valid: false, reason: "invalid" };
  }
  const [, kind, iatText, nonce, macText] = match;
  if (kind !== expectedKind) {
    return { valid: false, reason: "invalid" };
  }

  const iat = Number(iatText);
  const providedMac = Buffer.from(macText, "base64url");
  if (providedMac.length !== MAC_BYTES || providedMac.toString("base64url") !== macText) {
    return { valid: false, reason: "invalid" };
  }
  const expectedMac = computeMac(secret, expectedKind, binding, iat, nonce);
  if (expectedMac.length !== providedMac.length || !timingSafeEqual(expectedMac, providedMac)) {
    return { valid: false, reason: "invalid" };
  }

  const now = Math.floor(nowSeconds);
  if (iat > now) {
    return { valid: false, reason: "invalid" };
  }
  if (now >= iat + CSRF_TTL_SECONDS[expectedKind]) {
    return { valid: false, reason: "expired" };
  }
  return { valid: true };
}

function computeMac(
  secret: string,
  kind: CsrfKind,
  binding: string,
  iat: number,
  nonce: string,
): Buffer {
  return createHmac("sha256", secret)
    .update(`csrf.${CSRF_TOKEN_VERSION}.${kind}.${binding}.${iat}.${nonce}`)
    .digest();
}

function isBindingFor(kind: CsrfKind, binding: string): boolean {
  return kind === "anon" ? isValidCsrfBinding(binding) : AUTH_BINDING_PATTERN.test(binding);
}

function assertBinding(kind: CsrfKind, binding: string): void {
  if (!isBindingFor(kind, binding)) {
    throw new Error(`Invalid CSRF binding for kind "${kind}"`);
  }
}

function currentSeconds(): number {
  return Math.floor(Date.now() / 1000);
}
