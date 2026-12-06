import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  IdError,
  createId,
  decodeId,
  encodeUuid,
  isValidId,
} from "../src/id.ts";

const FIXED_IDS: ReadonlyArray<{ uuid: string; id: string }> = [
  {
    uuid: "11111111-1111-4111-8111-111111111101",
    id: "ERERERERQRGBERERERERAQ",
  },
  {
    uuid: "11111111-1111-4111-8111-111111111102",
    id: "ERERERERQRGBERERERERAg",
  },
  {
    uuid: "11111111-1111-4111-8111-111111111103",
    id: "ERERERERQRGBERERERERAw",
  },
  {
    uuid: "11111111-1111-4111-8111-111111111104",
    id: "ERERERERQRGBERERERERBA",
  },
  {
    uuid: "22222222-2222-4222-8222-222222222201",
    id: "IiIiIiIiQiKCIiIiIiIiAQ",
  },
  {
    uuid: "22222222-2222-4222-8222-222222222202",
    id: "IiIiIiIiQiKCIiIiIiIiAg",
  },
  {
    uuid: "22222222-2222-4222-8222-222222222203",
    id: "IiIiIiIiQiKCIiIiIiIiAw",
  },
];

const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

function uuidVersionAndVariant(uuid: string): { version: number; variant: number } {
  const hex = uuid.replaceAll("-", "");
  const version = Number.parseInt(hex.slice(12, 13), 16);
  const variantNibble = Number.parseInt(hex.slice(16, 18), 16);
  const variant = (variantNibble >> 6) & 0x03;
  return { version, variant };
}

function withCrypto(
  value: Crypto | undefined,
  run: () => void,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    enumerable: true,
    writable: true,
    value,
  });

  try {
    run();
  } finally {
    if (descriptor === undefined) {
      Reflect.deleteProperty(globalThis, "crypto");
    } else {
      Object.defineProperty(globalThis, "crypto", descriptor);
    }
  }
}

describe("shared Base64URL id", () => {
  it("matches the seven fixed UUID encodings", () => {
    for (const fixed of FIXED_IDS) {
      assert.equal(encodeUuid(fixed.uuid), fixed.id);
      assert.equal(decodeId(fixed.id), fixed.uuid);
    }
  });

  it("round-trips UUID -> ID -> UUID", () => {
    for (const fixed of FIXED_IDS) {
      assert.equal(decodeId(encodeUuid(fixed.uuid)), fixed.uuid);
    }
  });

  it("round-trips ID -> UUID -> ID", () => {
    for (const fixed of FIXED_IDS) {
      assert.equal(encodeUuid(decodeId(fixed.id)), fixed.id);
    }
  });

  it("round-trips 1000 random UUID v4 values", () => {
    for (let i = 0; i < 1000; i += 1) {
      const uuid = crypto.randomUUID();
      const id = encodeUuid(uuid);
      assert.equal(decodeId(id), uuid);
      assert.equal(encodeUuid(decodeId(id)), id);
    }
  });

  it("creates IDs with length 22 and Base64URL alphabet", () => {
    for (let i = 0; i < 100; i += 1) {
      const id = createId();
      assert.match(id, ID_PATTERN);
      assert.equal(id.length, 22);
      assert.equal(isValidId(id), true);
    }
  });

  it("creates IDs whose decoded UUID is v4 with RFC variant", () => {
    for (let i = 0; i < 100; i += 1) {
      const uuid = decodeId(createId());
      const { version, variant } = uuidVersionAndVariant(uuid);
      assert.equal(version, 4);
      assert.equal(variant, 0b10);
    }
  });

  it("rejects strings that are not length 22", () => {
    assert.throws(() => decodeId("ERERERERQRGBERERERERA"), IdError);
    assert.throws(() => decodeId("ERERERERQRGBERERERERAQQ"), IdError);
    assert.equal(isValidId("ERERERERQRGBERERERERA"), false);
  });

  it("rejects disallowed characters", () => {
    assert.throws(() => decodeId("ERERERERQRGBERERERERA+"), IdError);
    assert.throws(() => decodeId("ERERERERQRGBERERERERA/"), IdError);
    assert.throws(() => decodeId("ERERERERQRGBERERERERA="), IdError);
    assert.throws(() => decodeId("ERERERERQRGBERERERERA!"), IdError);
  });

  it("rejects non-canonical trailing Base64URL bits", () => {
    const canonical = "ERERERERQRGBERERERERAQ";
    const mutated = `${canonical.slice(0, 21)}R`;
    assert.match(mutated, ID_PATTERN);
    assert.notEqual(mutated, canonical);
    assert.throws(() => decodeId(mutated), IdError);
    assert.equal(isValidId(mutated), false);
  });

  it("rejects hyphenated UUID and standard Base64 inputs as IDs", () => {
    assert.throws(
      () => decodeId("11111111-1111-4111-8111"),
      IdError,
    );
    assert.throws(() => decodeId("ERERERERQRGBERERERERAQ=="), IdError);
    assert.throws(() => encodeUuid("ERERERERQRGBERERERERAQ"), IdError);
  });

  it("treats case changes as different IDs", () => {
    const id = "ERERERERQRGBERERERERAQ";
    const lower = id.toLowerCase();
    assert.notEqual(lower, id);
    assert.match(lower, ID_PATTERN);
    assert.throws(() => decodeId(lower), IdError);
    assert.equal(isValidId(lower), false);
  });

  it("encodes the same UUID deterministically", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    const first = encodeUuid(uuid);
    const second = encodeUuid(uuid);
    assert.equal(first, second);
    assert.equal(first, "VQ6EAOKbQdSnFkRmVUQAAA");
  });

  it("encodes uppercase UUID input to the same ID", () => {
    const lower = "11111111-1111-4111-8111-111111111101";
    const upper = lower.toUpperCase();
    assert.equal(encodeUuid(upper), "ERERERERQRGBERERERERAQ");
    assert.equal(encodeUuid(upper), encodeUuid(lower));
  });

  it("rejects UUID values with incorrect hyphen placement", () => {
    assert.throws(
      () => encodeUuid("111111111-111-4111-8111-111111111101"),
      IdError,
    );
    assert.throws(
      () => encodeUuid("11111111-11114111-8111-111111111101"),
      IdError,
    );
  });

  it("rejects UUID values with invalid hex characters", () => {
    assert.throws(
      () => encodeUuid("11111111-1111-4111-8111-11111111110g"),
      IdError,
    );
    assert.throws(
      () => encodeUuid("zzzzzzzz-zzzz-4zzz-8zzz-zzzzzzzzzzzz"),
      IdError,
    );
  });

  it("returns false from isValidId for non-string values", () => {
    assert.equal(isValidId(null), false);
    assert.equal(isValidId(123), false);
    assert.equal(isValidId({}), false);
  });

  it("throws IdError when Web Crypto is missing", () => {
    withCrypto(undefined, () => {
      assert.throws(
        () => createId(),
        (error: unknown) =>
          error instanceof IdError &&
          error.message === "Web Crypto API is not available",
      );
    });
  });

  it("throws IdError when randomUUID is missing", () => {
    withCrypto({} as Crypto, () => {
      assert.throws(
        () => createId(),
        (error: unknown) =>
          error instanceof IdError &&
          error.message === "crypto.randomUUID is not available",
      );
    });
  });
});
