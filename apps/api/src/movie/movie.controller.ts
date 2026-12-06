import { Controller, Get, Param } from "@nestjs/common";
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { ListMoviesResponseDto } from "./dto/list-movies-response.dto.js";
import { MovieDetailResponseDto } from "./dto/movie-detail-response.dto.js";
import { MovieService } from "./movie.service.js";

@ApiTags("movies")
@Controller("movies")
export class MovieController {
  constructor(private readonly movieService: MovieService) {}

  @Get()
  @ApiOperation({ summary: "List movies" })
  @ApiOkResponse({ type: ListMoviesResponseDto })
  listMovies(): Promise<ListMoviesResponseDto> {
    return this.movieService.listMovies();
  }

  @Get(":id")
  @ApiOperation({ summary: "Get movie by id" })
  @ApiOkResponse({ type: MovieDetailResponseDto })
  @ApiNotFoundResponse({ description: "Movie not found" })
  getMovie(@Param("id") id: string): Promise<MovieDetailResponseDto> {
    return this.movieService.getMovie(id);
  }
}
