# Independent execution control

[GitHub #5](https://github.com/dzackgarza/chat-on-steroids/issues/5) owns control by execution identity in the [Rust service](../009-rust-service/spec.md). An external caller selects the work. One operator can supervise two machines from the same account. Closing the frontend leaves the service in control of admitted work.

## User scenarios and acceptance

### US1. Control one execution (P1)

The operator reads the authenticated workstream list. Each entry gives the execution reference, current claim generation, name, workspace, release and control status, configured limits, effective permissions and receipt identifiers. An empty list means that there are no executions. A failed lookup reports an error. Select the entry named `orchestrator` by its reference and generation. Pause it, restart the service and read the list again. The pause remains visible. An unrelated execution can run a command, complete and continue. Reverse the roles and repeat with the same results.

- FR-01. The existing owner operations use the local bearer. A mutation targets exactly one reference and generation. Reject a missing target, wrong host, stale generation or unauthorized caller without affecting any execution. Return the selected entry after durable acceptance. On a lost reply the caller can inspect the list. Repetition cannot launch work.
- FR-02. Pause bars new tool effects, terminal input, recovery, continuation and replacement. Admitted processes may finish. Stop also requests interruption of outstanding work for that execution. Report interruption only with evidence of termination. Pending or unknown results remain distinguishable. The current claimant can still inspect its receipts. Resume permits authorized work and leaves the prior results intact. It neither starts a command nor replays a message. A restart preserves the control decision.

### US2. Configure access before dispatch (P1)

The operator reserves an execution by starting its claim in the approved workspace. Before giving the worker the private claim, the operator restricts command use on that execution. A file read succeeds and a shell write fails without creating a file. The peer can still write. Changing the service permission affects both workers immediately. A stale tool list cannot authorize the write.

- FR-03. Default to the existing service capabilities. The owner can restrict each execution using the same capability names. Replace its complete set of restrictions on an explicit update. Effective access is the intersection with live service permissions, read-only mode, platform and approved roots. The worker cannot change its own limits. Preserve these choices across restart and claim rotation. Apply them to direct and nested calls.
- FR-04. The execution reference identifies one execution on one service. Keep it stable through an authorized handoff. Each claim has a distinct generation and private token. Preserve the [registration and receipt rules](../010-recording/spec.md). A lost registration response can recover only its original current claim. A former holder cannot control a successor or collect its results. Control status and recording never expose a token. No privileges follow from a name or role.

### US3. Supervise selected work (P1)

The external workflow selects the execution IDs to inspect. Only those targets are eligible for watchdog action. The name `orchestrator` receives the same treatment as any other. With no selected execution the watchdog cannot intervene. Preserve explicitly configured schedule checks and the existing requirement for independent recovery evidence. A paused, stopped or completed execution stays out of recovery. Exercise the actual caller configuration as well as the selector.

- FR-05. The application has no fleet, broker permissions or coordination role. External workflows authorize and coordinate individual launches, pauses, stops and recoveries. Move surviving consumers before retiring their old paths together with [#11](https://github.com/dzackgarza/chat-on-steroids/issues/11). Verify the installed service, watchdog and caller paths.

### US4. Attribute calls across machines (P1)

Use [the identity cases in the issue discussion](https://github.com/dzackgarza/chat-on-steroids/issues/5) on two independently authorized hosts or surfaces of one account. Rename a connector. Invoke concurrent calls in different chats, including one opened elsewhere. Delay observation, replace a claimant and restart or redeploy. Verify the resource acted upon, which execution owns its result and the actual recorded turn.

- FR-06. Associate profile, machine, connector installation, surface, account, principal, execution, claim generation, conversation, turn and request only from independently verified evidence. Retain the source of each association. Opaque principals stay scoped to the verified transport context. A principal alone cannot identify a conversation. Untrusted, missing, ambiguous or conflicting metadata cannot grant authority. Keep unattributed records distinct. Refuse sensitive actions without sufficient proof and preserve original results for their authorized claimant.
- FR-07. Use direct request and stream evidence and authorized cached records. Verify no additional history reads for established identities. Compare conflicting app sightings, renamed and obsolete labels, malformed IDs, ambiguous headers and the reported UUID difference against real evidence. Never grant access through approximate matching. Where an independently authorized desktop or browser surface survives, bind each operation and response to its specific instance. Verify expiry during admission and reject late responses and replaced handles. Exercise Windows desktop on Windows.

## Resources and supported platforms

Verify Core control, permissions and restart on Linux, macOS and Windows. Verify Desktop on Windows only. Use the [service budgets](../009-rust-service/spec.md#resources-and-platform-evidence) and [recording lifetime](../010-recording/spec.md#resources-and-proof). Control and attribution consume no browser tabs, leases, extra history reads or sends. Keep one durable control record per execution until retirement. Release temporary request state at dispatch completion. Release claim-specific live bindings on release or replacement and invalidate revoked account and installation bindings. Preserve the evidence needed to fence earlier claimants.

Bound any cache to the existing [5,000 connector bindings](https://github.com/dzackgarza/chat-on-steroids/blob/76699670f3a37116ede401c7f180a4336bc07a6a/src/main/session/connector-session.ts#L51-L77) and [50,000 request associations](https://github.com/dzackgarza/chat-on-steroids/blob/76699670f3a37116ede401c7f180a4336bc07a6a/src/main/session/correlation.ts#L18-L49) per service. Evict oldest entries at capacity. An evicted association is unknown until proven again. Durable observations follow the associated recording's deletion and retention policy. Verify the limits and release of live and cached evidence after eviction, revocation, replacement and retirement. Check that historical evidence cannot authorize a fresh action.

## Rationale and scope

A global pause would also stop the peer. A role registry would make permissions depend on outside coordination. A digest of the name alone collides across hosts. Distinguish occurrences as [Kubernetes object IDs](https://kubernetes.io/docs/concepts/overview/working-with-objects/names/#uids) do. As in [CronJob suspension](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/#schedule-suspension), pause affects new admissions. Keep [targeted cancellation](https://docs.github.com/en/rest/actions/workflow-runs#cancel-a-workflow-run) separate. Use [job-specific permissions](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idpermissions) within the operator's existing limits. This extends the headless service and its owner interface. It requires no new screen, approval exchange or permanent browser. Local process evidence covers local control. Account attribution requires live calls on the intended installations.
