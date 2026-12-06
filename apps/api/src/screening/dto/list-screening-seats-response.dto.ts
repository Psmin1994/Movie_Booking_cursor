import { ApiProperty } from "@nestjs/swagger";
import { GetScreeningSeatDto } from "./get-screening-response.dto.js";

export class ListScreeningSeatsResponseDto {
  @ApiProperty({ type: [GetScreeningSeatDto] })
  seats!: GetScreeningSeatDto[];
}
