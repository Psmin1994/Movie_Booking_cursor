/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: Shared ID (`createId`, `encodeUuid`, `decodeId`, `isValidId`)
 * 보호 계약: 계약
 * 검증 범위: 생성 ID는 UUID v4(RFC 4122 variant)를 담은 22자 Base64URL이다. 같은 UUID는 항상 같은 ID로
 *   인코딩되고 원래 UUID(소문자)로 디코딩된다. 형식 오류와 비정규 인코딩은 거부한다.
 * 검증 제외: Web Crypto가 없는 환경의 동작
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { IdError, createId, decodeId, encodeUuid, isValidId } from "../src/id.ts";

const ID_FORMAT = /^[A-Za-z0-9_-]{22}$/;
const UUID_V4_FORMAT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// 기대 ID는 Buffer#toString("base64url")로 별도 계산한 값이다.
const FIXED: ReadonlyArray<{ uuid: string; id: string }> = [
  { uuid: "11111111-1111-4111-8111-111111111101", id: "ERERERERQRGBERERERERAQ" },
  { uuid: "f81d4fae-7dec-41d0-a765-00a0c91e6bf6", id: "-B1Prn3sQdCnZQCgyR5r9g" },
];

const VALID_ID = "ERERERERQRGBERERERERAQ";

describe("createId", () => {
  test("returns 22-character Base64URL IDs", () => {
    for (let i = 0; i < 100; i += 1) {
      assert.match(createId(), ID_FORMAT);
    }
  });

  test("encodes a UUID v4 with the RFC 4122 variant", () => {
    for (let i = 0; i < 100; i += 1) {
      assert.match(decodeId(createId()), UUID_V4_FORMAT);
    }
  });
});

describe("encodeUuid / decodeId", () => {
  test("encodes fixed UUIDs to their expected IDs and decodes them back", () => {
    for (const { uuid, id } of FIXED) {
      assert.equal(encodeUuid(uuid), id, uuid);
      assert.equal(decodeId(id), uuid, id);
    }
  });

  test("treats uppercase UUID input as the same UUID and decodes to lowercase", () => {
    for (const { uuid, id } of FIXED) {
      const encoded = encodeUuid(uuid.toUpperCase());
      assert.equal(encoded, id, uuid);
      assert.equal(decodeId(encoded), uuid, uuid);
    }
  });
});

describe("ID validation", () => {
  test("encodeUuid rejects malformed UUID strings", () => {
    for (const value of [
      "",
      "11111111111141118111111111111101",
      "1111111-11111-4111-8111-111111111101",
      "11111111-1111-4111-8111-11111111110",
      "11111111-1111-4111-8111-1111111111010",
      "g1111111-1111-4111-8111-111111111101",
      "{11111111-1111-4111-8111-111111111101}",
    ]) {
      assert.throws(() => encodeUuid(value), IdError, value);
    }
  });

  test("decodeId rejects IDs with an invalid length or characters", () => {
    for (const value of [
      "",
      VALID_ID.slice(0, 21),
      `${VALID_ID}A`,
      `${VALID_ID.slice(0, 21)}+`,
      `${VALID_ID.slice(0, 21)}/`,
      `${VALID_ID.slice(0, 20)}==`,
      "11111111-1111-4111-8111-111111111101",
    ]) {
      assert.throws(() => decodeId(value), IdError, value);
    }
  });

  test("decodeId rejects non-canonical trailing bits in the last character", () => {
    // "Q"는 데이터 2비트 뒤에 0인 padding 4비트를 담고, "R"은 padding 비트 하나를 1로 설정한다.
    const nonCanonical = `${VALID_ID.slice(0, 21)}R`;
    assert.throws(() => decodeId(nonCanonical), IdError);
  });

  test("isValidId accepts canonical IDs and rejects every other value", () => {
    assert.equal(isValidId(VALID_ID), true);
    assert.equal(isValidId(createId()), true);

    for (const value of [
      `${VALID_ID.slice(0, 21)}R`,
      VALID_ID.slice(0, 21),
      `${VALID_ID.slice(0, 21)}+`,
      "11111111-1111-4111-8111-111111111101",
      undefined,
      null,
      42,
      {},
    ]) {
      assert.equal(isValidId(value), false, String(value));
    }
  });
});
