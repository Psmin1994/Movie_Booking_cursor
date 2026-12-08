/**
 * Structural validator for docs/business-flows.
 * Read-only: never mutates documents, statuses, or approvals.
 *
 * Usage: node scripts/documentation/validate-business-flows.mjs [rootDir]
 * Optional: BUSINESS_FLOWS_DIR overrides the flows directory (for fixtures).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DESIGN_STATUSES = new Set([
  "Draft",
  "Under Review",
  "Approved",
  "Superseded",
]);
const IMPLEMENTATION_STATUSES = new Set([
  "Not Started",
  "In Progress",
  "Implemented",
  "Verified",
]);
const REQUIRED_FIELDS = [
  "flowId",
  "flowName",
  "designStatus",
  "implementationStatus",
  "participatingDomains",
  "stageBoundary",
  "supersedes",
  "supersededBy",
  "lastReviewed",
];

/**
 * @param {string} reason
 * @param {string[]} [errors]
 */
function fail(reason, errors) {
  if (errors?.length) {
    for (const e of errors) {
      console.error(`validate-business-flows: ${e}`);
    }
  } else {
    console.error(`validate-business-flows: ${reason}`);
  }
  process.exit(1);
}

/**
 * Minimal YAML subset parser for Business Flow front matter.
 * Supports: null, booleans, numbers, quoted/unquoted strings, inline [list].
 * @param {string} yaml
 * @returns {Record<string, unknown>}
 */
function parseFrontMatterYaml(yaml) {
  /** @type {Record<string, unknown>} */
  const out = {};
  const lines = yaml.replace(/\r\n/g, "\n").split("\n");
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Za-z][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(line);
    if (!m) {
      throw new Error(`unsupported front matter line: ${raw}`);
    }
    const key = m[1];
    if (Object.prototype.hasOwnProperty.call(out, key)) {
      throw new Error(`duplicate front matter key '${key}'`);
    }
    let value = m[2].trim();
    if (value === "" || value === "null" || value === "~") {
      out[key] = null;
      continue;
    }
    if (value === "true") {
      out[key] = true;
      continue;
    }
    if (value === "false") {
      out[key] = false;
      continue;
    }
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      out[key] = value.slice(1, -1);
      continue;
    }
    if (value.startsWith("[") && value.endsWith("]")) {
      const inner = value.slice(1, -1).trim();
      if (!inner) {
        out[key] = [];
        continue;
      }
      out[key] = inner.split(",").map((part) => {
        const p = part.trim();
        if (p === "" || p === "null" || p === "~") return null;
        if (p === "true") return true;
        if (p === "false") return false;
        if (
          (p.startsWith('"') && p.endsWith('"')) ||
          (p.startsWith("'") && p.endsWith("'"))
        ) {
          return p.slice(1, -1);
        }
        if (/^-?\d+(\.\d+)?$/.test(p)) return Number(p);
        return p;
      });
      continue;
    }
    if (/^-?\d+(\.\d+)?$/.test(value)) {
      out[key] = Number(value);
      continue;
    }
    // Strip inline comments for unquoted scalars: `Draft # note`
    const hash = value.indexOf(" #");
    if (hash >= 0) value = value.slice(0, hash).trim();
    out[key] = value;
  }
  return out;
}

/**
 * @param {string} content
 * @returns {{ data: Record<string, unknown>, body: string } | null}
 */
function extractFrontMatter(content) {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return null;
  const end = normalized.indexOf("\n---\n", 4);
  if (end < 0) return null;
  const yaml = normalized.slice(4, end);
  const body = normalized.slice(end + 5);
  return { data: parseFrontMatterYaml(yaml), body };
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listMarkdownFiles(dir) {
  /** @type {string[]} */
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".md")) out.push(full);
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * @param {string} markdown
 * @returns {{ text: string, href: string }[]}
 */
