# Implementation Plan: Private browser chat

**Branch**: main | **Date**: 2026-11-28 | **Spec**: [spec.md](spec.md)

## Summary

Add an opt-in private web surface to Chat On Steroids on rack. A local owner-only Unix socket serves a static HTML/CSS/JS application; SSH forwards that socket to the owner's browser. The service uses the existing authenticated reader and the existing local send/outcome bridge. It is separately startable, avoiding disruption to active workers.

## Technical Context

Node/TypeScript with the installed tsx runtime, native HTTP and existing Zod/CDP integration. Browser-native HTML/CSS/JS, no dependencies. No persistent conversation data. Linux rack, ordinary modern browser. A single serialized authenticated reader, released after the request group; cheap state checks while visible and expensive history reads only on selection, explicit refresh or a changed record, with a minimum interval and upstream backoff. No polling other chats. One local send command per explicit submit, no retries. The existing bridge caps trimmed text at 4000 UTF-16 characters.

## Constitution Check

I: No fleet/model policy change. II: Server history is authoritative; bridge receipt is reported as such, not as transcript evidence. III: typed read and delivery outcomes, unknown outcome does not send again. IV: live check through same HTTP/UI surface, server record as oracle. V: actionable errors. VI: serialized reader requests; close its tab, no browser lifetime leak, shared account history limits respected. VII: existing bridge owns durable send transitions; no new worker or conversation ledger.

## Project Structure

- `src/main/scheduled/reader.ts`: narrow semantic read projections using the existing authenticated reader and history budget handling.
- `src/main/browser-chat/server.ts`: private owner-only listener, allowlisted routes, local bridge adapter; credentials stay server-side.
- `extension/browser-chat/{index.html,app.js,style.css}`: accessible client, pagination, current selection and receipt handling.
- `scripts/live-browser-chat.mts`: real entry-point acceptance and negative requests.
- `specs/003-browser-chat/`: workflow artifacts and quickstart.

## Phase 0 / Phase 1

See research, data model, contract and quickstart. No new permission, external listener or storage. Distinct sidecar keeps the live daemon running; its reader uses one transient authenticated page at a time and never drives a composer. A single existing app send path owns tab creation and message delivery.
