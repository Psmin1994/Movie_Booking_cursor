import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service.js";
import type { ListScreenSeatsResponseDto } from "./dto/list-screen-seats-response.dto.js";

@Injectable()
export class ScreenService {
  constructor(private readonly prisma: PrismaService) {}

  async listSeatsByScreen(screenId: string): Promise<ListScreenSeatsResponseDto> {
    const screen = await this.prisma.client.screen.findUnique({
      where: { id: screenId },
      select: { id: true },
    });

    if (screen === null) {
      throw new NotFoundException("Screen not found");
    }

    const seats = await this.prisma.client.seat.findMany({
      where: { screenId },
      select: {
        id: true,
        row: true,
        number: true,
        seatType: true,
      },
      orderBy: [{ row: "asc" }, { number: "asc" }],
    });

    return { seats };
  }
}
