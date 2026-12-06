import { ForbiddenException, HttpException, HttpStatus, UnauthorizedException } from "@nestjs/common";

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

export const RATE_LIMITED_BODY = {
  statusCode: HttpStatus.TOO_MANY_REQUESTS,
  error: "Too Many Requests",
  code: "RATE_LIMITED",
  message: "Too many requests. Please try again later.",
} as const;

export function rateLimited(): HttpException {
  return new HttpException({ ...RATE_LIMITED_BODY }, HttpStatus.TOO_MANY_REQUESTS);
}

// Missing, expired, forged, and orphaned sessions share one 401 so callers cannot tell them apart.
export function authenticationRequired(): UnauthorizedException {
  return new UnauthorizedException("Authentication required");
}
