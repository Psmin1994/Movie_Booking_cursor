import { ApiProperty } from "@nestjs/swagger";

export class ScreeningResponseDto {
  @ApiProperty({ example: "6XpQcNm3RdCW_ALI6vKLWQ" })
  id!: string;

  @ApiProperty({ example: "ERERERERQRGBERERERERAQ" })
  movieId!: string;

  @ApiProperty({ example: "IiIiIiIiQiKCIiIiIiIiAQ" })
  screenId!: string;

  @ApiProperty({
    type: String,
    format: "date-time",
    example: "2026-09-20T10:30:00.000Z",
  })
  startAt!: Date;
}
