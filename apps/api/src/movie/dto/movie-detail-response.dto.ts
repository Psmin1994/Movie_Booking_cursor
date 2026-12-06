import { ApiProperty } from "@nestjs/swagger";

export class MovieDetailResponseDto {
  @ApiProperty({ example: "ERERERERQRGBERERERERAQ" })
  id!: string;

  @ApiProperty({ example: "Movie Title" })
  title!: string;

  @ApiProperty({
    nullable: true,
    example: "Description",
    type: String,
  })
  description!: string | null;

  @ApiProperty({
    nullable: true,
    example: "https://example.com/poster.jpg",
    type: String,
  })
  posterUrl!: string | null;

  @ApiProperty({ example: 120 })
  runtime!: number;

  @ApiProperty({
    type: String,
    format: "date-time",
    example: "2026-01-01T00:00:00.000Z",
  })
  releaseDate!: Date;
}
