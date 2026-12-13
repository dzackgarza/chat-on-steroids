# Execution identity

Parse requests into the existing workstream actions and tool-specific arguments. An execution reference names the execution. Its secret claim grants mutation rights. A terminal session ID identifies a command only within its admitted execution. A request ID correlates the original call when available. None of these substitutes for a claim.

A local transaction fences claim changes and records admission before effects. A completed receipt includes output and the process result. Interrupted or unresolved work has no invented exit status. Preserve committed receipts after restart. The recorder and account replica have separate identities. Command admission never traverses either history.

## Workspace identity

Keep the claim's logical directory on the selected host across restart and
handoff. An approved folder has a unique display name and an owner-selected
native location. Renaming the folder in the client changes only its display
name.

Older claims can contain only the resolved directory. At upgrade, recover
the logical spelling from an unambiguous successful MCP `workstream` start
event for the same execution reference and originating claim. Its `args.path`
identifies the requested location. It grants no authority. Keep the stored
directory if evidence is absent or conflicting. Never guess an alias.
Persist the recovered path with the existing execution in local control
storage. Command admission remains independent of recording availability.

Parse each tool path as virtual, native or relative to the claimed directory.
Mapping a spelling to a logical location grants no access. Resolve the current
target against the live grants on that host. For file operations use an open
approved directory and a path relative to it. Creation needs an authorized
parent even when the leaf is absent. For rename, authorize both parents.
Distinguish an invalid spelling, denial, missing entry and unavailable folder.
Keep host paths out of public errors. Close handles when the operation ends.
