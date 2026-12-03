------------------------------ MODULE ChatMark ------------------------------

VARIABLES op, permission, serverFlag, pending, inView, unread

vars == <<op, permission, serverFlag, pending, inView, unread>>

OpStates == {"none", "prepared", "notSent", "dispatching", "refused",
             "accepted", "streaming", "uncertain", "recoveryEnded",
             "unknownAnswer", "terminalConfirmed"}

Marks == {"Running", "runningNotConfirmed", "NeedsInput", "Unread",
          "PendingChange"}

MarkMeaning == [
  Running |-> "A reply of this chat is in progress: the send operation of the chat is accepted or streaming (SendOperation). Source: CDX, Running.",
  runningNotConfirmed |-> "Shown as 'running not confirmed'. The server flag says that a turn runs (stream_status IS_STREAMING or batch async_status 3, read only by rule L8), and no send operation of this client runs in the chat. The flag is not proof: 79 old chats answered IS_STREAMING (API). The chat is not in the Activity view.",
  NeedsInput |-> "Shown as 'Needs input'. A permission card (message state requires-action), or a send with Retry (operation state refused, notSent, recoveryEnded or unknownAnswer), waits for the owner. Source: CDX, Needs input.",
  Unread |-> "A reply of a send operation of this client ended while the chat was not in view. Opening the chat clears it. The mark is local only: the page shows no unread mark, opening a chat does not clear the server async_status 4, and no request clears it (API, 2026-12-02). Source: CDX, unread; OW ChatItem, last-read time.",
  PendingChange |-> "Shown as 'Pending change'. A rename, move, pin or archive of the operation journal waits for the server. Source: NEW, the operation journal."]

ASSUME DOMAIN MarkMeaning = Marks

Shown ==
  {m \in Marks :
     \/ m = "Running" /\ op \in {"accepted", "streaming"}
     \/ m = "runningNotConfirmed" /\ serverFlag
          /\ op \in {"none", "notSent", "refused", "recoveryEnded", "unknownAnswer",
                     "terminalConfirmed"}
     \/ m = "NeedsInput" /\ (permission \/ op \in {"refused", "notSent", "recoveryEnded", "unknownAnswer"})
     \/ m = "Unread" /\ unread
     \/ m = "PendingChange" /\ pending}

Init ==
  /\ op = "none"
  /\ permission = FALSE
  /\ serverFlag = FALSE
  /\ pending = FALSE
  /\ inView = FALSE
  /\ unread = FALSE

OperationMoves ==
  /\ op' \in OpStates \ {"terminalConfirmed"}
  /\ UNCHANGED <<permission, serverFlag, pending, inView, unread>>

ReplyEnds ==
  /\ op \in {"streaming", "uncertain"}
  /\ op' = "terminalConfirmed"
  /\ unread' = (unread \/ ~inView)
  /\ UNCHANGED <<permission, serverFlag, pending, inView>>

OwnerOpensChat ==
  /\ inView' = TRUE
  /\ unread' = FALSE
  /\ UNCHANGED <<op, permission, serverFlag, pending>>

OwnerLeavesChat ==
  /\ inView' = FALSE
  /\ UNCHANGED <<op, permission, serverFlag, pending, unread>>

ServerFlagRead ==
  /\ serverFlag' \in BOOLEAN
  /\ UNCHANGED <<op, permission, pending, inView, unread>>

PermissionChanges ==
  /\ permission' \in BOOLEAN
  /\ UNCHANGED <<op, serverFlag, pending, inView, unread>>

JournalChanges ==
  /\ pending' \in BOOLEAN
  /\ UNCHANGED <<op, permission, serverFlag, inView, unread>>

Next ==
  \/ OperationMoves \/ ReplyEnds \/ OwnerOpensChat \/ OwnerLeavesChat
  \/ ServerFlagRead \/ PermissionChanges \/ JournalChanges

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ op \in OpStates
  /\ permission \in BOOLEAN
  /\ serverFlag \in BOOLEAN
  /\ pending \in BOOLEAN
  /\ inView \in BOOLEAN
  /\ unread \in BOOLEAN
  /\ Shown \subseteq Marks

UnreadOnlyOutOfView == unread => ~inView

RunningExcludesNotConfirmed == ~({"Running", "runningNotConfirmed"} \subseteq Shown)

ServerFlagNeverGivesRunning ==
  [][("Running" \in Shown' /\ "Running" \notin Shown) => op' # op]_vars

UnreadOnlyFromLocalReply ==
  [][(unread' /\ ~unread) => (op' = "terminalConfirmed" /\ op # "terminalConfirmed")]_vars
==============================================================================
