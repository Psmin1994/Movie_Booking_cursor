import { Controller, Get, Param } from "@nestjs/common";
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { ListScreenSeatsResponseDto } from "./dto/list-screen-seats-response.dto.js";
import { ScreenService } from "./screen.service.js";

@ApiTags("screens")
@Controller("screens")
export class ScreenController {
  constructor(private readonly screenService: ScreenService) {}

  @Get(":screenId/seats")
  @ApiOperation({ summary: "List seats for a screen" })
  @ApiParam({ name: "screenId", type: String })
  @ApiOkResponse({ type: ListScreenSeatsResponseDto })
  @ApiNotFoundResponse({ description: "Screen not found" })
  listSeatsByScreen(
    @Param("screenId") screenId: string,
  ): Promise<ListScreenSeatsResponseDto> {
    return this.screenService.listSeatsByScreen(screenId);
  }
}
