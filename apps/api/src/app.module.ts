import { Module } from "@nestjs/common";
import { HealthController } from "./app/health.controller.js";
import { DatabaseModule } from "./database/database.module.js";
import { MovieModule } from "./movie/movie.module.js";
import { ScreenModule } from "./screen/screen.module.js";

@Module({
  imports: [DatabaseModule, MovieModule, ScreenModule],
  controllers: [HealthController],
})
export class AppModule {}
