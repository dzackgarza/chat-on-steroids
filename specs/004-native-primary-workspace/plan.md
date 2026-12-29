# Implementation Plan: Native Primary Workspace

**Branch**: `main` | **Date**: 2026-12-01 | **Spec**: [spec.md](spec.md)

## Outcomes and acceptance

The [task list](tasks.md) gives the work and inspection for each result. The [original checklist](https://github.com/dzackgarza/chat-on-steroids/blob/83734a36024f9a058dae47e9615a960948220f16/specs/004-native-primary-workspace/tasks.md) retains the dated checks and original order. Keep the applicable live evidence with the task it proves.

The [contract](contracts/workstreams.md) applies to both start and reopen. Commits `879fe8dc` through `72ca655c` establish the local work. T008 still requires the package smoke, installation, Control Plane consumer and SC-001–004 live checks.

## Summary

Extend the existing native workstream owner with approved workspace reservation, durable caller
request correlation, read-only native admission facts, and exact conversation presentation.
Control Plane consumes these facts instead of its former nonce confirmation flow.

## Technical Context

TypeScript/Electron, existing Zod row schema and durable workstream store; existing loopback
bridge authorization, sandbox resolver, rules coverage and browser opening function. The native
Linux host identity is `/etc/machine-id`; other hosts expose no Linux machine identity. Existing
Control Plane Chromium end-to-end tests cover its adapter behavior; installed connector and
extension evidence prove real model admission. No new service, database, timer or claim system.

## Constitution Check

Checked against constitution 2.1.0. Principle VIII: the source owners remain authoritative:
approved-root resolution before reservation, ordinary model claim and rules read, existing
command receipt store, and actual recorder association. The bridge gains no arbitrary
filesystem or execution route. Principle III: workspace, ownership and conversation refusals
are named results with no side effect. Principle IV: the local owner scripts use real durable
state and real directories; live ChatGPT admission and recorder provenance are accepted only by
the installed live check (tasks T008). Source baseline and unrelated dirty work are preserved.
The independent parent coordinator owns builds and installed verification. No exception or
additional approval flow is needed.

## Project Structure

`src/main/workstreams.ts` owns reservation and durable correlation; `src/main/bridge.ts` owns
authenticated routes and existing browser presentation; `src/main/rules-gate.ts` owns the
read-only observation of its existing coverage. `src/main/session/store.ts` and
`src/main/session/recorder.ts` keep the native conversation ID on recorded events.
`electron-builder.yml`, `package.json`, `bun.lock`, `scripts/packaging-targets.mjs`,
`scripts/prepare-packaging-native.mjs` and `scripts/smoke-packaged-runtime.mjs` make the installed package run the image decoder on Linux.
`README.md` describes the owner integration. Feature contracts, model and validation procedure
are beside this plan.

## Delivery

One integration milestone delivers both user stories. First extend reservation and observation,
then exact presentation, then run the consumer regression and live owner path. The Control Plane
regression is committed at `b510291` and fails because native provisioning is never requested.
Installation also needs the recorder identity repair and a packaged runtime that does not crash
on Linux; both have their own red commit before repair ([tasks.md](tasks.md) T009, T010).
The required native workflow artifacts preserve the owner contract; no new audit ledger,
governance validator, lifecycle engine or alternate approval mechanism is introduced.
