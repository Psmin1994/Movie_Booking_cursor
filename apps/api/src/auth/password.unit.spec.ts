/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: Password hashing (`hashPassword`, `verifyPassword`)
 * 보호 계약: 계약
 * 검증 범위: 버전이 붙은 scrypt 형식으로 저장하고 매번 다른 salt를 쓴다. 원래 비밀번호만 일치한다.
 *   손상되었거나 지원하지 않는 저장 Hash는 예외 없이 false다. 비밀번호의 공백과 Unicode 정규화 형태를 바꾸지 않는다.
 * 검증 제외: 해시 시간 측정, 비용 상한의 성능 특성
 */
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { hashPassword, verifyPassword } from "./password.js";

const PASSWORD = "correct horse battery staple";
const HASH_FORMAT =
  /^scrypt\$v=1\$N=32768,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/;
const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

// salt와 key의 마지막 문자는 데이터 2비트를 담는다. 하위 비트를 설정하면
// 디코딩한 바이트는 같지만 인코딩은 비정규가 된다.
function withNonCanonicalLastChar(segment: string): string {
  const index = BASE64URL_ALPHABET.indexOf(segment.slice(-1));
  return segment.slice(0, -1) + BASE64URL_ALPHABET[(index & 0b110000) | 0b000001];
}

function replaceSegment(hash: string, index: number, value: string): string {
  const segments = hash.split("$");
  segments[index] = value;
  return segments.join("$");
}

describe("password hashing", () => {
  let hash: string;
  before(async () => {
    hash = await hashPassword(PASSWORD);
  });

  test("stores hashes in the versioned scrypt format", () => {
    assert.match(hash, HASH_FORMAT);
  });

  test("verifies the original password and rejects a different one", async () => {
    assert.equal(await verifyPassword(PASSWORD, hash), true);
    assert.equal(await verifyPassword("correct horse battery stapler", hash), false);
  });

  test("uses a unique salt so the same password produces a different hash", async () => {
    const second = await hashPassword(PASSWORD);
    assert.notEqual(second, hash);
    assert.notEqual(second.split("$")[3], hash.split("$")[3]);
    assert.equal(await verifyPassword(PASSWORD, second), true);
  });
});

describe("verifyPassword with corrupted or unsupported stored hashes", () => {
  let hash: string;
  before(async () => {
    hash = await hashPassword(PASSWORD);
  });

  test("returns false instead of throwing", async () => {
    const [, , , salt, key] = hash.split("$");
    const corrupted = [
      "",
      "garbage",
      hash.replace(/^scrypt/, "bcrypt"),
      replaceSegment(hash, 1, "v=2"),
      replaceSegment(hash, 1, "v=01"),
      replaceSegment(hash, 2, "N=65536,r=8,p=1"),
      replaceSegment(hash, 2, "N=1048576,r=8,p=1"),
      replaceSegment(hash, 2, "N=8192,r=8,p=1"),
      replaceSegment(hash, 2, "N=20000,r=8,p=1"),
      replaceSegment(hash, 2, "N=32768,r=16,p=1"),
      replaceSegment(hash, 2, "N=32768,r=8,p=2"),
      replaceSegment(hash, 3, withNonCanonicalLastChar(salt)),
      replaceSegment(hash, 4, withNonCanonicalLastChar(key)),
      replaceSegment(hash, 4, key.slice(0, -1)),
      `${hash}$extra`,
    ];
    for (const stored of corrupted) {
      assert.equal(await verifyPassword(PASSWORD, stored), false, stored);
    }
  });
});

describe("password input is used as-is", () => {
  test("does not trim surrounding whitespace", async () => {
    const hash = await hashPassword("  pass word  ");
    assert.equal(await verifyPassword("  pass word  ", hash), true);
    assert.equal(await verifyPassword("pass word", hash), false);
  });

  test("does not apply Unicode normalization", async () => {
    const nfc = "caf\u00e9-password";
    const nfd = "cafe\u0301-password";
    const hash = await hashPassword(nfc);
    assert.equal(await verifyPassword(nfc, hash), true);
    assert.equal(await verifyPassword(nfd, hash), false);
  });
});
