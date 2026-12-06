import { ForbiddenException, UnauthorizedException } from "@nestjs/common";

const MESSAGES = {
  CSRF_TOKEN_MISSING: "CSRF token is missing",
  CSRF_TOKEN_INVALID: "CSRF token is invalid",
  CSRF_TOKEN_EXPIRED: "CSRF token has expired",
  CSRF_BINDING_MISSING: "CSRF binding cookie is missing",
  CSRF_BINDING_INVALID: "CSRF binding cookie is invalid",
  ORIGIN_NOT_ALLOWED: "Request origin is not allowed",
  ORIGIN_MISSING: "Request origin is missing",
} as const;

export type SecurityErrorCode = keyof typeof MESSAGES;

// The body carries only the code and a fixed message, never request values.
export function securityForbidden(code: SecurityErrorCode): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    error: "Forbidden",
    code,
    message: MESSAGES[code],
  });
}

// Missing, expired, forged, and orphaned sessions share one 401 so callers cannot tell them apart.
export function authenticationRequired(): UnauthorizedException {
  return new UnauthorizedException("Authentication required");
}
