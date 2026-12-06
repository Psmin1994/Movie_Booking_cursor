import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { AUTH_CONFIG, type AuthConfig } from "./auth.config.js";
import { AuthService } from "./auth.service.js";
import { CurrentUser, type AuthenticatedUser } from "./authenticated-user.js";
import { accessTokenCookie, clearCookieOptions, csrfBindingCookie } from "./cookie.js";
import { createCsrfBinding, createCsrfToken, isValidCsrfBinding } from "./csrf.js";
import { CsrfTokenResponseDto } from "./dto/csrf-token-response.dto.js";
import { LoginResponseDto } from "./dto/login-response.dto.js";
import { LoginDto } from "./dto/login.dto.js";
import { SignupDto } from "./dto/signup.dto.js";
import { UserResponseDto } from "./dto/user-response.dto.js";
import {
  AuthThrottlerGuard,
  IP_RATE_LIMIT_TTL_MS,
  SIGNUP_IP_LIMIT,
} from "./guards/auth-throttler.guard.js";
import { CsrfGuard, CsrfMode } from "./guards/csrf.guard.js";
import { JwtAuthGuard } from "./guards/jwt-auth.guard.js";
import { OriginGuard } from "./guards/origin.guard.js";

const CSRF_HEADER_DOC = {
  name: "X-CSRF-Token",
  required: true,
  description: "Anonymous CSRF token from GET /api/auth/csrf",
};

const LOGOUT_CSRF_HEADER_DOC = {
  name: "X-CSRF-Token",
  required: true,
  description:
    "Authenticated CSRF token while the session is valid, otherwise an anonymous CSRF token",
};

const RATE_LIMIT_DOC = {
  description: "Too many requests from this IP; see the Retry-After header",
};

const LOGIN_RATE_LIMIT_DOC = {
  description:
    "Too many requests from this IP (with a Retry-After header), or too many concurrent " +
    "login attempts for the same account (without Retry-After; retry shortly)",
};

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  @Get("csrf")
  @ApiOperation({ summary: "Issue a CSRF token (anonymous, or bound to the current session)" })
  @ApiOkResponse({ type: CsrfTokenResponseDto })
  async csrf(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CsrfTokenResponseDto> {
    const accessToken: unknown = req.cookies?.[accessTokenCookie(this.config).name];
    const subject =
      typeof accessToken === "string" && accessToken !== ""
        ? await this.authService.verifyAccessToken(accessToken)
        : null;
    if (subject !== null) {
      return { csrfToken: createCsrfToken(this.config.csrfSecret, "auth", subject.jti) };
    }

    const bindingCookie = csrfBindingCookie(this.config);
    let binding: unknown = req.cookies?.[bindingCookie.name];
    if (!isValidCsrfBinding(binding)) {
      binding = createCsrfBinding();
      res.cookie(bindingCookie.name, binding, bindingCookie.options);
    }
    return { csrfToken: createCsrfToken(this.config.csrfSecret, "anon", binding as string) };
  }

  // Origin failures are not counted; CSRF failures and everything after are.
  @Post("signup")
  @UseGuards(OriginGuard, AuthThrottlerGuard, CsrfGuard)
  @Throttle({ default: { limit: SIGNUP_IP_LIMIT, ttl: IP_RATE_LIMIT_TTL_MS } })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "Sign up a new user" })
  @ApiHeader(CSRF_HEADER_DOC)
  @ApiCreatedResponse({ type: UserResponseDto })
  @ApiBadRequestResponse({ description: "Validation error" })
  @ApiForbiddenResponse({ description: "Origin or CSRF check failed" })
  @ApiConflictResponse({ description: "Email is already registered" })
  @ApiTooManyRequestsResponse(RATE_LIMIT_DOC)
  signup(@Body() dto: SignupDto): Promise<UserResponseDto> {
    return this.authService.signup(dto);
  }

  @Post("login")
  @UseGuards(OriginGuard, AuthThrottlerGuard, CsrfGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Log in and receive the access token cookie" })
  @ApiHeader(CSRF_HEADER_DOC)
  @ApiOkResponse({ type: LoginResponseDto })
  @ApiBadRequestResponse({ description: "Validation error" })
  @ApiUnauthorizedResponse({ description: "Invalid email or password" })
  @ApiForbiddenResponse({ description: "Origin or CSRF check failed" })
  @ApiTooManyRequestsResponse(LOGIN_RATE_LIMIT_DOC)
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponseDto> {
    const { user, accessToken, accessTokenJti } = await this.authService.login(dto);

    const access = accessTokenCookie(this.config);
    res.cookie(access.name, accessToken, access.options);
    const binding = csrfBindingCookie(this.config);
    res.clearCookie(binding.name, clearCookieOptions(binding));

    return {
      user,
      csrfToken: createCsrfToken(this.config.csrfSecret, "auth", accessTokenJti),
    };
  }

  @Get("me")
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "Get the current user" })
  @ApiOkResponse({ type: UserResponseDto })
  @ApiUnauthorizedResponse({ description: "Authentication required" })
  me(@CurrentUser() user: AuthenticatedUser): Promise<UserResponseDto> {
    return this.authService.getProfile(user.id);
  }

  // Stateless: the JWT stays cryptographically valid until exp; only the browser cookie is removed.
  @Post("logout")
  @UseGuards(OriginGuard, CsrfGuard)
  @CsrfMode("auto")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Log out and receive a new anonymous CSRF token" })
  @ApiHeader(LOGOUT_CSRF_HEADER_DOC)
  @ApiOkResponse({ type: CsrfTokenResponseDto })
  @ApiForbiddenResponse({ description: "Origin or CSRF check failed" })
  logout(@Res({ passthrough: true }) res: Response): CsrfTokenResponseDto {
    const access = accessTokenCookie(this.config);
    res.clearCookie(access.name, clearCookieOptions(access));

    const bindingCookie = csrfBindingCookie(this.config);
    const binding = createCsrfBinding();
    res.cookie(bindingCookie.name, binding, bindingCookie.options);
    return { csrfToken: createCsrfToken(this.config.csrfSecret, "anon", binding) };
  }
}
