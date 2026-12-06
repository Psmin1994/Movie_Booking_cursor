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
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiConflictResponse,
  ApiBadRequestResponse,
} from "@nestjs/swagger";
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

  @Post()
  @UseGuards(DevScreeningCreateGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "Create a screening (dev/test only)" })
  @ApiCreatedResponse({ type: ScreeningResponseDto })
  @ApiBadRequestResponse({ description: "Validation error or screen has no seats" })
  @ApiForbiddenResponse({ description: "Screening create not allowed" })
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
