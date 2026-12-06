import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { SignupDto } from "./signup.dto.js";
import { MaxUtf8Bytes } from "./text-length.validators.js";

const VALID = {
  email: "user@example.com",
  password: "password1",
  name: "홍길동",
};

async function errorsFor(input: Record<string, unknown>): Promise<Record<string, string[]>> {
  const dto = plainToInstance(SignupDto, input);
  const errors = await validate(dto);
  return Object.fromEntries(
    errors.map((error) => [error.property, Object.keys(error.constraints ?? {})]),
  );
}

async function transformed(input: Record<string, unknown>): Promise<SignupDto> {
  const dto = plainToInstance(SignupDto, input);
  assert.deepEqual(await validate(dto), []);
  return dto;
}

describe("SignupDto", () => {
  it("accepts a valid payload", async () => {
    assert.deepEqual(await errorsFor(VALID), {});
  });

  describe("email", () => {
    it("trims and lowercases before validation", async () => {
      const dto = await transformed({ ...VALID, email: "  User.Name@Example.COM " });
      assert.equal(dto.email, "user.name@example.com");
    });

    it("rejects invalid formats", async () => {
      for (const email of ["", "   ", "not-an-email", "a@", "@b.com", "a b@c.com"]) {
        assert.ok((await errorsFor({ ...VALID, email })).email, email);
      }
    });

    it("rejects more than 254 characters", async () => {
      const local = "a".repeat(64);
      const domainLabel = "b".repeat(63);
      const at254 = `${local}@${domainLabel}.${domainLabel}.${"c".repeat(57)}.com`;
      assert.equal(at254.length, 254);
      assert.deepEqual(await errorsFor({ ...VALID, email: at254 }), {});

      const at255 = `${local}@${domainLabel}.${domainLabel}.${"c".repeat(58)}.com`;
      assert.ok((await errorsFor({ ...VALID, email: at255 })).email?.includes("maxLength"));
    });

    it("rejects non-string values", async () => {
      assert.ok((await errorsFor({ ...VALID, email: 123 })).email);
    });
  });

  describe("password", () => {
    it("is not trimmed or normalized", async () => {
      const dto = await transformed({ ...VALID, password: "  Pass word  " });
      assert.equal(dto.password, "  Pass word  ");
    });

    it("counts Unicode code points for the minimum of 8", async () => {
      assert.ok((await errorsFor({ ...VALID, password: "1234567" })).password?.includes("codePointLength"));
      assert.deepEqual(await errorsFor({ ...VALID, password: "12345678" }), {});

      const sevenEmoji = "😀".repeat(7);
      assert.equal(sevenEmoji.length, 14);
      assert.ok((await errorsFor({ ...VALID, password: sevenEmoji })).password?.includes("codePointLength"));
      assert.deepEqual(await errorsFor({ ...VALID, password: "😀".repeat(8) }), {});
    });

    it("counts Unicode code points for the maximum of 128", async () => {
      assert.deepEqual(await errorsFor({ ...VALID, password: "a".repeat(128) }), {});
      assert.ok((await errorsFor({ ...VALID, password: "a".repeat(129) })).password?.includes("codePointLength"));
    });

    it("counts variation selectors as separate code points", async () => {
      const heart = "\u2764\uFE0F";
      assert.equal(Array.from(heart).length, 2);
      assert.deepEqual(await errorsFor({ ...VALID, password: heart.repeat(64) }), {});
      assert.ok((await errorsFor({ ...VALID, password: heart.repeat(64) + "a" })).password);
    });

    it("accepts exactly 512 UTF-8 bytes at 128 code points", async () => {
      const password = "😀".repeat(128);
      assert.equal(Buffer.byteLength(password, "utf8"), 512);
      assert.deepEqual(await errorsFor({ ...VALID, password }), {});
    });

    it("rejects non-string values", async () => {
      assert.ok((await errorsFor({ ...VALID, password: 12345678 })).password);
    });
  });

  describe("name", () => {
    it("trims before validation", async () => {
      const dto = await transformed({ ...VALID, name: "  홍길동  " });
      assert.equal(dto.name, "홍길동");
    });

    it("rejects empty or whitespace-only names", async () => {
      for (const name of ["", "   ", "\t\n"]) {
        assert.ok((await errorsFor({ ...VALID, name })).name?.includes("codePointLength"));
      }
    });

    it("allows 1 to 50 code points after trimming", async () => {
      assert.deepEqual(await errorsFor({ ...VALID, name: "a" }), {});
      assert.deepEqual(await errorsFor({ ...VALID, name: ` ${"😀".repeat(50)} ` }), {});
      assert.ok((await errorsFor({ ...VALID, name: "가".repeat(51) })).name?.includes("codePointLength"));
    });

    it("rejects non-string values", async () => {
      assert.ok((await errorsFor({ ...VALID, name: 42 })).name);
    });
  });
});

describe("MaxUtf8Bytes", () => {
  class Sample {
    @MaxUtf8Bytes(512)
    value!: string;
  }

  async function isValid(value: unknown): Promise<boolean> {
    return (await validate(plainToInstance(Sample, { value }))).length === 0;
  }

  it("enforces the UTF-8 byte boundary independently of character count", async () => {
    assert.equal(await isValid("a".repeat(512)), true);
    assert.equal(await isValid("a".repeat(513)), false);
    assert.equal(await isValid("가".repeat(170) + "ab"), true);
    assert.equal(await isValid("가".repeat(171)), false);
  });

  it("rejects non-string values", async () => {
    assert.equal(await isValid(512), false);
  });
});
