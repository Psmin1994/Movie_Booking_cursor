import { ApiProperty } from "@nestjs/swagger";
import { IsISO8601, IsNotEmpty, IsString } from "class-validator";

export class CreateScreeningDto {
  @ApiProperty({ example: "ERERERERQRGBERERERERAQ" })
  @IsString()
  @IsNotEmpty()
  movieId!: string;

  @ApiProperty({ example: "IiIiIiIiQiKCIiIiIiIiAQ" })
  @IsString()
  @IsNotEmpty()
  screenId!: string;

  @ApiProperty({
    type: String,
    format: "date-time",
    example: "2026-09-20T10:30:00.000Z",
  })
  @IsISO8601()
  startAt!: string;
}
