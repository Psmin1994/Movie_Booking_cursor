import { ApiProperty } from "@nestjs/swagger";

export class SeatResponseDto {
  @ApiProperty({ example: "550e8400-e29b-41d4-a716-446655440010" })
  id!: string;

  @ApiProperty({ example: "A" })
  row!: string;

  @ApiProperty({ example: 1 })
  number!: number;

  @ApiProperty({ example: "STANDARD" })
  seatType!: string;
}
