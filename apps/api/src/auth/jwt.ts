import { JwtService } from "@nestjs/jwt";
import { ACCESS_TOKEN_TTL_SECONDS, type AuthConfig } from "./auth.config.js";

export interface AccessTokenSubject {
  readonly id: string;
  readonly jti: string;
}

export function createJwtService(config: Pick<AuthConfig, "jwtSecret">): JwtService {
  return new JwtService({
    secret: config.jwtSecret,
    signOptions: { algorithm: "HS256", expiresIn: ACCESS_TOKEN_TTL_SECONDS },
    verifyOptions: { algorithms: ["HS256"], clockTolerance: 0 },
  });
}
