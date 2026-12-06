import { Module } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { AUTH_CONFIG, loadAuthConfig, type AuthConfig } from "./auth.config.js";
import { AuthController } from "./auth.controller.js";
import { AuthService, DUMMY_PASSWORD_HASH } from "./auth.service.js";
import { CsrfGuard } from "./guards/csrf.guard.js";
import { JwtAuthGuard } from "./guards/jwt-auth.guard.js";
import { OriginGuard } from "./guards/origin.guard.js";
import { createJwtService } from "./jwt.js";
import { createDummyPasswordHash } from "./password.js";

@Module({
  controllers: [AuthController],
  providers: [
    { provide: AUTH_CONFIG, useFactory: () => loadAuthConfig() },
    {
      provide: JwtService,
      useFactory: (config: AuthConfig) => createJwtService(config),
      inject: [AUTH_CONFIG],
    },
    { provide: DUMMY_PASSWORD_HASH, useFactory: () => createDummyPasswordHash() },
    AuthService,
    OriginGuard,
    CsrfGuard,
    JwtAuthGuard,
  ],
  // Guards used by other modules resolve their dependencies from the importing module.
  exports: [AUTH_CONFIG, AuthService],
})
export class AuthModule {}
