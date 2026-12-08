---
name: bf
description: >-
  Runs Business Flow lifecycle for complex Use Cases: INDEX and Approved Flow
  lookup at production-design start, conflict checks when extending features that
  use Approved Flows, draft/update after production and required tests, AI
  semantic review, allowed document AUTO_FIX, and feature-branch merge gate
  readiness reporting. Use when starting complex Use Case production design;
  extending work that depends on an Approved Business Flow; documenting after
  production and required tests pass; performing Business Flow semantic review;
  reviewing merge gate readiness for Business Flow work; or when the user asks
  for bf, /bf, Business Flow docs, documentation governance, semantic review, or
  merge gate checks. Do not use for simple CRUD or independent simple queries.
---

# bf — Business Flow Lifecycle

## A. Authority

- Policy source of truth: `.cursor/rules/documentation-governance.mdc`
- This Skill executes procedures only. It does not redefine policy, authority, or status tables.
- On conflict, Documentation Governance wins.
- Skill use never replaces Human Approval, Approved/Verified promotion, or Merge Gate acceptance.

## B. Mode

Choose one from the user request and current work state:

| Mode | When |
|---|---|
| `design` | Complex Use Case production design is starting |
| `work` | Implementing against approved designs; track Approved Flow drift |
| `post` | Production done and Required Tests confirmable |
| `gate` | Feature-branch final review / merge readiness |
| `full` | Explicit `/bf full` or broad docs request spanning phases |

Primary invocations: `/bf post`, `/bf gate`.

If unclear, ask once which mode applies; default to the narrowest fitting mode.

## C. Discovery

Read in this order. Do not invent missing artifacts.

1. `.cursor/rules/documentation-governance.mdc`
2. `docs/business-flows/INDEX.md`
3. Matching **Approved** Flow documents only (as current contract)
4. `docs/business-flows/TEMPLATE.md` (when writing)
5. Related Cursor Rules (`test-architecture`, domain/auth, etc.)
6. Approved Production / Test Scope / Test Architecture designs **if present**
7. Actual Production code
8. Required Tests and Test Intent

Unreachable approval evidence is treated as absent.

## D. design

1. Decide complexity using Governance §2.4. Simple CRUD / independent simple query → stop; no Flow work.
2. Search INDEX for Domain / Use Case matches.
3. Read related **Approved** Flows. Ignore Draft / Under Review as contracts. Do not use Superseded as current.
4. Read related Rules.
5. Report conflicts between planned design and Approved Flow / Rules.
6. Never create or promote a new Flow to `Approved` before implementation.

## E. work

1. Implement from approved Production / Test Design, not from inventing Flow contracts.
2. Track differences vs existing Approved Flow.
3. If policy change is needed: stop implementation changes that depend on it; request user approval (Governance §4).
4. Do not quietly edit Flow docs to justify design drift.

## F. post

Run only when Governance §2.4 applies.

1. Confirm Required Test results (commands run or user-provided pass evidence with scope).
2. Analyze Production code paths for the Use Case.
3. Analyze Test Intent and what Required Tests actually protect.
4. Create a new Flow **Draft** or update an existing non-Superseded Flow per Governance §2.5.
5. Register / sync the Flow in INDEX (Draft allowed).
6. Run Structural Validation (§H).
7. Run AI Semantic Review per Governance §6 (§I).
8. Classify findings: `AUTO_FIX` / `NEEDS_HUMAN` / `FORBIDDEN` (Governance §7).
9. Apply allowed AUTO_FIX only (§J).
10. Record Diff and Policy Change Log rows (`정책 변경: 없음` for AUTO_FIX).
11. Re-run Structural + Semantic validation.
12. Prepare Under Review submission (do not self-approve).
13. Emit Final Report (§M).

If Required Test results cannot be confirmed, do not treat them as Verified evidence and do not proceed as if verification passed.

## G. gate

1. Decide whether Business Flow is required (Governance §2.4 / §8).
2. Check Design Status and Implementation Status against Merge Gate requirements.
3. Confirm Structural and Semantic outcomes (re-run Structural if Flow docs exist and were not just validated).
4. Report unresolved policy and verification items.
5. Report merge readiness only.

Do **not** run Git stage / commit / push / merge.

## H. Structural Validation

Execute for real:

```bash
pnpm run docs:validate-business-flows
```

- Record exit status and output in the report.
- Do not substitute a manual checklist for the validator.
- Do not guess PASS/FAIL.

## I. Semantic Review

Follow Governance §6 exactly. For each finding record:

- Finding ID
- `PASS` / `FAIL` / `NEEDS_HUMAN`
- Evidence file paths
- Concrete code / document / test citations
- Whether correction is allowed (`AUTO_FIX` / `NEEDS_HUMAN` / `FORBIDDEN`)

No evidence → not `PASS`.

## J. Document Correction

Follow Governance §7.

- Auto-edit only `AUTO_FIX`
- Max **2** correction cycles
- Diff after every edit
- Structural + Semantic re-validation after edits
- Policy changes require user approval
- Never edit Superseded Flows, TEMPLATE, Rules, Validator, or Production code for doc alignment
- Never set Design Status to `Approved` or Implementation Status to `Verified`

## K. Status Management

| Action | Allowed? |
|---|---|
| Write / update Draft | Yes |
| Set `implementationStatus: Implemented` when Production evidence is confirmed | Yes |
| Move to Under Review (submission for human review) | Yes, as review-ready state |
| Set Design Status `Approved` | User approval only |
| Set Implementation Status `Verified` | All Verified evidence + user approval |
| Edit Superseded directly | Forbidden |
| Sync INDEX for Draft registration / status alignment | Yes |
| Change Approved → Superseded (or reverse) without user approval | No |

## L. Hard Stops

Stop at the appropriate step when:

- Required Tests failed or results unconfirmed (for `post` / Verified path)
- Design approval evidence is missing
- Production code conflicts with an Approved Flow (report; do not silently change code or policy)
- New Business Policy decision is required
- Structural Validation fails
- Semantic `FAIL` or residual `NEEDS_HUMAN` blocks completion claims
- AUTO_FIX re-validation fails
- Correction would exceed 2 cycles

Never upgrade failures to PASS or skip validation.

## M. Final Report

Always report:

1. Mode
2. Related Flow(s)
3. Production / Test evidence used
4. Files written or modified
5. Structural Validation result
6. Semantic Review result
7. AUTO_FIX result
8. `NEEDS_HUMAN` items
9. Design Status
10. Implementation Status
11. Merge Gate assessment
12. Remaining issues

## Manual invocation

- `/bf post`
- `/bf gate`
- `/bf design` | `/bf work` | `/bf full`
- Optional: flowId, Use Case / Domain keywords

Same authority and hard stops as auto-discovery.
