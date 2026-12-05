import { Controller, Get, Param, Query } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { ListScreeningsByMovieAndDateResponseDto } from "./dto/list-screenings-by-movie-and-date-response.dto.js";
import { ListScreeningsQueryDto } from "./dto/list-screenings-query.dto.js";
import { ScreeningService } from "./screening.service.js";

@ApiTags("screenings")
@Controller("movies")
export class MovieScreeningsController {
  constructor(private readonly screeningService: ScreeningService) {}

  @Get(":movieId/screenings")
  @ApiOperation({ summary: "List screenings for a movie on a UTC date" })
  @ApiParam({ name: "movieId", type: String })
  @ApiOkResponse({ type: ListScreeningsByMovieAndDateResponseDto })
  @ApiBadRequestResponse({ description: "Invalid date query" })
  @ApiNotFoundResponse({ description: "Movie not found" })
  listByMovieAndDate(
    @Param("movieId") movieId: string,
    @Query() query: ListScreeningsQueryDto,
  ): Promise<ListScreeningsByMovieAndDateResponseDto> {
    return this.screeningService.listByMovieAndDate(movieId, query.date);
  }
}
