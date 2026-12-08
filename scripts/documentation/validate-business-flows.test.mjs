/**
 * Structural validator fixture tests.
 * Run: node --test scripts/documentation/validate-business-flows.test.mjs
 * or: pnpm run docs:validate-business-flows:test
 */

import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { validateBusinessFlows } from "./validate-business-flows.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(__dirname, "fixtures");
const repoRoot = path.resolve(__dirname, "../..");
const realFlows = path.join(repoRoot, "docs", "business-flows");

/**
 * @param {string} name
 */
function fixtureDir(name) {
  return path.join(fixtures, name);
}

/**
 * @param {string} name
 */
function validateFixture(name) {
  const dir = fixtureDir(name);
  return validateBusinessFlows(dir, { repoRoot: dir });
}

describe("validateBusinessFlows", () => {
  it("passes valid-minimal fixture — normal flow + index alignment", () => {
    const { errors, flowCount } = validateFixture("valid-minimal");
    assert.equal(errors.length, 0, errors.join("\n"));
    assert.equal(flowCount, 1);
  });

  it("fails on broken relative markdown link", () => {
    const { errors } = validateFixture("broken-link");
    assert.ok(errors.some((e) => e.includes("broken link")), errors.join("\n"));
  });

  it("fails when Approved supersedes a non-Superseded target", () => {
    const { errors } = validateFixture("bad-supersede");
    assert.ok(
      errors.some((e) => e.includes("expected Superseded")),
      errors.join("\n"),
    );
  });

  it("fails on duplicate flowId across flow files", () => {
    const { errors } = validateFixture("dup-flowId");
    assert.ok(errors.some((e) => e.includes("duplicate flowId")), errors.join("\n"));
  });

  it("fails on disallowed designStatus", () => {
    const { errors } = validateFixture("bad-status");
    assert.ok(
      errors.some((e) => e.includes("designStatus must be one of")),
      errors.join("\n"),
    );
  });

  it("fails when INDEX status disagrees with front matter", () => {
    const { errors } = validateFixture("index-mismatch");
    assert.ok(
      errors.some((e) => e.includes("INDEX designStatus")),
      errors.join("\n"),
    );
  });

  it("fails on duplicate INDEX rows for the same flowId", () => {
    const { errors } = validateFixture("dup-index-rows");
    assert.ok(
      errors.some((e) => e.includes("duplicate INDEX rows")),
      errors.join("\n"),
    );
  });

  it("fails on self-referential supersedes", () => {
    const { errors } = validateFixture("self-supersede");
    assert.ok(
      errors.some((e) => e.includes("cannot reference itself")),
      errors.join("\n"),
    );
  });

  it("fails on cyclic supersede graph", () => {
    const { errors } = validateFixture("cycle-supersede");
    assert.ok(
      errors.some((e) => e.includes("supersede cycle detected")),
      errors.join("\n"),
    );
  });

  it("passes when Draft declares supersedes but target stays Approved", () => {
    const { errors, flowCount } = validateFixture("draft-supersedes-approved");
    assert.equal(errors.length, 0, errors.join("\n"));
    assert.equal(flowCount, 2);
  });

  it("passes when Approved correctly supersedes a Superseded predecessor", () => {
    const { errors, flowCount } = validateFixture("approved-supersedes");
    assert.equal(errors.length, 0, errors.join("\n"));
    assert.equal(flowCount, 2);
  });

  it("fails on invalid lastReviewed calendar date", () => {
    const { errors } = validateFixture("bad-date");
    assert.ok(
      errors.some((e) => e.includes("lastReviewed")),
      errors.join("\n"),
    );
  });

  it("passes real docs/business-flows tree structurally (including zero flows)", () => {
    const { errors, flowCount } = validateBusinessFlows(realFlows, {
      repoRoot,
    });
    assert.equal(errors.length, 0, errors.join("\n"));
    // Lifecycle allows 0 flows until post-implementation documentation exists.
    assert.ok(
      Number.isInteger(flowCount) && flowCount >= 0,
      `expected non-negative flowCount, got ${flowCount}`,
    );
  });

  it("fails on empty flowName", () => {
    const { errors } = validateFixture("empty-flowName");
    assert.ok(
      errors.some((e) => e.includes("flowName must be a non-empty string")),
      errors.join("\n"),
    );
  });

  it("fails on null or non-string stageBoundary", () => {
    const { errors } = validateFixture("null-stageBoundary");
    assert.ok(
      errors.some((e) =>
        e.includes("stageBoundary must be a non-empty string"),
      ),
      errors.join("\n"),
    );
  });

  it("fails when participatingDomains contains a non-string item", () => {
    const { errors } = validateFixture("bad-participatingDomains-type");
    assert.ok(
      errors.some((e) =>
        e.includes("participatingDomains[0] must be a non-empty string"),
      ),
      errors.join("\n"),
    );
  });

  it("fails when participatingDomains contains an empty string item", () => {
    const { errors } = validateFixture("empty-participatingDomains-item");
    assert.ok(
      errors.some((e) =>
        e.includes("participatingDomains[1] must be a non-empty string"),
      ),
      errors.join("\n"),
    );
  });

  it("fails on duplicate YAML front matter key", () => {
    const { errors } = validateFixture("dup-yaml-key");
    assert.ok(
      errors.some(
        (e) =>
          e.includes("a.md") &&
          e.includes("duplicate front matter key") &&
          e.includes("flowName"),
      ),
      errors.join("\n"),
    );
  });

  it("fails when INDEX Flow row misses a required column value", () => {
    const { errors } = validateFixture("index-missing-required-column");
    assert.ok(
      errors.some(
        (e) =>
          e.includes("INDEX.md") &&
          e.includes("missing required column") &&
          e.includes("Flow ID"),
      ),
      errors.join("\n"),
    );
  });

  it("fails when INDEX Flow row has the wrong column count", () => {
    const { errors } = validateFixture("index-bad-column-count");
    assert.ok(
      errors.some(
        (e) =>
          e.includes("INDEX.md") &&
          e.includes("column") &&
          e.includes("expected 7"),
      ),
      errors.join("\n"),
    );
  });

  it("passes when participatingDomains is an empty array", () => {
    const { errors, flowCount } = validateFixture("valid-empty-domains");
    assert.equal(errors.length, 0, errors.join("\n"));
    assert.equal(flowCount, 1);
  });

  it("fails when Draft has supersededBy set", () => {
    const { errors } = validateFixture("draft-with-supersededBy");
    assert.ok(
      errors.some(
        (e) =>
          e.includes("a.md") &&
          e.includes("supersededBy is set") &&
          e.includes("Draft") &&
          e.includes("expected Superseded"),
      ),
      errors.join("\n"),
    );
  });

  it("fails when Under Review has supersededBy set", () => {
    const { errors } = validateFixture("under-review-with-supersededBy");
    assert.ok(
      errors.some(
        (e) =>
          e.includes("a.md") &&
          e.includes("supersededBy is set") &&
          e.includes("Under Review") &&
          e.includes("expected Superseded"),
      ),
      errors.join("\n"),
    );
  });

  it("fails when Approved has supersededBy set", () => {
    const { errors } = validateFixture("approved-with-supersededBy");
    assert.ok(
      errors.some(
        (e) =>
          e.includes("a.md") &&
          e.includes("supersededBy is set") &&
          e.includes("Approved") &&
          e.includes("expected Superseded"),
      ),
      errors.join("\n"),
    );
  });
});
