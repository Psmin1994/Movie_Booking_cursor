import { ApiProperty } from "@nestjs/swagger";
import { UserResponseDto } from "./user-response.dto.js";

export class LoginResponseDto {
  @ApiProperty({ type: UserResponseDto })
  user!: UserResponseDto;

  @ApiProperty({ description: "Authenticated CSRF token bound to the new session." })
  csrfToken!: string;
}
