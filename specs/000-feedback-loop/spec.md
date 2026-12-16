# Feature Specification: Feedback loop of work on chat-on-steroids

**Feature Branch**: `000-feedback-loop`
**Created**: 2026-12-12
**Status**: Draft
**Input**: The shared constitution defaults require one specification per Spec Kit setup for the feedback loop of work on the repository: what the focused loop runs, its process bound, how each run records its timing, and the triage of a loop that gets slow. The constitution's "Verification" section defines the two tiers; this specification records the commands that carry them.

## Current state (measured at 2717f80)

| Command | What it runs | Bound |
|---|---|---|
| `just test-script FILE [CASE]` | one `scripts/test-*.ts` or `.mjs` file through `ai-test-focus --runner node-script`, or one case through `node --import tsx --test --test-name-pattern` | 60 s (ai-test-focus default; `timeout --kill-after=5s 60s` for a case) |
| pre-commit hook (`.githooks/pre-commit`) | `scripts/verify-public-history.mjs --staged` (privacy gate) | none stated |
| pre-push hook (`.githooks/pre-push`, `just test-push`) | `scripts/verify-public-history.mjs` (privacy gate) | none stated |
| CI (`.github/workflows/ci.yml`, push to main, pull request, manual) | `scripts/check-claim-machine.mjs` on Linux; `bun run verify:ci`: ripgrep fetch, privacy gate, `tsc --noEmit`, `scripts/test-diffstat.ts`, `scripts/test-search.ts` | job `timeout-minutes: 30` |
| `bun run verify:live` | `scripts/live-chatgpt-workstream.mjs --live` | none stated |

`scripts/` holds 48 `test-*` files. `AGENTS.md`, `docs/`, `specs/` and `CONTRIBUTING.md` name 22 of them, mostly with the subsystem whose change calls for them. 26 are named nowhere ([ai#87](https://github.com/dzackgarza/ai/issues/87)). `AGENTS.md` states that there is deliberately no internal unit-test suite.

The find backend has a tier-1 local oracle: `just test-script scripts/test-search.ts` (real pinned ripgrep and filesystem fixtures, including a missing-runtime subprocess). CI runs the same test.

## User Scenarios & Testing

### User Story 1 - Prove one change inside tier 1 (Priority: P1)

An agent changes one subsystem and runs the type check, the privacy gate, the local scripts with an independent oracle for that subsystem and one live check, inside two minutes (constitution, "Verification", tier 1).

**Acceptance Scenarios**:

1. **Given** a change to the rules gate, **When** the agent runs `just test-script scripts/test-rules-gate-symlink.ts` and `just test-script scripts/test-rules-gate-steward.ts`, **Then** each ends inside 60 s or is killed at 60 s, and the agent knows from `AGENTS.md` that these are the gate's local checks.
2. **Given** a change to a subsystem whose scripts no document names, **When** the agent looks up its tier-1 local checks, **Then** this specification names them. *Current state: not met for 26 scripts ([ai#87](https://github.com/dzackgarza/ai/issues/87)).*

### User Story 2 - Hooks stay cheap (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a commit or a push, **When** the hook runs, **Then** it runs the privacy gate and builds, installs and restarts nothing (`AGENTS.md`: installation belongs to the post-publication delivery checkpoint, never to a Git hook).

## Requirements

### Functional Requirements

- **FR-001**: The focused command MUST be `just test-script FILE [CASE]`, bounded at 60 s. *Current state: met.*
- **FR-002**: Tier 1 MUST complete in two minutes and tier 2 in fifteen (constitution). *Current state: no recipe runs a tier as a whole or measures it against these limits.*
- **FR-003**: Each `scripts/test-*` file MUST be listed with the subsystem it proves and its tier. *Current state: not met; 26 of 48 unassigned ([ai#87](https://github.com/dzackgarza/ai/issues/87)).*
- **FR-004**: The hooks MUST run only the privacy gate and checks that build and install nothing. *Current state: met.*
- **FR-005**: CI MUST run on the delivered revision the checks that do not need the live service. *Current state: partly met. CI runs the type check, the privacy gate, the claim-machine check and `test-diffstat.ts` plus `test-search.ts`; which other local-oracle scripts belong there is open ([ai#87](https://github.com/dzackgarza/ai/issues/87)).*
- **FR-006**: Each test run MUST record its timing durably. *Current state: `ai-test-focus` records command, budget, exit and elapsed seconds under `<git-common-dir>/ai-review-ci/test-focus/`, outside Git; a case run by name records nothing. Where records are kept is open ([ai#84](https://github.com/dzackgarza/ai/issues/84)). Constitution VII governs the product's own stage timings, not test runs.*
- **FR-007**: A slow loop is triaged from a table of measured costs before it is optimised (constitution VII).

## Success Criteria

- **SC-001**: Every focused run ends inside 60 s.
- **SC-002**: Every `scripts/test-*` file appears in this specification with a subsystem and a tier.

## Assumptions

- Live checks run against ChatGPT, Chrome and Cloudflare and cannot run in CI (constitution IV); this specification does not move them.
