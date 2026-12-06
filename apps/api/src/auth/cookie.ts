import { ACCESS_TOKEN_TTL_SECONDS, type AuthConfig } from "./auth.config.js";

export interface AuthCookieOptions {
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

/** The subset of the Express response used to write cookies. */
export interface CookieWriter {
  cookie(name: string, value: string, options: AuthCookieOptions): unknown;
}

// Production must use the __Host- prefix, which requires Secure, Path=/ and no Domain.
export function accessTokenCookie(
  config: Pick<AuthConfig, "isProduction">,
): AuthCookie {
  return {
    name: config.isProduction ? "__Host-access_token" : "access_token",
    options: {
      httpOnly: true,
      secure: config.isProduction,
      sameSite: "lax",
      path: "/",
      maxAge: ACCESS_TOKEN_TTL_SECONDS * 1000,
    },
  };
}
