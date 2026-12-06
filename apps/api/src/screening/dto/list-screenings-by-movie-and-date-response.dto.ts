import { ApiProperty } from "@nestjs/swagger";

export class ListScreeningsByMovieAndDateScreenDto {
  @ApiProperty({ example: "IiIiIiIiQiKCIiIiIiIiAQ" })
  id!: string;

  @ApiProperty({ example: 1 })
  number!: number;

  @ApiProperty({ example: 2 })
  floor!: number;

  @ApiProperty({ example: "IMAX" })
  screenType!: string;
}

export class ListScreeningsByMovieAndDateScreeningDto {
  @ApiProperty({ example: "6XpQcNm3RdCW_ALI6vKLWQ" })
  id!: string;

  @ApiProperty({ example: "10:00", description: "UTC HH:mm" })
  startTime!: string;
}

export class ListScreeningsByMovieAndDateScreenGroupDto {
  @ApiProperty({ type: ListScreeningsByMovieAndDateScreenDto })
  screen!: ListScreeningsByMovieAndDateScreenDto;

  @ApiProperty({ type: [ListScreeningsByMovieAndDateScreeningDto] })
  screenings!: ListScreeningsByMovieAndDateScreeningDto[];
}

export class ListScreeningsByMovieAndDateResponseDto {
  @ApiProperty({ type: String, format: "date", example: "2026-09-20" })
  date!: string;

  @ApiProperty({ type: [ListScreeningsByMovieAndDateScreenGroupDto] })
  screens!: ListScreeningsByMovieAndDateScreenGroupDto[];
}
