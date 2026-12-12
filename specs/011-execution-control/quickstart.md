# Check execution controls

Use `just test-execution` for the isolated service case on Linux. The selector uses prepared Rust dependencies and disposable profiles. Check owner denials, independent actions, receipt contents, restart and actual file effects. No account requests are needed for this case.

For the installed checks, select two authorized executions and follow [the scenarios](spec.md). Record observed actions on each host independently. Keep provider observations private. Verify no extra reads for known mappings and collect actual request counts. Check each resource release condition. Use the [deployment owner](https://github.com/dzackgarza/chat-on-steroids/issues/10) for live connector changes.
