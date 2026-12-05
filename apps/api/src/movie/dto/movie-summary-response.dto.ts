import { ApiProperty } from "@nestjs/swagger";

export class MovieSummaryResponseDto {
  @ApiProperty({ example: "550e8400-e29b-41d4-a716-446655440000" })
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
