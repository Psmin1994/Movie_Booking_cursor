import { Module } from "@nestjs/common";
import { HealthController } from "./app/health.controller.js";
import { DatabaseModule } from "./database/database.module.js";

@Module({
  imports: [DatabaseModule],
  controllers: [HealthController],
})
export class AppModule {}
