----------------------------- MODULE MessageState -----------------------------

ContentTypes == {"system_error", "other"}
FinishTypes == {"interrupted", "max_tokens", "skipped", "stop", "none", "not listed"}

Statuses == {"finished_successfully", "finished_partial_completion",
             "in_progress", "not listed"}

BackendField == [
  contentType |-> "content_type",
  streamErrorCode |-> "A stream event with error_code.",
  waitsForPermission |-> "An unmet permission requirement. Report the denial to the caller.",
  finishType |-> "finish_details.type; none is a message with no finish_details. ARCHIVE: stored messages have the value skipped; the display names the value and gives it no meaning (T013).",
  status |-> "status. The value of end_turn changes no branch.",
  replyInRecovery |-> "The message is the reply of a send operation in recovery (SendOperation)."]

Messages == [
  contentType : ContentTypes,
  streamErrorCode : BOOLEAN,
  waitsForPermission : BOOLEAN,
  finishType : FinishTypes,
  status : Statuses,
  replyInRecovery : BOOLEAN]

MessageStates == {
  "incomplete (error) with the code and text",
  "requires-action",
  "incomplete (cancelled)",
  "incomplete (length)",
  "incomplete (other): skipped",
  "complete",
  "incomplete (other)",
  "running",
  "incomplete (other): stored as in progress",
  "unknown (value)"}

State(m) ==
  IF m.contentType = "system_error" \/ m.streamErrorCode
    THEN "incomplete (error) with the code and text"
  ELSE IF m.waitsForPermission THEN "requires-action"
  ELSE IF m.finishType = "not listed" \/ m.status = "not listed" THEN "unknown (value)"
  ELSE IF m.finishType = "interrupted" THEN "incomplete (cancelled)"
  ELSE IF m.finishType = "max_tokens" THEN "incomplete (length)"
  ELSE IF m.finishType = "skipped" THEN "incomplete (other): skipped"
  ELSE IF m.finishType = "stop" THEN "complete"
  ELSE IF m.status = "finished_successfully" /\ m.finishType = "none" THEN "complete"
  ELSE IF m.status = "finished_partial_completion" THEN "incomplete (other)"
  ELSE IF m.status = "in_progress" /\ m.replyInRecovery THEN "running"
  ELSE IF m.status = "in_progress" THEN "incomplete (other): stored as in progress"
  ELSE "unknown (value)"

ASSUME DOMAIN BackendField = {"contentType", "streamErrorCode", "waitsForPermission",
                              "finishType", "status", "replyInRecovery"}

ASSUME \A m \in Messages : State(m) \in MessageStates

ASSUME \A m \in Messages : State(m) = "running" => m.status = "in_progress" /\ m.replyInRecovery

ASSUME \A m \in Messages :
  State(m) = "unknown (value)" =>
    m.status = "not listed" \/ m.finishType = "not listed"

ASSUME \A s \in MessageStates : \E m \in Messages : State(m) = s

Sources == {"no terminal evidence", "message_stream_complete", "stored terminal record"}
Conflicts == {"prior turn", "other branch", "different message"}
Candidates == Conflicts \cup {"missing", "commentary", "tool", "matching final assistant"}
Markers == {"bare marker", "marker with attributes", "multiple markers"}
Prose == {"text", "text containing marker", "deferral"}
Contents == Markers \cup Prose \cup {"empty", "unsupported"}

VARIABLE observation

Init ==
  observation \in [source : Sources, candidate : Candidates, canonical : Contents,
                   authorizedResolution : BOOLEAN]

Spec == Init /\ [][UNCHANGED observation]_observation

Result(o) ==
  LET final == o.candidate = "matching final assistant"
      terminal == o.source # "no terminal evidence"
      representation ==
        IF ~final THEN "missing final record"
        ELSE IF o.canonical \in Prose THEN "text"
        ELSE IF o.canonical \in Markers THEN
          IF o.authorizedResolution THEN "resolved annotation" ELSE "marker only"
        ELSE o.canonical
  IN [terminal |-> terminal,
      finalRecord |-> final,
      canonical |-> IF final THEN o.canonical ELSE "absent",
      conflict |-> o.candidate \in Conflicts,
      answer |-> terminal /\ representation \in {"text", "resolved annotation"},
      diagnostic |-> IF representation \in {"text", "resolved annotation"}
                       THEN "none" ELSE representation]

FinalEvidence ==
  LET o == observation
      r == Result(o)
  IN /\ r.terminal <=> o.source \in {"message_stream_complete", "stored terminal record"}
     /\ r.answer => r.terminal /\ r.finalRecord
     /\ o.candidate \in Conflicts => r.conflict /\ ~r.answer
     /\ o.candidate # "matching final assistant" =>
          ~r.finalRecord /\ r.diagnostic = "missing final record"
     /\ r.finalRecord => r.canonical = o.canonical

Representation ==
  LET o == observation
      r == Result(o)
  IN r.finalRecord /\ r.terminal =>
       /\ o.canonical \in Prose => r.answer
       /\ o.canonical \in Markers =>
            /\ r.answer = o.authorizedResolution
            /\ ~r.answer => r.diagnostic = "marker only"
       /\ o.canonical \in {"empty", "unsupported"} =>
            ~r.answer /\ r.diagnostic = o.canonical

ASSUME \A m \in Messages :
  /\ m.streamErrorCode => State(m) = "incomplete (error) with the code and text"
  /\ State(m) = "incomplete (length)" => m.finishType = "max_tokens"
  /\ State(m) = "incomplete (cancelled)" => m.finishType = "interrupted"
==============================================================================
