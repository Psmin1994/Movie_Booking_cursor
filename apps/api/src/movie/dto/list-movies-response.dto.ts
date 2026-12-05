import { ApiProperty } from "@nestjs/swagger";
import { MovieSummaryResponseDto } from "./movie-summary-response.dto.js";

export class ListMoviesResponseDto {
  @ApiProperty({ type: [MovieSummaryResponseDto] })
  movies!: MovieSummaryResponseDto[];
}
