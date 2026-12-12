# Check execution controls

Use `just test-execution` for the isolated service case on Linux. The selector uses prepared Rust dependencies and disposable profiles. Check owner denials, independent actions, receipt contents, restart and actual file effects. No account requests are needed for this case.

For the installed checks, select two authorized executions and follow [the scenarios](spec.md). Record observed actions on each host independently. Keep provider observations private. Verify no extra reads for known mappings and collect actual request counts. Check each resource release condition. Use the [deployment owner](https://github.com/dzackgarza/chat-on-steroids/issues/10) for live connector changes.

## Live selectors and load

US1 and US2 use the independent_executions process case with zero upstream requests. Repeat the control, role reversal, restart, denial and stale-target cases on native release hosts. US3 uses the Rack user crontab's no-argument invocation and the explicit selections via `just test-watchdog` in T002. The isolated check sends zero upstream requests. Inspect the current scheduled invocation and records passively. For live recovery use one interrupted disposable invocation and one recovery send, with no speculative retries.

US4 uses the deployed Core workstream operation from one fresh ChatGPT conversation on each host. For the smallest live check, send one turn per host requesting one workspace read. For the matrix, use the same two conversations for one further turn each after rename and for one each after replacement and restart. Six sends total including the initial pair. Include the retained Windows desktop call in the Windows turn. Observe attributed effects and results independently. Reuse captured requests for missing, malformed, delayed and conflicting evidence cases. Add zero history reads for known links. Record any provider-driven traffic separately.
