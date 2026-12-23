# Keep recovery, limits and recording independent of display text

Apply the [specification](spec.md) and [issue 6](https://github.com/dzackgarza/chat-on-steroids/issues/6) to the Rust 2024 service. Use the [data model](data-model.md), [caller contract](contracts/evidence.md) and [existing authorities](research.md). The observable result is that a caller can identify what happened to its request after a restart. A failure leaves unrelated work available, and a permitted result does not expose private values through another channel.

## Delivery boundaries

1. **Account admission.** Extend the profile's SQLite request budget in `service/src/chat/budget.rs` and its actual admission sites in `send.rs` and `send/delivery.rs`. Restore and validate the FR-06 values before admitting the first send. Classify each observation with the evidence table of FR-06. Add the limit check to the same budget as its own request class. Retain the provider evidence and calculation separately. Check SC-01 at the service boundary, including an independent local command and the first decision after restart.
2. **Delivery and recovery.** Use the direct sender and the existing worker invocation in `service/src/chat/send/`. Include isolated preparation with its typed stage and cause, and the private outcome reader. Store each confirmed failure as a row with its attempt identity. Enforce FR-03 on the actual attempt and current claim. Verify SC-02 and the preparation and dispatch cases of SC-04 with the caller and the provider's matching observation. Keep the execution controls in Feature 011.
3. **Results and recording.** Construct the permitted recording at the action owner. Check the Core dispatcher, terminal completion and `GET /diagnostics` against FR-02. An action with no rule gives a record without content. Verify SC-03 at publication and after SQL commit with Feature 010's broker and sink. Keep private return values out of shared diagnostics.
4. **Installed callers.** Complete the retirement cases of SC-04 at Feature 012's caller cutover. Inspect the installed Linux service, extension, bridge and scheduler for the title tests and the closer of execution tabs. Require the real protection check for any independent resource closer that remains. No execution tab is needed to prove preparation.
5. **Windows clipboard.** Give the clipboard actions their record and verify the clipboard case of SC-03 with the actual caller. This unit needs the Windows Desktop tools of the Rust service. The directory `service/src/computer` is absent and no unit makes it, so that unit must exist first.

## Verification and constitution

Use the [focused checks and external evidence](quickstart.md). Each unit includes its caller, persistence changes and evidence at the same checkpoint. The workflow owns compilation, test-commit and test-push. Preserve all existing feature checks. Run TLC through `just machine` on each affected model before changing the modeled behavior. Use the installed Linux service for units 1 to 4 and a Windows desktop for the clipboard unit. [#7](https://github.com/dzackgarza/chat-on-steroids/issues/7) owns the checks of the native Core and the packaged clients on each host.

Constitution I–III keep control with the caller and give dispatch evidence priority over presentation. IV–V require the actual caller and an understandable result. VI–VIII preserve the service's resource ownership, durable receipts and existing libraries. Preflight and design use the same authority for each decision. No new service, scheduler or history dependency on the send path is needed.

Performance goals and scale targets are not stated by the request. The existing limits, clocks, output bounds and acceptance conditions remain in force.
