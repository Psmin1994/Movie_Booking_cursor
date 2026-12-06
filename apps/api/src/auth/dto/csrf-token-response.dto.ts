import { ApiProperty } from "@nestjs/swagger";

export class CsrfTokenResponseDto {
  @ApiProperty({ description: "Send as the X-CSRF-Token header. Keep in memory only." })
  csrfToken!: string;
}
