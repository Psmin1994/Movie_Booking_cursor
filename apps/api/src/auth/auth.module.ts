import { Module } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ThrottlerModule } from "@nestjs/throttler";
import { AUTH_CONFIG, loadAuthConfig, type AuthConfig } from "./auth.config.js";
import { AuthController } from "./auth.controller.js";
import { AuthService, DUMMY_PASSWORD_HASH } from "./auth.service.js";
import {
  AuthThrottlerGuard,
  IP_RATE_LIMIT_TTL_MS,
  LOGIN_IP_LIMIT,
} from "./guards/auth-throttler.guard.js";
import { CsrfGuard } from "./guards/csrf.guard.js";
import { JwtAuthGuard } from "./guards/jwt-auth.guard.js";
import { OriginGuard } from "./guards/origin.guard.js";
import { createJwtService } from "./jwt.js";
import { LoginAttemptLimiter } from "./login-attempt-limiter.js";
import { createDummyPasswordHash } from "./password.js";

@Module({
  // Registers options and in-memory storage only; the guard is applied per route, never as APP_GUARD.
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [{ name: "default", ttl: IP_RATE_LIMIT_TTL_MS, limit: LOGIN_IP_LIMIT }],
    }),
  ],
  controllers: [AuthController],
  providers: [
    { provide: AUTH_CONFIG, useFactory: () => loadAuthConfig() },
    {
      provide: JwtService,
      useFactory: (config: AuthConfig) => createJwtService(config),
      inject: [AUTH_CONFIG],
    },
    { provide: DUMMY_PASSWORD_HASH, useFactory: () => createDummyPasswordHash() },
    {
      provide: LoginAttemptLimiter,
      useFactory: (config: AuthConfig) => new LoginAttemptLimiter(config.csrfSecret),
      inject: [AUTH_CONFIG],
    },
    AuthService,
    OriginGuard,
    CsrfGuard,
    JwtAuthGuard,
    AuthThrottlerGuard,
  ],
  // Guards used by other modules resolve their dependencies from the importing module.
  exports: [AUTH_CONFIG, AuthService],
})
export class AuthModule {}
