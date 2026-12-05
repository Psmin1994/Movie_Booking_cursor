import { ApiProperty } from "@nestjs/swagger";

export class ListScreeningsByMovieAndDateScreenDto {
  @ApiProperty({ example: "550e8400-e29b-41d4-a716-446655440001" })
  id!: string;

  @ApiProperty({ example: 1 })
  number!: number;

  @ApiProperty({ example: 2 })
  floor!: number;

  @ApiProperty({ example: "IMAX" })
  screenType!: string;
}

export class ListScreeningsByMovieAndDateScreeningDto {
  @ApiProperty({ example: "550e8400-e29b-41d4-a716-446655440002" })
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
