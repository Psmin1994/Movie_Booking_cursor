import { CanActivate, ExecutionContext, Inject, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { AUTH_CONFIG, type AuthConfig } from "../auth.config.js";
import { checkRequestOrigin, isSafeMethod } from "../origin.js";
import { securityForbidden } from "../security-error.js";

@Injectable()
export class OriginGuard implements CanActivate {
  constructor(@Inject(AUTH_CONFIG) private readonly config: AuthConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (isSafeMethod(request.method)) {
      return true;
    }

    const result = checkRequestOrigin(request.headers, this.config.webOrigins);
    if (!result.allowed) {
      throw securityForbidden(result.code);
    }
    return true;
  }
}
