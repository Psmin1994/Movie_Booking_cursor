import { ConflictException, Injectable } from "@nestjs/common";
import { Prisma } from "@movie-booking/database-prisma";
import { createId } from "@movie-booking/shared";
import { PrismaService } from "../database/prisma.service.js";
import type { SignupDto } from "./dto/signup.dto.js";
import type { UserResponseDto } from "./dto/user-response.dto.js";
import { hashPassword } from "./password.js";
import { normalizeEmail, normalizeName } from "./user-input.js";

const USER_RESPONSE_SELECT = {
  id: true,
  email: true,
  name: true,
  createdAt: true,
} as const;

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService) {}

  async signup(dto: SignupDto): Promise<UserResponseDto> {
    const email = normalizeEmail(dto.email);
    const name = normalizeName(dto.name);
    const passwordHash = await hashPassword(dto.password);

    try {
      return await this.prisma.client.user.create({
        data: { id: createId(), email, name, passwordHash },
        select: USER_RESPONSE_SELECT,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ConflictException("Email is already registered");
      }
      throw error;
    }
  }
}
