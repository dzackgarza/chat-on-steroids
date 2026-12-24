import { workstreamClaimTokenSuffix, workstreamExecutionReference } from "../workstreams.js";

export function claimInstruction(workstream: string): string {
  return `Before using any other Core/Desktop connector tool, call the Core workstream tool with action="continue" ` +
    `and workstream="${workstreamExecutionReference(workstream)}"${workstreamClaimTokenSuffix(workstream)}. Then use that returned workstream_id ` +
    `for all ordinary connector calls.`;
}
