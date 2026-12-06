import { CanActivate, ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { AUTH_CONFIG, type AuthConfig } from "../auth.config.js";
import { AuthService } from "../auth.service.js";
import { requireAuthenticatedUser } from "../authenticated-user.js";
import { accessTokenCookie, csrfBindingCookie } from "../cookie.js";
import { isValidCsrfBinding, verifyCsrfToken, type CsrfKind } from "../csrf.js";
import { isSafeMethod } from "../origin.js";
import { securityForbidden } from "../security-error.js";

export const CSRF_TOKEN_HEADER = "x-csrf-token";

/**
 * - `anonymous` (default): anonymous token bound to the csrf_binding cookie.
 * - `authenticated`: token bound to `request.user.jti`; JwtAuthGuard must run first.
 * - `auto`: authenticated token when the access cookie holds a valid JWT,
 *   otherwise anonymous token. Lets logout recover from an expired session.
 */
export type CsrfModeValue = "anonymous" | "authenticated" | "auto";

export const CsrfMode = Reflector.createDecorator<CsrfModeValue>();

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    private readonly reflector: Reflector,
    private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (isSafeMethod(request.method)) {
      return true;
    }

    const mode =
      this.reflector.getAllAndOverride(CsrfMode, [context.getHandler(), context.getClass()]) ??
      "anonymous";

    switch (mode) {
      case "anonymous":
        this.verifyAnonymous(request);
        return true;
      case "authenticated":
        this.verifyToken(request, "auth", requireAuthenticatedUser(request).jti);
        return true;
      case "auto": {
        const subject = await this.readAccessSubject(request);
        if (subject === null) this.verifyAnonymous(request);
        else this.verifyToken(request, "auth", subject.jti);
        return true;
      }
    }
  }

  private verifyAnonymous(request: Request): void {
    const binding: unknown = request.cookies?.[csrfBindingCookie(this.config).name];
    if (binding === undefined || binding === "") {
      throw securityForbidden("CSRF_BINDING_MISSING");
    }
    if (!isValidCsrfBinding(binding)) {
      throw securityForbidden("CSRF_BINDING_INVALID");
    }
    this.verifyToken(request, "anon", binding);
  }

  private verifyToken(request: Request, kind: CsrfKind, binding: string): void {
    const token = request.headers[CSRF_TOKEN_HEADER];
    if (token === undefined || token === "") {
      throw securityForbidden("CSRF_TOKEN_MISSING");
    }
    const result = verifyCsrfToken(this.config.csrfSecret, token, kind, binding);
    if (!result.valid) {
      throw securityForbidden(result.reason === "expired" ? "CSRF_TOKEN_EXPIRED" : "CSRF_TOKEN_INVALID");
    }
  }

  private async readAccessSubject(request: Request) {
    const token: unknown = request.cookies?.[accessTokenCookie(this.config).name];
    if (typeof token !== "string" || token === "") {
      return null;
    }
    return this.authService.verifyAccessToken(token);
  }
}
