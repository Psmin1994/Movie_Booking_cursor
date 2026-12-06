import {
  ConflictException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { randomBytes } from "node:crypto";
import { Prisma } from "@movie-booking/database-prisma";
import { createId } from "@movie-booking/shared";
import { PrismaService } from "../database/prisma.service.js";
import type { LoginDto } from "./dto/login.dto.js";
import type { SignupDto } from "./dto/signup.dto.js";
import type { UserResponseDto } from "./dto/user-response.dto.js";
import type { AccessTokenSubject } from "./jwt.js";
import { LoginAttemptLimiter } from "./login-attempt-limiter.js";
import { hashPassword, verifyPassword } from "./password.js";
import { authenticationRequired, rateLimited } from "./security-error.js";
import { normalizeEmail, normalizeName } from "./user-input.js";

export const DUMMY_PASSWORD_HASH = Symbol("DUMMY_PASSWORD_HASH");

const INVALID_CREDENTIALS_MESSAGE = "Invalid email or password";

const JWT_VERIFICATION_ERRORS = new Set([
  "JsonWebTokenError",
  "TokenExpiredError",
  "NotBeforeError",
]);

const USER_RESPONSE_SELECT = {
  id: true,
  email: true,
  name: true,
  createdAt: true,
} as const;

export interface LoginResult {
  readonly user: UserResponseDto;
  readonly accessToken: string;
  readonly accessTokenJti: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    @Inject(DUMMY_PASSWORD_HASH) private readonly dummyPasswordHash: string,
    private readonly loginAttempts: LoginAttemptLimiter,
  ) {}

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

  // The account delay and concurrency limit apply before the lookup and scrypt, keyed by
  // email alone, so they behave the same for existing and unknown accounts.
  async login(dto: LoginDto): Promise<LoginResult> {
    const email = normalizeEmail(dto.email);
    const outcome = await this.loginAttempts.attempt(email, () =>
      this.verifyCredentials(email, dto.password),
    );
    if (outcome.status === "busy") {
      throw rateLimited();
    }
    if (outcome.status === "failed") {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    const user = outcome.value;
    const accessTokenJti = createJti();
    return {
      user,
      accessToken: await this.signAccessToken(user.id, accessTokenJti),
      accessTokenJti,
    };
  }

  // Unknown emails are verified against the dummy hash so both failure paths cost one scrypt.
  private async verifyCredentials(
    email: string,
    password: string,
  ): Promise<UserResponseDto | null> {
    const found = await this.prisma.client.user.findUnique({
      where: { email },
      select: { ...USER_RESPONSE_SELECT, passwordHash: true },
    });

    const passwordMatches = await verifyPassword(
      password,
      found?.passwordHash ?? this.dummyPasswordHash,
    );
    if (found === null || !passwordMatches) {
      return null;
    }
    const { passwordHash: _passwordHash, ...user } = found;
    return user;
  }

  // A valid token for a user that no longer exists is treated as an unauthenticated session.
  async getProfile(userId: string): Promise<UserResponseDto> {
    const user = await this.prisma.client.user.findUnique({
      where: { id: userId },
      select: USER_RESPONSE_SELECT,
    });
    if (user === null) {
      throw authenticationRequired();
    }
    return user;
  }

  issueAccessToken(userId: string): Promise<string> {
    return this.signAccessToken(userId, createJti());
  }

  private signAccessToken(userId: string, jti: string): Promise<string> {
    return this.jwtService.signAsync({ sub: userId, jti });
  }

  async verifyAccessToken(token: string): Promise<AccessTokenSubject | null> {
    let payload: unknown;
    try {
      payload = await this.jwtService.verifyAsync(token);
    } catch (error) {
      if (error instanceof Error && JWT_VERIFICATION_ERRORS.has(error.name)) {
        return null;
      }
      throw error;
    }

    if (typeof payload !== "object" || payload === null) {
      return null;
    }
    const { sub, jti, exp } = payload as Record<string, unknown>;
    if (
      typeof sub !== "string" ||
      sub === "" ||
      typeof jti !== "string" ||
      jti === "" ||
      typeof exp !== "number"
    ) {
      return null;
    }
    return { id: sub, jti };
  }
}

function createJti(): string {
  return randomBytes(16).toString("base64url");
}
