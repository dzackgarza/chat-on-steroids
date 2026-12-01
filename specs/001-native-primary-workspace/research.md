# Native owner decisions

- Use `resolvePath(getConfig().roots, workspace)` and its virtual result for reservation. This
  preserves the same approved-root and symlink behavior as the model-facing workstream tool.
- Extend `reserveWorkstream`, not `startWorkstream`: reservation must precede browser delivery,
  while the model must still call the normal `continue` operation to acquire its claim.
- Persist request/command references on the existing workstream. `/send/outcome` already owns
  delivery outcome; duplicating that state machine or replaying an uncertain request is unnecessary.
- `/workstreams/resume` unpauses work. A separate `/workstreams/open` validates an exact existing
  association and invokes the existing browser opener without changing lifecycle or sending text.
- Delivery exercises the packaged Electron runtime, including full image decode, rather than
  relying on host Node module loading. The existing smoke test accepts `COS_PACKAGED_ROOT`
  so the test runner can examine the exact built package and report native crash signals.
- The pinned sharp-libvips 1.3.2 packages publish license metadata in package.json and a
  versions manifest without a separate LICENSE file. Packaging verifies those actual files
  and the published third-party notices.
- Read existing rules coverage for the bound conversation; do not add a readiness nonce or an
  alternate admission gate. Readiness also needs the native current claimant and recorder session.
- Explicit saved-conversation association uses the same reservation and normal bootstrap targeted
  to that exact conversation. It cannot replace existing ownership or grant additional roots.
