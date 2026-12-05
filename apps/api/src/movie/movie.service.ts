import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service.js";
import type { ListMoviesResponseDto } from "./dto/list-movies-response.dto.js";
import type { MovieDetailResponseDto } from "./dto/movie-detail-response.dto.js";

@Injectable()
export class MovieService {
  constructor(private readonly prisma: PrismaService) {}

  async listMovies(): Promise<ListMoviesResponseDto> {
    const movies = await this.prisma.client.movie.findMany({
      select: {
        id: true,
        title: true,
        posterUrl: true,
      },
      orderBy: {
        title: "asc",
      },
    });

    return { movies };
  }

  async getMovie(id: string): Promise<MovieDetailResponseDto> {
    const movie = await this.prisma.client.movie.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        description: true,
        posterUrl: true,
        runtime: true,
        releaseDate: true,
      },
    });

    if (movie === null) {
      throw new NotFoundException("Movie not found");
    }

    return movie;
  }
}