function extractMarkdownLinks(markdown) {
  /** @type {{ text: string, href: string }[]} */
  const links = [];
  const re = /\[([^\]]*)\]\(([^)]+)\)/g;
  let m;
  while ((m = re.exec(markdown)) !== null) {
    links.push({ text: m[1], href: m[2].trim() });
  }
  return links;
}

/** Expected columns in the Flow Index table. */
const INDEX_FLOW_COLUMN_COUNT = 7;

/**
 * Parse INDEX Flow table rows.
 * Only the table that starts with a "Flow ID" header is validated as Flow data.
 * Other markdown tables (e.g. responsibility tables) are ignored.
 * @param {string} indexContent
 * @returns {{
 *   rows: { flowId: string, pathRel: string, designStatus: string, implementationStatus: string }[],
 *   errors: string[],
 * }}
 */
function parseIndexRows(indexContent) {
  /** @type {{ flowId: string, pathRel: string, designStatus: string, implementationStatus: string }[]} */
  const rows = [];
  /** @type {string[]} */
  const errors = [];
  const lines = indexContent.replace(/\r\n/g, "\n").split("\n");
  let inFlowTable = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith("|")) {
      if (inFlowTable) inFlowTable = false;
      continue;
    }
    if (/^\|\s*Flow ID\s*\|/i.test(line)) {
      inFlowTable = true;
      continue;
    }
    if (!inFlowTable) continue;
    if (/^\|\s*---/.test(line)) continue;

    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());

    if (cells.length !== INDEX_FLOW_COLUMN_COUNT) {
      errors.push(
        `Flow table row ${i + 1} has ${cells.length} column(s); expected ${INDEX_FLOW_COLUMN_COUNT}`,
      );
      continue;
    }

    const flowId = cells[0];
    const pathCell = cells[1];
    const designStatus = cells[3];
    const implementationStatus = cells[4];

    /** @type {string[]} */
    const missing = [];
    if (!flowId) missing.push("Flow ID");
    if (!pathCell) missing.push("Path");
    if (!designStatus) missing.push("Design Status");
    if (!implementationStatus) missing.push("Implementation Status");
    if (missing.length > 0) {
      errors.push(
        `Flow table row ${i + 1} missing required column(s): ${missing.join(", ")}`,
      );
      continue;
    }

    const link = /\[([^\]]*)\]\(([^)]+)\)/.exec(pathCell);
    const pathRel = link ? link[2].trim() : pathCell;
    rows.push({
      flowId,
      pathRel,
      designStatus,
      implementationStatus,
    });
  }
  return { rows, errors };
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidLastReviewed(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Detect cycles in the supersedes directed graph.
 * @param {Map<string, { data: Record<string, unknown>, file: string }>} flowsById
 * @returns {string[]}
 */
function findSupersedeCycles(flowsById) {
  /** @type {string[]} */
  const cycleErrors = [];
  /** @type {Map<string, string>} */
  const edges = new Map();
  for (const [id, flow] of flowsById) {
    const target = flow.data.supersedes;
    if (typeof target === "string" && target) {
      edges.set(id, target);
    }
  }

  /** @type {Set<string>} */
  const visited = new Set();
  /** @type {Set<string>} */
  const stack = new Set();
  /** @type {string[]} */
  const path = [];

  /**
   * @param {string} node
   */
  function dfs(node) {
    if (stack.has(node)) {
      const start = path.indexOf(node);
      const cycle = start >= 0 ? path.slice(start).concat(node) : [node, node];
      cycleErrors.push(`supersede cycle detected: ${cycle.join(" -> ")}`);
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    stack.add(node);
    path.push(node);
    const next = edges.get(node);
    if (next !== undefined) {
      if (!flowsById.has(next)) {
        // missing target reported elsewhere
      } else {
        dfs(next);
      }
    }
    path.pop();
    stack.delete(node);
  }

  for (const id of edges.keys()) {
    dfs(id);
  }
  return cycleErrors;
}

/**
 * @param {string} flowsDir
 * @param {{ repoRoot?: string }} [options]
 * @returns {{ errors: string[], flowCount: number }}
 */
export function validateBusinessFlows(flowsDir, options = {}) {
  /** @type {string[]} */
  const errors = [];
  const repoRoot = options.repoRoot ?? path.resolve(flowsDir, "../..");
  const indexPath = path.join(flowsDir, "INDEX.md");
  const templatePath = path.join(flowsDir, "TEMPLATE.md");

  if (!fs.existsSync(flowsDir)) {
    errors.push(`flows directory missing: ${flowsDir}`);
    return { errors, flowCount: 0 };
  }
  if (!fs.existsSync(indexPath)) {
    errors.push("INDEX.md is missing");
  }
  if (!fs.existsSync(templatePath)) {
    errors.push("TEMPLATE.md is missing");
  }

  const indexContent = fs.existsSync(indexPath)
    ? fs.readFileSync(indexPath, "utf8")
    : "";
  const parsedIndex = indexContent
    ? parseIndexRows(indexContent)
    : { rows: [], errors: [] };
  for (const e of parsedIndex.errors) {
    errors.push(`INDEX.md: ${e}`);
  }
  const indexRows = parsedIndex.rows;

  const allMd = listMarkdownFiles(flowsDir);
  /** @type {Map<string, { file: string, data: Record<string, unknown>, body: string }>} */
  const flowsById = new Map();
  /** @type {Map<string, string>} */
  const fileByRel = new Map();

  for (const file of allMd) {
    const base = path.basename(file);
    if (base === "INDEX.md" || base === "TEMPLATE.md") continue;
    const rel = path.relative(flowsDir, file).split(path.sep).join("/");
    const content = fs.readFileSync(file, "utf8");
    let extracted;
    try {
      extracted = extractFrontMatter(content);
    } catch (err) {
      errors.push(`${rel}: front matter parse error: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (!extracted) {
      errors.push(`${rel}: missing YAML front matter`);
      continue;
    }
    const { data, body } = extracted;
    for (const field of REQUIRED_FIELDS) {
      if (!(field in data)) {
        errors.push(`${rel}: missing required field '${field}'`);
      }
    }
    const flowId = data.flowId;
    if (typeof flowId !== "string" || !flowId) {
      errors.push(`${rel}: flowId must be a non-empty string`);
      continue;
    }
    if (flowsById.has(flowId)) {
      errors.push(
        `duplicate flowId '${flowId}': ${flowsById.get(flowId)?.file} and ${rel}`,
      );
    }
    const designStatus = data.designStatus;
    if (typeof designStatus !== "string" || !DESIGN_STATUSES.has(designStatus)) {
      errors.push(
        `${rel}: designStatus must be one of ${[...DESIGN_STATUSES].join(" | ")}`,
      );
    }
    const implementationStatus = data.implementationStatus;
    if (
      typeof implementationStatus !== "string" ||
      !IMPLEMENTATION_STATUSES.has(implementationStatus)
    ) {
      errors.push(
        `${rel}: implementationStatus must be one of ${[...IMPLEMENTATION_STATUSES].join(" | ")}`,
      );
    }
    if ("flowName" in data) {
      if (typeof data.flowName !== "string" || data.flowName.trim() === "") {
        errors.push(`${rel}: flowName must be a non-empty string`);
      }
    }
    if ("stageBoundary" in data) {
      if (
        typeof data.stageBoundary !== "string" ||
        data.stageBoundary.trim() === ""
      ) {
        errors.push(`${rel}: stageBoundary must be a non-empty string`);
      }
    }
    if (!Array.isArray(data.participatingDomains)) {
      errors.push(`${rel}: participatingDomains must be a list`);
    } else {
      data.participatingDomains.forEach((domain, idx) => {
        if (typeof domain !== "string" || domain.trim() === "") {
          errors.push(
            `${rel}: participatingDomains[${idx}] must be a non-empty string`,
          );
        }
      });
    }
    if ("lastReviewed" in data && !isValidLastReviewed(data.lastReviewed)) {
      errors.push(
        `${rel}: lastReviewed must be a valid calendar date (YYYY-MM-DD)`,
      );
    }
    flowsById.set(flowId, { file: rel, data, body });
    fileByRel.set(rel, file);
  }

  // Index ↔ files
  /** @type {Map<string, number>} */
  const indexIdCounts = new Map();
  for (const row of indexRows) {
    indexIdCounts.set(row.flowId, (indexIdCounts.get(row.flowId) ?? 0) + 1);
  }
  for (const [flowId, count] of indexIdCounts) {
    if (count > 1) {
      errors.push(
        `INDEX registers flowId '${flowId}' ${count} times (duplicate INDEX rows)`,
      );
    }
  }

  /** @type {Set<string>} */
  const indexedIds = new Set();
  for (const row of indexRows) {
    indexedIds.add(row.flowId);
    const normalizedRel = row.pathRel.replace(/^\.\//, "");
    const abs = path.join(flowsDir, normalizedRel);
    if (!fs.existsSync(abs)) {
      errors.push(
        `INDEX path missing for '${row.flowId}': ${row.pathRel}`,
      );
      continue;
    }
    const flow = flowsById.get(row.flowId);
    if (!flow) {
      errors.push(
        `INDEX flowId '${row.flowId}' has no flow document with matching front matter flowId`,
      );
      continue;
    }
    if (flow.file !== normalizedRel && `./${flow.file}` !== row.pathRel) {
      // Allow path match via normalized rel only
      if (flow.file !== normalizedRel) {
        errors.push(
          `INDEX path for '${row.flowId}' is '${normalizedRel}' but document is '${flow.file}'`,
        );
      }
    }
    if (row.designStatus !== flow.data.designStatus) {
      errors.push(
        `INDEX designStatus for '${row.flowId}' is '${row.designStatus}' but front matter is '${String(flow.data.designStatus)}'`,
      );
    }
    if (row.implementationStatus !== flow.data.implementationStatus) {
      errors.push(
        `INDEX implementationStatus for '${row.flowId}' is '${row.implementationStatus}' but front matter is '${String(flow.data.implementationStatus)}'`,
      );
    }
  }

  for (const [flowId, flow] of flowsById) {
    if (!indexedIds.has(flowId)) {
      errors.push(`flow '${flowId}' (${flow.file}) is not registered in INDEX.md`);
    }
  }

  // Relative markdown links inside flow bodies + index
  const linkTargets = [
    ...[...flowsById.values()].map((f) => ({
      rel: f.file,
      text: f.body,
      absDir: path.dirname(path.join(flowsDir, f.file)),
    })),
  ];
  if (indexContent) {
    linkTargets.push({
      rel: "INDEX.md",
      text: indexContent,
      absDir: flowsDir,
    });
  }

  for (const target of linkTargets) {
    for (const link of extractMarkdownLinks(target.text)) {
      const href = link.href;
      if (
        href.startsWith("http://") ||
        href.startsWith("https://") ||
        href.startsWith("mailto:") ||
        href.startsWith("#")
      ) {
        continue;
      }
      const clean = href.split("#")[0];
      if (!clean) continue;
      const resolved = clean.startsWith(".cursor/") || clean.startsWith("docs/")
        ? path.resolve(repoRoot, clean)
        : path.resolve(target.absDir, clean);
      if (!fs.existsSync(resolved)) {
        errors.push(`${target.rel}: broken link '${href}'`);
      }
    }
  }

  // Supersede integrity
  for (const [flowId, flow] of flowsById) {
    const { data, file } = flow;
    for (const key of /** @type {const} */ (["supersedes", "supersededBy"])) {
      const ref = data[key];
      if (ref === null || ref === undefined) continue;
      if (typeof ref !== "string" || !ref) {
        errors.push(`${file}: ${key} must be null or a flowId string`);
        continue;
      }
      if (!flowsById.has(ref)) {
        errors.push(`${file}: ${key} references missing flowId '${ref}'`);
      }
    }

    const designStatus = data.designStatus;
    const supersedes = data.supersedes;
    const supersededBy = data.supersededBy;

    if (typeof supersedes === "string" && supersedes === flowId) {
      errors.push(`${file}: supersedes cannot reference itself ('${flowId}')`);
    }

    if (
      typeof supersededBy === "string" &&
      supersededBy &&
      designStatus !== "Superseded"
    ) {
      errors.push(
        `${file}: supersededBy is set but designStatus is '${String(designStatus)}' (expected Superseded)`,
      );
    }

    if (designStatus === "Superseded") {
      if (typeof supersededBy !== "string" || !supersededBy) {
        errors.push(
          `${file}: Superseded flow must have supersededBy set to a flowId`,
        );
      } else if (flowsById.has(supersededBy)) {
        const replacer = flowsById.get(supersededBy);
        const replacerStatus = replacer?.data.designStatus;
        if (
          replacerStatus !== "Approved" &&
          replacerStatus !== "Superseded"
        ) {
          errors.push(
            `${file}: supersededBy '${supersededBy}' must be Approved or Superseded (found '${String(replacerStatus)}')`,
          );
        }
        if (replacer?.data.supersedes !== flowId) {
          errors.push(
            `${file}: supersededBy '${supersededBy}' must declare supersedes: ${flowId}`,
          );
        }
      }
    }

    if (typeof supersedes === "string" && flowsById.has(supersedes)) {
      const older = flowsById.get(supersedes);
      const olderStatus = older?.data.designStatus;
      const olderSupersededBy = older?.data.supersededBy;

      if (
        olderSupersededBy !== null &&
        olderSupersededBy !== undefined &&
        olderSupersededBy !== flowId
      ) {
        errors.push(
          `${file}: supersedes '${supersedes}' but that flow is already superseded by '${String(olderSupersededBy)}'`,
        );
      }

      if (designStatus === "Draft" || designStatus === "Under Review") {
        // Intent only: target must remain the current Approved contract.
        if (olderStatus === "Superseded") {
          errors.push(
            `${file}: ${String(designStatus)} flow must not treat supersedes target '${supersedes}' as Superseded until this flow is Approved`,
          );
        } else if (olderStatus !== "Approved") {
          errors.push(
            `${file}: ${String(designStatus)} flow supersedes '${supersedes}' but that flow designStatus is '${String(olderStatus)}' (expected Approved)`,
          );
        }
      } else if (designStatus === "Approved" || designStatus === "Superseded") {
        // Replacement in effect (or historical): target must be Superseded by this flow.
        if (olderStatus !== "Superseded") {
          errors.push(
            `${file}: supersedes '${supersedes}' but that flow designStatus is '${String(olderStatus)}' (expected Superseded)`,
          );
        }
        if (olderSupersededBy !== flowId) {
          errors.push(
            `${file}: supersedes '${supersedes}' but that flow supersededBy is '${String(olderSupersededBy)}' (expected '${flowId}')`,
          );
        }
      }
    }
  }

  for (const cycleError of findSupersedeCycles(flowsById)) {
    errors.push(cycleError);
  }

  return { errors, flowCount: flowsById.size };
}

function main() {
  const repoRoot =
    process.argv[2] !== undefined
      ? path.resolve(process.argv[2])
      : path.resolve(__dirname, "../..");
  const flowsDir = process.env.BUSINESS_FLOWS_DIR
    ? path.resolve(process.env.BUSINESS_FLOWS_DIR)
    : path.join(repoRoot, "docs", "business-flows");

  const { errors, flowCount } = validateBusinessFlows(flowsDir, { repoRoot });
  if (errors.length > 0) {
    fail("structural validation failed", errors);
  }
  console.log(
    `validate-business-flows: OK (${flowCount} flow(s) in ${flowsDir})`,
  );
}

const isDirectRun = process.argv[1]
  ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;

if (isDirectRun) {
  main();
}
