import { CanActivate, ExecutionContext, Inject, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { AUTH_CONFIG, type AuthConfig } from "../auth.config.js";
import { csrfBindingCookie } from "../cookie.js";
import { isValidCsrfBinding, verifyCsrfToken } from "../csrf.js";
import { isSafeMethod } from "../origin.js";
import { securityForbidden } from "../security-error.js";

export const CSRF_TOKEN_HEADER = "x-csrf-token";

/** Verifies an anonymous CSRF token bound to the browser's csrf_binding cookie. */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(@Inject(AUTH_CONFIG) private readonly config: AuthConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (isSafeMethod(request.method)) {
      return true;
    }

    const binding: unknown = request.cookies?.[csrfBindingCookie(this.config).name];
    if (binding === undefined || binding === "") {
      throw securityForbidden("CSRF_BINDING_MISSING");
    }
    if (!isValidCsrfBinding(binding)) {
      throw securityForbidden("CSRF_BINDING_INVALID");
    }

    const token = request.headers[CSRF_TOKEN_HEADER];
    if (token === undefined || token === "") {
      throw securityForbidden("CSRF_TOKEN_MISSING");
    }

    const result = verifyCsrfToken(this.config.csrfSecret, token, "anon", binding);
    if (!result.valid) {
      throw securityForbidden(result.reason === "expired" ? "CSRF_TOKEN_EXPIRED" : "CSRF_TOKEN_INVALID");
    }
    return true;
  }
}
