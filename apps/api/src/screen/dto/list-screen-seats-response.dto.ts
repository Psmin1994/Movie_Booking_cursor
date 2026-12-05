import { ApiProperty } from "@nestjs/swagger";
import { SeatResponseDto } from "./seat-response.dto.js";

export class ListScreenSeatsResponseDto {
  @ApiProperty({ type: [SeatResponseDto] })
  seats!: SeatResponseDto[];
}
