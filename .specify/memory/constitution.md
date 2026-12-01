# Chat on Steroids Constitution

## Core Principles

### I. Existing owner boundaries

The connector MUST retain ownership of workstream claims, approved roots, native conversation
association, rules-read coverage, command receipts, and session recording. Integrations MUST use
these owners and MUST NOT infer permission from a browser conversation identifier.

### II. Preserve capability and authority

Changes MUST preserve the model-facing capabilities, live workstream ownership, approved roots,
and existing user work. The authenticated browser bridge MUST NOT expose general filesystem or
terminal execution. The rules in `AGENTS.md` remain authoritative.

### III. Complete intended behavior

Implementation MUST satisfy the authorized feature and its acceptance scenarios. A local stand-in
MUST NOT be presented as proof of live ChatGPT, browser extension, or recorder correctness.

### IV. Reuse native mechanisms

Workstreams MUST retain their existing durable identities and recorder history. Integrations MUST
reuse owner reservation, normal model claim, rules admission, browser opening, and delivery
receipts; they MUST NOT create another claim system or widen roots implicitly.

### V. Verified delivery

Changes MUST follow the native owner workflow through implementation, required validation,
independent review, and installation. Reported behavioral defects MUST have an observed failing
regression before their corresponding repair; live behavior MUST have live evidence.

## Implementation Constraints

The existing TypeScript/Electron service, Zod schemas, durable state and approved-root resolver
remain the implementation owners. Source changes MUST preserve existing dirty work. Repository
`AGENTS.md` governs code conventions and the installed runtime validation path.

## Development Workflow

Use Spec Kit artifacts for requirements, design, tasks, and evidence. The coordinating integration
run owns artifact builds, test scheduling, commits, installation, and final verification. Do not
operate unrelated live workstreams or take over their claims.

## Governance

This initial constitution records the existing repository and shared AGENTS rules without changing
their authority. Amendments require an authorized requirement, preserved behavior, reviewed
evidence, and a semantic version increment. Feature plans and changes MUST be checked against
these principles and the full governing AGENTS files.

**Version**: 1.0.0 | **Ratified**: 2026-12-01 | **Last Amended**: 2026-12-01
