----------------------------- MODULE MessageState -----------------------------

ContentTypes == {"system_error", "other"}
FinishTypes == {"interrupted", "max_tokens", "skipped", "stop", "none", "not listed"}

Statuses == {"finished_successfully", "finished_partial_completion",
             "in_progress", "not listed"}

BackendField == [
  contentType |-> "content_type",
  streamErrorCode |-> "A stream event with error_code.",
  waitsForPermission |-> "A tool message that waits for permission; the protocol is a task of T013.",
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
==============================================================================
