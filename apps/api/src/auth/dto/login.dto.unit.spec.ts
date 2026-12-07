/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: `LoginDto` password
 * 보호 계약: 계약
 * 검증 범위: password는 1~128 code point만 허용하고, 이모지는 code point로 세며 512 UTF-8 바이트까지 허용한다.
 *   앞뒤 공백과 Unicode 정규화 형태를 바꾸지 않고, 문자열이 아니거나 없으면 거부한다.
 * 검증 제외: 전역 ValidationPipe 설정과 HTTP 400 응답 (`plainToInstance`와 `validate`로 직접 검증)
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { LoginDto } from "./login.dto.js";

const EMAIL = "user@example.com";

function transform(plain: Record<string, unknown>): LoginDto {
  return plainToInstance(LoginDto, plain);
}

async function passwordIsValid(password: unknown): Promise<boolean> {
  const errors = await validate(transform({ email: EMAIL, password }));
  assert.ok(errors.every((error) => error.property === "password"), "only password may fail");
  return errors.length === 0;
}

describe("LoginDto password", () => {
  test("accepts 1 to 128 code points and rejects empty or longer input", async () => {
    for (const password of ["a", "a".repeat(128)]) {
      assert.equal(await passwordIsValid(password), true, `${password.length} code points`);
    }
    for (const password of ["", "a".repeat(129)]) {
      assert.equal(await passwordIsValid(password), false, `${password.length} code points`);
    }
  });

  test("counts emoji by code point and accepts exactly 512 UTF-8 bytes", async () => {
    // 이모지 128개: UTF-16 256 단위, UTF-8 512바이트, 128 code point.
    assert.equal(await passwordIsValid("😀".repeat(128)), true);
    assert.equal(await passwordIsValid("😀".repeat(129)), false);
    assert.equal(await passwordIsValid("😀"), true);
  });

  test("keeps surrounding whitespace and the Unicode normalization form", async () => {
    for (const password of ["  pw  ", "cafe\u0301", "caf\u00e9"]) {
      assert.equal(await passwordIsValid(password), true, password);
      assert.equal(transform({ email: EMAIL, password }).password, password);
    }
  });

  test("rejects non-string and missing passwords", async () => {
    for (const password of [12345678, null]) {
      assert.equal(await passwordIsValid(password), false, String(password));
    }
    const errors = await validate(transform({ email: EMAIL }));
    assert.deepEqual(errors.map((error) => error.property), ["password"]);
  });
});
