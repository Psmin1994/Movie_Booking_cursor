/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: `DevScreeningCreateGuard`
 * 보호 계약: 계약
 * 검증 범위: `NODE_ENV`가 development 또는 test이고 `ALLOW_DEV_SCREENING_CREATE`가 정확히 "true"일 때만 허용한다.
 *   production을 포함한 다른 모든 조합은 403이다.
 * 검증 제외: Screening 생성 로직, `POST /screenings`의 Guard 순서 (HTTP Integration에서 확인)
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { ForbiddenException } from "@nestjs/common";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host.js";
import { DevScreeningCreateGuard } from "./dev-screening-create.guard.js";

const ENV_KEYS = ["NODE_ENV", "ALLOW_DEV_SCREENING_CREATE"] as const;

function setEnv(name: (typeof ENV_KEYS)[number], value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

describe("DevScreeningCreateGuard", () => {
  const guard = new DevScreeningCreateGuard();
  const context = new ExecutionContextHost([{}, {}, undefined]);
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  });

  afterEach(() => {
    for (const key of ENV_KEYS) setEnv(key, saved[key]);
  });

  test("allows creation only in development or test with ALLOW_DEV_SCREENING_CREATE=true", () => {
    for (const nodeEnv of ["development", "test"]) {
      setEnv("NODE_ENV", nodeEnv);
      setEnv("ALLOW_DEV_SCREENING_CREATE", "true");
      assert.equal(guard.canActivate(context), true, nodeEnv);
    }
  });

  test("rejects every other combination with 403, including production with the flag set", () => {
    const cases: Array<[nodeEnv: string | undefined, flag: string | undefined]> = [
      ["production", "true"],
      ["development", undefined],
      ["development", "false"],
      ["development", "TRUE"],
      ["development", "1"],
      ["test", ""],
      [undefined, "true"],
      ["staging", "true"],
    ];
    for (const [nodeEnv, flag] of cases) {
      setEnv("NODE_ENV", nodeEnv);
      setEnv("ALLOW_DEV_SCREENING_CREATE", flag);
      try {
        assert.throws(
          () => guard.canActivate(context),
          (error) => error instanceof ForbiddenException && error.getStatus() === 403,
        );
      } catch (failure) {
        throw new Error(
          `expected 403 for NODE_ENV=${String(nodeEnv)} ALLOW_DEV_SCREENING_CREATE=${String(flag)}`,
          { cause: failure },
        );
      }
    }
  });
});
