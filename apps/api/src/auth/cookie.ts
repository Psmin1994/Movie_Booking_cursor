import type { CookieOptions } from "express";
import { ACCESS_TOKEN_TTL_SECONDS, type AuthConfig } from "./auth.config.js";

const CSRF_BINDING_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface AuthCookieOptions extends CookieOptions {
  readonly httpOnly: true;
  readonly secure: boolean;
  readonly sameSite: "lax";
  readonly path: "/";
  /** Milliseconds, as expected by Express `res.cookie`. */
  readonly maxAge: number;
}

export interface AuthCookie {
  readonly name: string;
  readonly options: AuthCookieOptions;
}

export function accessTokenCookie(config: Pick<AuthConfig, "isProduction">): AuthCookie {
  return authCookie("access_token", config.isProduction, ACCESS_TOKEN_TTL_SECONDS);
}

export function csrfBindingCookie(config: Pick<AuthConfig, "isProduction">): AuthCookie {
  return authCookie("csrf_binding", config.isProduction, CSRF_BINDING_TTL_SECONDS);
}

/** Options for `res.clearCookie`: identical attributes, without Max-Age. */
export function clearCookieOptions(cookie: AuthCookie): CookieOptions {
  const { maxAge: _maxAge, ...options } = cookie.options;
  return options;
}

// Production must use the __Host- prefix, which requires Secure, Path=/ and no Domain.
function authCookie(baseName: string, isProduction: boolean, maxAgeSeconds: number): AuthCookie {
  return {
    name: isProduction ? `__Host-${baseName}` : baseName,
    options: {
      httpOnly: true,
      secure: isProduction,
      sameSite: "lax",
      path: "/",
      maxAge: maxAgeSeconds * 1000,
    },
  };
}
