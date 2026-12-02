# Feature Specification: Native Primary Workspace

**Feature Branch**: `main`

**Created**: 2026-12-01

**Status**: Implemented on `main` (`879fe8dc` through `72ca655c`); live installed acceptance (tasks T008) outstanding.

**Input**: Complete the native ChatGPT primary integration required by Control Plane feature 015,
including its existing shared workspace, normal connector admission and durable recorder identity.

## User Scenarios & Testing

### User Story 1 - Start the shared primary (Priority: P1)

The operator selects ChatGPT as the Control Plane primary. Its native workstream uses the same
approved orchestrator directory as the terminal providers, reads its rules, and exposes the actual
conversation and recorder session through the existing owner.

**Why this priority**: The primary must perform real work in the same workspace as every provider.

**Independent Test**: Run the installed connector and a cold ChatGPT primary, observe the native
workspace, model claim, full rules read, exact conversation and recorder session.

**Acceptance Scenarios**:

1. **Given** an approved existing workspace, **When** a primary is provisioned, **Then** the
   workspace is reserved before a conversation is opened and the model follows the normal claim
   and rules-read flow; autonomous continuation is disabled.
2. **Given** a lost provisioning response, **When** the integration observes the native owner,
   **Then** its original request, command, conversation and session can be recovered without a
   second conversation or prompt.
3. **Given** an unapproved or already held workspace, **When** provisioning is requested,
   **Then** the owner names the refusal without modifying roots or another workstream.

### User Story 2 - Reopen the exact primary (Priority: P1)

The operator returns to an existing primary or explicitly associates a saved legacy conversation.
The owner opens only that conversation and preserves the native workstream and history.

**Why this priority**: Reconnects and provider changes must preserve work and identity.

**Independent Test**: Reopen a saved association, then compare command history and native IDs;
explicitly associate a legacy saved conversation without creating a replacement conversation.

**Acceptance Scenarios**:

1. **Given** an existing native association, **When** its presentation is requested, **Then** only
   the exact associated conversation is opened and no send, claim transfer or unpause occurs.
2. **Given** a saved legacy conversation, **When** the operator explicitly associates it,
   **Then** the owner validates the approved workspace before sending the normal workstream
   bootstrap to that exact conversation.
3. **Given** an explicitly forgotten stopped primary, **When** its exact native owner is asked
   to replace that observed conversation, **Then** the existing replacement lifecycle retains
   the workspace and recorder history and correlates the replacement command without replay.

### Edge Cases

Wrong host, symlink aliases, missing directory, conflicting workstream or conversation, an
unread rules file, a released claim, a missing recorder session, browser driver unavailable,
interrupted delivery, a typed but unverified message, and owner restart retain their actual state.

## Requirements

### Functional Requirements

- **FR-001**: Reserve an exact approved workspace before primary conversation delivery, preserving
  existing root approval and workstream exclusivity.
- **FR-002**: Persist the caller request reference and native command reference in the native
  workstream so an uncertain reply can be observed without replay.
- **FR-003**: Preserve normal model claims and rules admission; expose their existing facts with
  the actual host, canonical workspace, conversation and recorder session for readiness.
- **FR-004**: Present an existing exact conversation without sending, changing its claim,
  changing its history, or changing its continuation state.
- **FR-005**: Allow explicit association of a saved conversation to an approved native workspace;
  reject conflicting existing ownership and never create a replacement implicitly.
- **FR-006**: Preserve existing workstream operations and capability boundaries. Primary
  provisioning disables autonomous continuation, explicitly designates the existing orchestrator
  role through its owner, and grants no new filesystem authority.
- **FR-007**: Explicit replacement uses the existing owner lifecycle with exact conversation
  and activity preconditions, current approved workspace, and durable request correlation.
  An unchanged retry observes the same replacement; no automatic replacement is introduced.

### Key Entities

- Native workstream: the existing logical owner, workspace, claim, conversation and recorder.
- Provisioning reference: caller request plus the owner command, retained on the workstream.
- Orientation observation: existing claim and full rules coverage, observed without mutation.

## Success Criteria

### Measurable Outcomes

- **SC-001**: A live primary uses the exact orchestrator directory, reads its rules, and has a
  recorder session distinct from its conversation identifier without a confirmation handshake.
- **SC-002**: Losing the response and reconnecting creates exactly one workstream and one
  provisioning prompt, with the same conversation and recorder session.
- **SC-003**: Every invalid workspace, host or association leaves approval and existing claims
  unchanged; no refused case becomes ready.
- **SC-004**: Reopening an associated conversation creates zero extra prompts or workstreams.

## Assumptions

The service host already has an approved orchestrator directory and the installed connector,
extension and browser driver. Control Plane owns its primary selection and presentation; this
repository owns the native integration. The authoritative parent requirements are
`../control-plane/specs/015-switch-primary-orchestrator/spec.md` and its T030 owner extension.
