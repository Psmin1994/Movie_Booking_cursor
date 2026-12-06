import { Module } from "@nestjs/common";
import { HealthController } from "./app/health.controller.js";
import { AuthModule } from "./auth/auth.module.js";
import { DatabaseModule } from "./database/database.module.js";
import { MovieModule } from "./movie/movie.module.js";
import { ScreenModule } from "./screen/screen.module.js";
import { ScreeningModule } from "./screening/screening.module.js";

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    MovieModule,
    ScreenModule,
    ScreeningModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
