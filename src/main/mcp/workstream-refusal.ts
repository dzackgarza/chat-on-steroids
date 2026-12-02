import {
  WORKSTREAM_HANDOFF_IDLE_MS,
  WORKSTREAM_LEASE_MS,
  type WorkstreamSetupResult,
} from "../workstreams.js";

export function workstreamRefusal(
  refusal: Extract<WorkstreamSetupResult, { ok: false }>,
): string {
  switch (refusal.code) {
    case "WORKSTREAM_ALREADY_EXISTS":
      return 'That workstream is already registered. Only if you are assigned that same logical workstream, claim it with action="continue" and the same name; otherwise retain your own identity.';
    case "WORKSTREAM_HELD": {
      const held =
        "WORKSTREAM_HELD: all eligible claim slots of this workstream are held. " +
        "If this chat was already given a workstream_id for it (in a claim result or in the message that started this turn), keep using that id on your calls and do not call this tool again. " +
        `Otherwise do not work on it here; explicit handoff is available after ${WORKSTREAM_HANDOFF_IDLE_MS / 60_000} minutes without an admitted tool call. ` +
        "An already-running tool call still holds the claim. " +
        "The `sleep` named below is this connector's own tool, not a shell command. ";
      const recheckSeconds = Math.min(WORKSTREAM_LEASE_MS / 1000, 20);
      if (refusal.freesAt == null)
        return (
          held +
          `No claim slot is currently available. Call \`sleep\` with seconds=${recheckSeconds}, then call this tool with action="continue" again. Do not end your turn.`
        );
      const seconds = Math.min(
        recheckSeconds,
        Math.max(1, Math.ceil((refusal.freesAt - Date.now()) / 1000) + 1),
      );
      return (
        held +
        `It frees at ${new Date(refusal.freesAt).toISOString()}. Call \`sleep\` with seconds=${seconds}, then call this tool with action="continue" again. ` +
        "If its holder makes another call first, you get this refusal again with a later time; repeat. Do not end your turn."
      );
    }
    case "WORKSTREAM_RETIRED":
      return `Workstream "${refusal.id}" was retired and no longer exists. Re-register it with action="start", workstream="${refusal.id}", path="${refusal.workspace}", then continue your assignment.`;
    case "WORKSTREAM_NOT_FOUND":
      return 'No workstream has that name. Check the name you were given; to create a new one, call this tool with action="start".';
    case "WORKSTREAM_UNAVAILABLE":
      return (
        "WORKSTREAM_UNAVAILABLE: no claim acquired. This workstream is temporarily unavailable. " +
        "Call sleep with seconds=20, then retry the same claim before using tools for this workstream."
      );
  }
}
