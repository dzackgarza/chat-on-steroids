----------------------------- MODULE MessageState -----------------------------
\* The state of a stored message of a body read, from the fields that
\* docs/chatgpt-backend-api.md records (message, message metadata). The state
\* names are those of the assistant-ui message status. A message of a live
\* local stream is "running"; SendOperation.tla gives the state of the reply
\* of a send operation after its stream.

MessageTypes == {"timeout_interrupt", "system_error_interrupt", "other"}
ContentTypes == {"system_error", "other"}
FinishTypes == {"interrupted", "max_tokens", "skipped", "stop", "none", "not listed"}

\* "archive sample" stands for the status values of the wider archive sample
\* that task T013 has not mapped: completed, success, requested, done,
\* resolved, pending, running, finished.
Statuses == {"finished_successfully", "finished_partial_completion",
             "in_progress", "archive sample", "not listed"}

Messages == [
  messageType : MessageTypes,
  contentType : ContentTypes,
  streamErrorCode : BOOLEAN,
  waitsForPermission : BOOLEAN,
  finishType : FinishTypes,
  status : Statuses,
  replyInRecovery : BOOLEAN]

MessageStates == {
  "incomplete (error): Message delivery timed out",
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

\* The first branch that matches gives the state. The fields of the backend
\* message: messageType is message_type, contentType is content_type,
\* streamErrorCode is a stream event with error_code, finishType is
\* finish_details.type ("none" is a message with no finish_details), and
\* status is status. The value of end_turn changes no branch.
\* waitsForPermission is a tool message that waits for permission.
\* replyInRecovery is true for the reply of a send operation in recovery.
\* The permission protocol and the meaning of "skipped" are tasks of T013.
State(m) ==
  IF m.messageType = "timeout_interrupt"
    THEN "incomplete (error): Message delivery timed out"
  ELSE IF \/ m.messageType = "system_error_interrupt"
          \/ m.contentType = "system_error"
          \/ m.streamErrorCode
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

\* Every message has a state of the closed list.
ASSUME \A m \in Messages : State(m) \in MessageStates

\* A stored in_progress is not proof of a running turn: only the reply of a
\* send operation in recovery is "running".
ASSUME \A m \in Messages : State(m) = "running" => m.status = "in_progress" /\ m.replyInRecovery

\* "unknown (value)" is only for a value that no branch lists.
ASSUME \A m \in Messages :
  State(m) = "unknown (value)" =>
    m.status \in {"archive sample", "not listed"} \/ m.finishType = "not listed"

\* Every state of the list has a message that gives it.
ASSUME \A s \in MessageStates : \E m \in Messages : State(m) = s
==============================================================================
