import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import type { AccessTokenSubject } from "./jwt.js";

export type AuthenticatedUser = AccessTokenSubject;

declare global {
  namespace Express {
    interface Request {
      /** Set by JwtAuthGuard. */
      user?: AuthenticatedUser;
    }
  }
}

export function requireAuthenticatedUser(request: Request): AuthenticatedUser {
  if (request.user === undefined) {
    throw new Error("JwtAuthGuard must run before reading the authenticated user");
  }
  return request.user;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser =>
    requireAuthenticatedUser(context.switchToHttp().getRequest<Request>()),
);
