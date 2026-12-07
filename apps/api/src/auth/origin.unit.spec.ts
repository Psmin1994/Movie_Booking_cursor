/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: `checkRequestOrigin`
 * 보호 계약: 계약
 * 검증 범위: Origin이 허용 목록과 정확히 일치할 때만 허용하고, Origin이 없으면 Referer의 origin으로 판단한다.
 *   둘 다 없으면 `ORIGIN_MISSING`, 불일치·null·비 http(s)면 거부하며, Origin을 Referer보다 먼저 검사한다.
 * 검증 제외: Guard와 Route 연결 (HTTP Integration에서 확인)
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkRequestOrigin } from "./origin.js";

const ALLOWED = ["http://localhost:3000", "https://app.example.com"];
const ALLOWED_RESULT = { allowed: true };
const MISSING = { allowed: false, code: "ORIGIN_MISSING" };
const NOT_ALLOWED = { allowed: false, code: "ORIGIN_NOT_ALLOWED" };

describe("checkRequestOrigin", () => {
  test("allows an Origin header that exactly matches an allowed origin", () => {
    for (const origin of ALLOWED) {
      assert.deepEqual(checkRequestOrigin({ origin }, ALLOWED), ALLOWED_RESULT, origin);
    }
  });

  test("falls back to the origin of the Referer when Origin is absent", () => {
    for (const referer of [
      "http://localhost:3000/login",
      "https://app.example.com/movies/1?tab=seats#top",
    ]) {
      assert.deepEqual(checkRequestOrigin({ referer }, ALLOWED), ALLOWED_RESULT, referer);
    }
  });

  test("reports ORIGIN_MISSING when neither Origin nor Referer is present", () => {
    assert.deepEqual(checkRequestOrigin({}, ALLOWED), MISSING);
  });

  test("rejects Origin headers that are null, mismatched, or not a serialized http(s) origin", () => {
    for (const origin of [
      "null",
      "",
      "https://evil.example",
      "http://localhost:3001",
      "https://localhost:3000",
      "http://localhost:3000/",
      "http://localhost:3000/path",
      "HTTP://LOCALHOST:3000",
      "ftp://localhost:3000",
      "localhost:3000",
    ]) {
      assert.deepEqual(checkRequestOrigin({ origin }, ALLOWED), NOT_ALLOWED, origin);
    }
    assert.deepEqual(checkRequestOrigin({ origin: ["http://localhost:3000"] }, ALLOWED), NOT_ALLOWED);
  });

  test("rejects Referer values that are mismatched, null, or not http(s) URLs", () => {
    for (const referer of [
      "https://evil.example/login",
      "http://localhost:3001/login",
      "null",
      "",
      "not a url",
      "file:///etc/passwd",
    ]) {
      assert.deepEqual(checkRequestOrigin({ referer }, ALLOWED), NOT_ALLOWED, referer);
    }
  });

  test("checks Origin before Referer, so a disallowed Origin is rejected despite an allowed Referer", () => {
    assert.deepEqual(
      checkRequestOrigin(
        { origin: "https://evil.example", referer: "http://localhost:3000/login" },
        ALLOWED,
      ),
      NOT_ALLOWED,
    );
  });
});
