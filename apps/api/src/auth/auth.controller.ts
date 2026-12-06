import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Res,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { AUTH_CONFIG, type AuthConfig } from "./auth.config.js";
import { AuthService } from "./auth.service.js";
import { accessTokenCookie, type CookieWriter } from "./cookie.js";
import { LoginResponseDto } from "./dto/login-response.dto.js";
import { LoginDto } from "./dto/login.dto.js";
import { SignupDto } from "./dto/signup.dto.js";
import { UserResponseDto } from "./dto/user-response.dto.js";

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  @Post("signup")
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "Sign up a new user" })
  @ApiCreatedResponse({ type: UserResponseDto })
  @ApiBadRequestResponse({ description: "Validation error" })
  @ApiConflictResponse({ description: "Email is already registered" })
  signup(@Body() dto: SignupDto): Promise<UserResponseDto> {
    return this.authService.signup(dto);
  }

  @Post("login")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Log in and receive the access token cookie" })
  @ApiOkResponse({ type: LoginResponseDto })
  @ApiBadRequestResponse({ description: "Validation error" })
  @ApiUnauthorizedResponse({ description: "Invalid email or password" })
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: CookieWriter,
  ): Promise<LoginResponseDto> {
    const { user, accessToken } = await this.authService.login(dto);
    const cookie = accessTokenCookie(this.config);
    res.cookie(cookie.name, accessToken, cookie.options);
    return { user };
  }
}
