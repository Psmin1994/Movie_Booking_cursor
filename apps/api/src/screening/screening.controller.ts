import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiConflictResponse,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { CsrfGuard, CsrfMode } from "../auth/guards/csrf.guard.js";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { OriginGuard } from "../auth/guards/origin.guard.js";
import { CreateScreeningDto } from "./dto/create-screening.dto.js";
import { GetScreeningResponseDto } from "./dto/get-screening-response.dto.js";
import { ListScreeningSeatsResponseDto } from "./dto/list-screening-seats-response.dto.js";
import { ScreeningResponseDto } from "./dto/screening-response.dto.js";
import { DevScreeningCreateGuard } from "./guards/dev-screening-create.guard.js";
import { ScreeningService } from "./screening.service.js";

@ApiTags("screenings")
@Controller("screenings")
export class ScreeningController {
  constructor(private readonly screeningService: ScreeningService) {}

  // Guards run in the listed order and all must pass.
  @Post()
  @UseGuards(DevScreeningCreateGuard, OriginGuard, JwtAuthGuard, CsrfGuard)
  @CsrfMode("authenticated")
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "Create a screening (dev/test only)" })
  @ApiHeader({
    name: "X-CSRF-Token",
    required: true,
    description: "Authenticated CSRF token from login or GET /api/auth/csrf",
  })
  @ApiCreatedResponse({ type: ScreeningResponseDto })
  @ApiBadRequestResponse({ description: "Validation error or screen has no seats" })
  @ApiUnauthorizedResponse({ description: "Authentication required" })
  @ApiForbiddenResponse({
    description: "Screening create not allowed, or Origin or CSRF check failed",
  })
  @ApiNotFoundResponse({ description: "Movie or screen not found" })
  @ApiConflictResponse({
    description: "Screening already exists for screen and start time",
  })
  create(@Body() dto: CreateScreeningDto): Promise<ScreeningResponseDto> {
    return this.screeningService.create(dto);
  }

  @Get(":screeningId/seats")
  @ApiOperation({ summary: "List seats for a screening" })
  @ApiParam({ name: "screeningId", type: String })
  @ApiOkResponse({ type: ListScreeningSeatsResponseDto })
  @ApiNotFoundResponse({ description: "Screening not found" })
  listSeatsByScreening(
    @Param("screeningId") screeningId: string,
  ): Promise<ListScreeningSeatsResponseDto> {
    return this.screeningService.listSeatsByScreening(screeningId);
  }

  @Get(":id")
  @ApiOperation({ summary: "Get screening by id" })
  @ApiParam({ name: "id", type: String })
  @ApiOkResponse({ type: GetScreeningResponseDto })
  @ApiNotFoundResponse({ description: "Screening not found" })
  getById(@Param("id") id: string): Promise<GetScreeningResponseDto> {
    return this.screeningService.getById(id);
  }
}
