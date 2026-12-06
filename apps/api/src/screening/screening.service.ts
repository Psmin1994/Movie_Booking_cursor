import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@movie-booking/database-prisma";
import { createId } from "@movie-booking/shared";
import { PrismaService } from "../database/prisma.service.js";
import type { CreateScreeningDto } from "./dto/create-screening.dto.js";
import type {
  GetScreeningResponseDto,
  GetScreeningSeatDto,
} from "./dto/get-screening-response.dto.js";
import type { ListScreeningSeatsResponseDto } from "./dto/list-screening-seats-response.dto.js";
import type { ListScreeningsByMovieAndDateResponseDto } from "./dto/list-screenings-by-movie-and-date-response.dto.js";
import type { ScreeningResponseDto } from "./dto/screening-response.dto.js";

const AVAILABLE_STATUS = "AVAILABLE";

@Injectable()
export class ScreeningService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateScreeningDto): Promise<ScreeningResponseDto> {
    const startAt = new Date(dto.startAt);
    if (Number.isNaN(startAt.getTime())) {
      throw new BadRequestException("startAt must be a valid ISO 8601 date-time");
    }

    const movie = await this.prisma.client.movie.findUnique({
      where: { id: dto.movieId },
      select: { id: true },
    });
    if (movie === null) {
      throw new NotFoundException("Movie not found");
    }

    const screen = await this.prisma.client.screen.findUnique({
      where: { id: dto.screenId },
      select: { id: true },
    });
    if (screen === null) {
      throw new NotFoundException("Screen not found");
    }

    const seats = await this.prisma.client.seat.findMany({
      where: { screenId: dto.screenId },
      select: { id: true },
    });
    if (seats.length === 0) {
      throw new BadRequestException("Screen has no seats");
    }

    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const screening = await tx.screening.create({
          data: {
            id: createId(),
            movieId: dto.movieId,
            screenId: dto.screenId,
            startAt,
          },
          select: {
            id: true,
            movieId: true,
            screenId: true,
            startAt: true,
          },
        });

        await tx.screeningSeat.createMany({
          data: seats.map((seat) => ({
            id: createId(),
            screeningId: screening.id,
            seatId: seat.id,
            status: AVAILABLE_STATUS,
          })),
        });

        return screening;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ConflictException(
          "A screening already exists for this screen and start time",
        );
      }
      throw error;
    }
  }

  async listByMovieAndDate(
    movieId: string,
    date: string,
  ): Promise<ListScreeningsByMovieAndDateResponseDto> {
    const range = parseUtcDayRange(date);
    if (range === null) {
      throw new BadRequestException(
        "date must be a valid YYYY-MM-DD calendar date",
      );
    }

    const movie = await this.prisma.client.movie.findUnique({
      where: { id: movieId },
      select: { id: true },
    });
    if (movie === null) {
      throw new NotFoundException("Movie not found");
    }

    const screenings = await this.prisma.client.screening.findMany({
      where: {
        movieId,
        startAt: {
          gte: range.start,
          lt: range.end,
        },
      },
      select: {
        id: true,
        startAt: true,
        screen: {
          select: {
            id: true,
            number: true,
            floor: true,
            screenType: true,
          },
        },
      },
      orderBy: [{ startAt: "asc" }],
    });

    const groups = new Map<
      string,
      {
        screen: {
          id: string;
          number: number;
          floor: number;
          screenType: string;
        };
        screenings: { id: string; startTime: string }[];
      }
    >();

    for (const screening of screenings) {
      const existing = groups.get(screening.screen.id);
      const item = {
        id: screening.id,
        startTime: formatUtcHhMm(screening.startAt),
      };
      if (existing === undefined) {
        groups.set(screening.screen.id, {
          screen: screening.screen,
          screenings: [item],
        });
      } else {
        existing.screenings.push(item);
      }
    }

    const screens = [...groups.values()].sort(
      (a, b) => a.screen.number - b.screen.number,
    );

    return { date, screens };
  }

  async getById(id: string): Promise<GetScreeningResponseDto> {
    const screening = await this.prisma.client.screening.findUnique({
      where: { id },
      select: {
        id: true,
        startAt: true,
        movie: {
          select: {
            id: true,
            title: true,
            posterUrl: true,
            runtime: true,
          },
        },
        screen: {
          select: {
            id: true,
            number: true,
            floor: true,
            screenType: true,
          },
        },
        seats: {
          select: {
            id: true,
            seatId: true,
            status: true,
            seat: {
              select: {
                row: true,
                number: true,
                seatType: true,
              },
            },
          },
        },
      },
    });

    if (screening === null) {
      throw new NotFoundException("Screening not found");
    }

    return {
      id: screening.id,
      startAt: screening.startAt,
      movie: screening.movie,
      screen: screening.screen,
      seats: mapAndSortScreeningSeats(screening.seats),
    };
  }

  async listSeatsByScreening(
    screeningId: string,
  ): Promise<ListScreeningSeatsResponseDto> {
    const screening = await this.prisma.client.screening.findUnique({
      where: { id: screeningId },
      select: { id: true },
    });

    if (screening === null) {
      throw new NotFoundException("Screening not found");
    }

    const screeningSeats = await this.prisma.client.screeningSeat.findMany({
      where: { screeningId },
      select: {
        id: true,
        seatId: true,
        status: true,
        seat: {
          select: {
            row: true,
            number: true,
            seatType: true,
          },
        },
      },
    });

    return { seats: mapAndSortScreeningSeats(screeningSeats) };
  }
}

function mapAndSortScreeningSeats(
  screeningSeats: {
    id: string;
    seatId: string;
    status: string;
    seat: { row: string; number: number; seatType: string };
  }[],
): GetScreeningSeatDto[] {
  return screeningSeats
    .map((screeningSeat) => ({
      id: screeningSeat.id,
      seatId: screeningSeat.seatId,
      row: screeningSeat.seat.row,
      number: screeningSeat.seat.number,
      seatType: screeningSeat.seat.seatType,
      status: screeningSeat.status,
    }))
    .sort((a, b) => {
      if (a.row < b.row) return -1;
      if (a.row > b.row) return 1;
      return a.number - b.number;
    });
}

function parseUtcDayRange(
  dateStr: string,
): { start: Date; end: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return null;
  }

  const [year, month, day] = dateStr.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1, day));
  if (
    start.getUTCFullYear() !== year ||
    start.getUTCMonth() !== month - 1 ||
    start.getUTCDate() !== day
  ) {
    return null;
  }

  const end = new Date(Date.UTC(year, month - 1, day + 1));
  return { start, end };
}

function formatUtcHhMm(value: Date): string {
  const hours = value.getUTCHours().toString().padStart(2, "0");
  const minutes = value.getUTCMinutes().toString().padStart(2, "0");
  return `${hours}:${minutes}`;
}
