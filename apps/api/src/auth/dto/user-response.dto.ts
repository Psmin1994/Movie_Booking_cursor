import { ApiProperty } from "@nestjs/swagger";

export class UserResponseDto {
  @ApiProperty({ example: "6XpQcNm3RdCW_ALI6vKLWQ" })
  id!: string;

  @ApiProperty({ example: "user@example.com" })
  email!: string;

  @ApiProperty({ example: "홍길동" })
  name!: string;

  @ApiProperty({
    type: String,
    format: "date-time",
    example: "2026-12-06T00:00:00.000Z",
  })
  createdAt!: Date;
}
