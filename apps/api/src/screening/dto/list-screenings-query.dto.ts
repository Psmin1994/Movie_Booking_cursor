import { ApiProperty } from "@nestjs/swagger";
import { IsNotEmpty, IsString, Matches } from "class-validator";

export class ListScreeningsQueryDto {
  @ApiProperty({
    description: "YYYY-MM-DD calendar date (UTC day)",
    format: "date",
    example: "2026-09-20",
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;
}
