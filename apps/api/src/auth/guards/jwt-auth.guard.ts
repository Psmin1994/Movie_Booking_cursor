import { CanActivate, ExecutionContext, Inject, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { AUTH_CONFIG, type AuthConfig } from "../auth.config.js";
import { AuthService } from "../auth.service.js";
import { accessTokenCookie } from "../cookie.js";
import { authenticationRequired } from "../security-error.js";

/** Opt-in guard: requires a valid access token cookie and sets `request.user`. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    private readonly authService: AuthService,
  ) {}

  // verifyAccessToken returns null only for token errors; unexpected errors propagate.
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const token: unknown = request.cookies?.[accessTokenCookie(this.config).name];
    if (typeof token !== "string" || token === "") {
      throw authenticationRequired();
    }

    const subject = await this.authService.verifyAccessToken(token);
    if (subject === null) {
      throw authenticationRequired();
    }
    request.user = subject;
    return true;
  }
}
