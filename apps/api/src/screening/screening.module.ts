import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { DevScreeningCreateGuard } from "./guards/dev-screening-create.guard.js";
import { MovieScreeningsController } from "./movie-screenings.controller.js";
import { ScreeningController } from "./screening.controller.js";
import { ScreeningService } from "./screening.service.js";

@Module({
  imports: [AuthModule],
  controllers: [ScreeningController, MovieScreeningsController],
  providers: [ScreeningService, DevScreeningCreateGuard],
})
export class ScreeningModule {}
