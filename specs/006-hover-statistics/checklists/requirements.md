# Specification Quality Checklist: Statistics on hover

**Created**: 2026-12-05 | **Feature**: [spec.md](../spec.md)

## Content Quality

- [x] Each requirement states a behaviour that the owner or a test can see.
- [x] The tokenizer and the card reference are named, with sources at fixed revisions (research.md).
- [x] All mandatory sections are complete.

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] marker remains; each decision is labelled (Decisions).
- [x] Requirements are testable: each value has an independent oracle (SC-001 to SC-004: `tiktoken` for the encoding, the thread data for the counts).
- [x] Success criteria are measurable and give no number that the request does not give.
- [x] Acceptance scenarios cover a held body, a body not held, a partial body, a new reply, and no request on hover.
- [x] Edge cases are identified.
- [x] Scope is bounded: the rows that show one chat or one project (FR-001).
- [x] Dependencies: the replica of feature 003, `gpt-tokenizer`.

## Feature Readiness

- [x] Each functional requirement has an acceptance scenario or a success criterion (FR-001, FR-007: US1 scenarios 1 to 3; FR-002 to FR-004: SC-001, SC-004; FR-005, FR-009: US1 scenarios 4 and 5; FR-006, FR-008: US2).
- [x] The card, its arrangement and each state are stated (FR-007, FR-008).
