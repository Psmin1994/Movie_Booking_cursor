import { ApiProperty } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsEmail, IsString, MaxLength } from "class-validator";
import { normalizeEmail } from "../user-input.js";
import { CodePointLength, MaxUtf8Bytes } from "./text-length.validators.js";

export class LoginDto {
  @ApiProperty({ example: "user@example.com", maxLength: 254 })
  @Transform(({ value }) =>
    typeof value === "string" ? normalizeEmail(value) : value,
  )
  @IsString()
  @MaxLength(254)
  @IsEmail()
  email!: string;

  @ApiProperty({
    description: "Not trimmed or normalized. At most 128 code points and 512 UTF-8 bytes.",
    minLength: 1,
    maxLength: 128,
  })
  @IsString()
  @CodePointLength(1, 128)
  @MaxUtf8Bytes(512)
  password!: string;
}
