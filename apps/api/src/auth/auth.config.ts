export const AUTH_CONFIG = Symbol("AUTH_CONFIG");

const NODE_ENVS = ["development", "test", "production"] as const;
export type NodeEnv = (typeof NODE_ENVS)[number];

const MIN_SECRET_BYTES = 32;

// Shared by the JWT `exp` claim and the access token cookie Max-Age.
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;

export interface AuthConfig {
  readonly nodeEnv: NodeEnv;
  readonly isProduction: boolean;
  readonly jwtSecret: string;
  readonly csrfSecret: string;
  readonly webOrigins: readonly string[];
}

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

export function loadAuthConfig(
  env: Record<string, string | undefined> = process.env,
): AuthConfig {
  const nodeEnv = parseNodeEnv(env.NODE_ENV);
  const jwtSecret = parseSecret("JWT_SECRET", env.JWT_SECRET);
  const csrfSecret = parseSecret("CSRF_SECRET", env.CSRF_SECRET);
  if (jwtSecret === csrfSecret) {
    throw new AuthConfigError("JWT_SECRET and CSRF_SECRET must be different");
  }
  const webOrigins = parseWebOrigins(env.WEB_ORIGINS);

  return Object.freeze({
    nodeEnv,
    isProduction: nodeEnv === "production",
    jwtSecret,
    csrfSecret,
    webOrigins: Object.freeze(webOrigins),
  });
}

function parseNodeEnv(value: string | undefined): NodeEnv {
  if (value === undefined || value === "") {
    throw new AuthConfigError("NODE_ENV is missing or empty");
  }
  if (!(NODE_ENVS as readonly string[]).includes(value)) {
    throw new AuthConfigError(
      `NODE_ENV must be one of: ${NODE_ENVS.join(", ")}`,
    );
  }
  return value as NodeEnv;
}

// Secret values must never appear in error messages.
function parseSecret(name: string, value: string | undefined): string {
  if (value === undefined || value === "") {
    throw new AuthConfigError(`${name} is missing or empty`);
  }
  if (Buffer.byteLength(value, "utf8") < MIN_SECRET_BYTES) {
    throw new AuthConfigError(
      `${name} must be at least ${MIN_SECRET_BYTES} bytes (UTF-8)`,
    );
  }
  return value;
}

function parseWebOrigins(value: string | undefined): string[] {
  if (value === undefined || value.trim() === "") {
    throw new AuthConfigError("WEB_ORIGINS is missing or empty");
  }

  return value.split(",").map((raw) => {
    const entry = raw.trim();
    if (entry === "") {
      throw new AuthConfigError("WEB_ORIGINS contains an empty entry");
    }
    if (entry.includes("*")) {
      throw new AuthConfigError(
        `WEB_ORIGINS must not contain wildcards: ${entry}`,
      );
    }
    if (entry === "null") {
      throw new AuthConfigError('WEB_ORIGINS must not contain "null"');
    }

    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new AuthConfigError(`WEB_ORIGINS has an invalid URL: ${entry}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new AuthConfigError(
        `WEB_ORIGINS must use http or https: ${entry}`,
      );
    }
    if (url.origin !== entry) {
      throw new AuthConfigError(
        `WEB_ORIGINS entry must be a normalized origin without path or trailing slash: ${entry}`,
      );
    }
    return entry;
  });
}
