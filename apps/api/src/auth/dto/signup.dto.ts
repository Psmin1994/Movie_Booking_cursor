import { ApiProperty } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsEmail, IsString, MaxLength } from "class-validator";
import { normalizeEmail, normalizeName } from "../user-input.js";
import { CodePointLength, MaxUtf8Bytes } from "./text-length.validators.js";

export class SignupDto {
  @ApiProperty({ example: "user@example.com", maxLength: 254 })
  @Transform(({ value }) =>
    typeof value === "string" ? normalizeEmail(value) : value,
  )
  @IsString()
  @MaxLength(254)
  @IsEmail()
  email!: string;

  @ApiProperty({
    description:
      "8-128 Unicode code points and at most 512 UTF-8 bytes. Not trimmed or normalized.",
    minLength: 8,
    maxLength: 128,
  })
  @IsString()
  @CodePointLength(8, 128)
  @MaxUtf8Bytes(512)
  password!: string;

  @ApiProperty({ example: "홍길동", minLength: 1, maxLength: 50 })
  @Transform(({ value }) =>
    typeof value === "string" ? normalizeName(value) : value,
  )
  @IsString()
  @CodePointLength(1, 50)
  name!: string;
}
