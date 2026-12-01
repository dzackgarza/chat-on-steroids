# Implementation Plan: Native Primary Workspace

**Branch**: `main` | **Date**: 2026-12-01 | **Spec**: [spec.md](spec.md)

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

The source owners remain authoritative: approved-root resolution before reservation, ordinary
model claim and rules read, existing command receipt store, and actual recorder association.
The bridge gains no arbitrary filesystem or execution route. Source baseline and unrelated dirty
work are preserved. The independent parent coordinator owns builds and installed verification.
The same check passes after design; no exception or additional approval flow is needed.

## Project Structure

`src/main/workstreams.ts` owns reservation and durable correlation; `src/main/bridge.ts` owns
authenticated routes and existing browser presentation; `src/main/rules-gate.ts` owns the
read-only observation of its existing coverage. `README.md` describes the owner integration.
Feature contracts, model and validation procedure are beside this plan.

## Delivery

One integration milestone delivers both user stories. First extend reservation and observation,
then exact presentation, then run the consumer regression and live owner path. The Control Plane
regression is committed at `b510291` and fails because native provisioning is never requested.
The required native workflow artifacts preserve the owner contract; no new audit ledger,
governance validator, lifecycle engine or alternate approval mechanism is introduced.
