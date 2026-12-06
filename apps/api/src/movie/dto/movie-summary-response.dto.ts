import { ApiProperty } from "@nestjs/swagger";

export class MovieSummaryResponseDto {
  @ApiProperty({ example: "ERERERERQRGBERERERERAQ" })
  id!: string;

  @ApiProperty({ example: "Movie Title" })
  title!: string;

  @ApiProperty({
    nullable: true,
    example: "https://example.com/poster.jpg",
    type: String,
  })
  posterUrl!: string | null;
}
