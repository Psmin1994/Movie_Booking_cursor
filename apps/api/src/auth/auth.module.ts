import { Module } from "@nestjs/common";
import { AUTH_CONFIG, loadAuthConfig } from "./auth.config.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";

@Module({
  controllers: [AuthController],
  providers: [
    { provide: AUTH_CONFIG, useFactory: () => loadAuthConfig() },
    AuthService,
  ],
  exports: [AUTH_CONFIG],
})
export class AuthModule {}
