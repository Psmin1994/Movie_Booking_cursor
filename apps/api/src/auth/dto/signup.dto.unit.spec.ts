/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: `SignupDto`
 * 보호 계약: 계약
 * 검증 범위: email은 정규화 후 254자 이하의 올바른 형식만 허용한다. password는 8~128 code point, 512 UTF-8 바이트 이하이며
 *   trim이나 정규화를 하지 않는다. name은 trim 후 1~50 code point다.
 * 검증 제외: 전역 ValidationPipe 설정과 HTTP 400 응답 (`plainToInstance`와 `validate`로 직접 검증)
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { SignupDto } from "./signup.dto.js";

const VALID = {
  email: "user@example.com",
  password: "password1",
  name: "홍길동",
};

function transform(plain: Record<string, unknown>): SignupDto {
  return plainToInstance(SignupDto, plain);
}

async function invalidProperties(plain: Record<string, unknown>): Promise<string[]> {
  const errors = await validate(transform(plain));
  return errors.map((error) => error.property).sort();
}

function withoutKey(key: keyof typeof VALID): Record<string, unknown> {
  const { [key]: _omitted, ...rest } = VALID;
  return rest;
}

// 64자 local part + "@" + 189자 domain = 254자.
const EMAIL_254 = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.com`;
const EMAIL_255 = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(58)}.com`;

describe("SignupDto", () => {
  test("accepts a valid payload, normalizing email and name but keeping the password as entered", async () => {
    const plain = {
      email: "  User.Name@Example.COM ",
      password: "  Pass word  ",
      name: "  홍길동  ",
    };
    assert.deepEqual(await invalidProperties(plain), []);

    const dto = transform(plain);
    assert.equal(dto.email, "user.name@example.com");
    assert.equal(dto.name, "홍길동");
    assert.equal(dto.password, "  Pass word  ");
  });

  test("requires a well-formed email of at most 254 characters", async () => {
    assert.equal(EMAIL_254.length, 254);
    assert.deepEqual(await invalidProperties({ ...VALID, email: EMAIL_254 }), []);

    for (const email of [EMAIL_255, "", "   ", "not-an-email", "a@", "@example.com", "a b@example.com", 42, null]) {
      assert.deepEqual(await invalidProperties({ ...VALID, email }), ["email"], String(email));
    }
    assert.deepEqual(await invalidProperties(withoutKey("email")), ["email"]);
  });

  test("requires a password of 8 to 128 code points and at most 512 UTF-8 bytes, without trimming or normalizing", async () => {
    const accepted = [
      "a".repeat(8),
      "a".repeat(128),
      "😀".repeat(8),
      // 4바이트 code point 128개: UTF-8로 정확히 512바이트.
      "😀".repeat(128),
      "  pass  ",
      "cafe\u0301-password",
    ];
    for (const password of accepted) {
      assert.deepEqual(await invalidProperties({ ...VALID, password }), [], password);
      assert.equal(transform({ ...VALID, password }).password, password);
    }

    // "😀".repeat(7)은 UTF-16 14 단위지만 code point는 7개다.
    for (const password of ["a".repeat(7), "a".repeat(129), "😀".repeat(7), "😀".repeat(129), "", 12345678, null]) {
      assert.deepEqual(await invalidProperties({ ...VALID, password }), ["password"], String(password));
    }
    assert.deepEqual(await invalidProperties(withoutKey("password")), ["password"]);
  });

  test("requires a name of 1 to 50 code points after trimming", async () => {
    for (const name of ["a", "가".repeat(50), "😀".repeat(50)]) {
      assert.deepEqual(await invalidProperties({ ...VALID, name }), [], name);
    }
    for (const name of ["", "   ", "\t\n", "가".repeat(51), 42, null]) {
      assert.deepEqual(await invalidProperties({ ...VALID, name }), ["name"], String(name));
    }
    assert.deepEqual(await invalidProperties(withoutKey("name")), ["name"]);
  });
});
