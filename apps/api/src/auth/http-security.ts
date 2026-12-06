import type { INestApplication } from "@nestjs/common";
import cookieParser from "cookie-parser";
import { AUTH_CONFIG, type AuthConfig } from "./auth.config.js";
import { createCorsOptions } from "./origin.js";

export function applyHttpSecurity(app: INestApplication): void {
  const config = app.get<AuthConfig>(AUTH_CONFIG);
  app.use(cookieParser());
  app.enableCors(createCorsOptions(config.webOrigins));
}
