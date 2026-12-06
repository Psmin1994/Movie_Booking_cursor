import { ApiProperty } from "@nestjs/swagger";

export class GetScreeningMovieDto {
  @ApiProperty({ example: "ERERERERQRGBERERERERAQ" })
  id!: string;

  @ApiProperty({ example: "Inception" })
  title!: string;

  @ApiProperty({
    nullable: true,
    type: String,
    example: "https://example.com/posters/inception.jpg",
  })
  posterUrl!: string | null;

  @ApiProperty({ example: 148 })
  runtime!: number;
}

export class GetScreeningScreenDto {
  @ApiProperty({ example: "IiIiIiIiQiKCIiIiIiIiAQ" })
  id!: string;

  @ApiProperty({ example: 1 })
  number!: number;

  @ApiProperty({ example: 3 })
  floor!: number;

  @ApiProperty({ example: "IMAX" })
  screenType!: string;
}

export class GetScreeningSeatDto {
  @ApiProperty({
    example: "VQ6EAOKbQdSnFkRmVUQAEA",
    description: "ScreeningSeat id",
  })
  id!: string;

  @ApiProperty({ example: "VQ6EAOKbQdSnFkRmVUQAEQ" })
  seatId!: string;

  @ApiProperty({ example: "A" })
  row!: string;

  @ApiProperty({ example: 1 })
  number!: number;

  @ApiProperty({ example: "STANDARD" })
  seatType!: string;

  @ApiProperty({ example: "AVAILABLE" })
  status!: string;
}

export class GetScreeningResponseDto {
  @ApiProperty({ example: "6XpQcNm3RdCW_ALI6vKLWQ" })
  id!: string;

  @ApiProperty({
    type: String,
    format: "date-time",
    example: "2026-09-20T10:30:00.000Z",
  })
  startAt!: Date;

  @ApiProperty({ type: GetScreeningMovieDto })
  movie!: GetScreeningMovieDto;

  @ApiProperty({ type: GetScreeningScreenDto })
  screen!: GetScreeningScreenDto;

  @ApiProperty({ type: [GetScreeningSeatDto] })
  seats!: GetScreeningSeatDto[];
}
