import { Module } from "@nestjs/common";
import { DevScreeningCreateGuard } from "./guards/dev-screening-create.guard.js";
import { MovieScreeningsController } from "./movie-screenings.controller.js";
import { ScreeningController } from "./screening.controller.js";
import { ScreeningService } from "./screening.service.js";

@Module({
  controllers: [ScreeningController, MovieScreeningsController],
  providers: [ScreeningService, DevScreeningCreateGuard],
})
export class ScreeningModule {}
