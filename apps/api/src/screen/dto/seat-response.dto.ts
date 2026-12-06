import { ApiProperty } from "@nestjs/swagger";

export class SeatResponseDto {
  @ApiProperty({ example: "VQ6EAOKbQdSnFkRmVUQAEA" })
  id!: string;

  @ApiProperty({ example: "A" })
  row!: string;

  @ApiProperty({ example: 1 })
  number!: number;

  @ApiProperty({ example: "STANDARD" })
  seatType!: string;
}
