---------------------------- MODULE SendOperation ----------------------------
EXTENDS Naturals

CONSTANTS
  MaxResumeTries,
  MaxPollRounds,
  MaxFaults,
  MaxRetries,
  RetryAfterNotSentObserved,
  RetryAfterRecoveryEndedObserved

VARIABLES state, recovery, sends, retries, resumeTries, rounds, faults

VARIABLES temporary, preparation, hold, stop, source, conflict, released

operation == <<state, recovery, sends, retries, resumeTries, rounds, faults>>
receipt == <<temporary, preparation, hold, stop, source, conflict, released>>
vars == <<operation, receipt>>

States == {"prepared", "notSent", "dispatching", "refused", "accepted",
           "streaming", "uncertain", "recoveryEnded", "unknownAnswer",
           "terminalConfirmed", "providerError", "unavailable"}

Rest == {"notSent", "refused", "recoveryEnded", "unknownAnswer",
         "terminalConfirmed", "providerError", "unavailable"}

Recoveries == {"none", "resume", "poll"}

Display == [
  prepared |-> "The message with a pending mark.",
  notSent |-> "'No response from ChatGPT. Check your connection.' The composer keeps the text.",
  dispatching |-> "The message with a pending mark.",
  refused |-> "The detail or error of the JSON body, word for word; 'Unknown error' when the body has neither.",
  accepted |-> "The reply as it streams; the Running mark.",
  streaming |-> "The reply as it streams; the Running mark.",
  uncertain |-> "'Connection interrupted. Waiting for the complete answer'. The partial reply stays.",
  recoveryEnded |-> "Reconciliation timed out. Delivery remains unknown. Show the last read or the active history hold.",
  unknownAnswer |-> "'unknown (value)': the answer that the recovery read, word for word. The partial reply stays.",
  providerError |-> "The stream error code and detail.",
  unavailable |-> "The temporary response is unavailable. Keep the original receipt.",
  terminalConfirmed |-> "The terminal evidence and the separate final record and diagnostic (MessageState.tla)."]

Controls == [
  prepared |-> {},
  notSent |-> {"Retry"},
  dispatching |-> {},
  refused |-> {"Retry"},
  accepted |-> {"Stop"},
  streaming |-> {"Stop"},
  uncertain |-> {},
  recoveryEnded |-> {"Retry"},
  unknownAnswer |-> {"Retry"},
  providerError |-> {},
  unavailable |-> {},
  terminalConfirmed |-> {"Message actions"}]

RetryEnabled(s) ==
  \/ s = "refused"
  \/ s = "notSent" /\ RetryAfterNotSentObserved
  \/ s \in {"recoveryEnded", "unknownAnswer"} /\ RetryAfterRecoveryEndedObserved

ASSUME DOMAIN Display = States
ASSUME DOMAIN Controls = States
ASSUME \A s \in States : "Retry" \in Controls[s] <=>
  s \in {"notSent", "refused", "recoveryEnded", "unknownAnswer"}

Actions == {"PreSendFails", "Dispatch", "Refuse", "Accept", "FirstEvent",
            "TerminalEvent", "SendConnectionFails", "StreamDrops",
            "ServiceRestarts", "ResumeContinues", "ResumeFails",
            "ResumeGivesUp", "PollUnfinished", "PollFinished",
            "PollTimeLimit", "PollUnlistedAnswer", "OwnerRetry",
            "Prepare", "StopAcknowledged", "StreamError", "HistoryLimited",
            "DeadlinePassed", "LoseTemporary", "ReleaseTemporary", "ObserveReceipt"}

Evidence == [
  ObserveReceipt |-> "FR-01, FR-02, FR-05. Same submission, conflicting reuse, denied caller and lost status do not change the accepted operation.",
  Prepare |-> "Backend API 2026-12-04 LIVE. Finish isolated challenge preparation before direct dispatch. Feature 012 FR-02 requires durable authorized admission.",
  StopAcknowledged |-> "Backend API 2026-12-04 LIVE. stop_conversation returned 200 before the terminal event. FR-07 requires separate termination evidence.",
  StreamError |-> "Scheduled work states 2026-11-19. An HTTP 200 stream carried error_code conversation_too_large.",
  HistoryLimited |-> "Backend API 2026-12-04 LIVE. A post-send body read returned 429 with Retry-After.",
  DeadlinePassed |-> "FR-11. The latest applicable deadline expired. Expiry performs no request.",
  LoseTemporary |-> "FR-05. Loss of the only live response. Backend API 2026-12-05 and 06 LIVE. Both temporary history routes returned 404.",
  ReleaseTemporary |-> "FR-05. Authorized release or process exit discards the transient body.",
  PreSendFails |-> "LIVE, offline before the send: a request before f/conversation fails with a connection error, and f/conversation does not leave.",
  Dispatch |-> "The journal records that f/conversation left.",
  Refuse |-> "INTERCEPTED, 500 and 429: f/conversation answers a status other than 200.",
  Accept |-> "LIVE: f/conversation answers 200 text/event-stream.",
  FirstEvent |-> "LIVE: the first event of the stream.",
  TerminalEvent |-> "LIVE: the terminal event of the stream.",
  SendConnectionFails |-> "INTERCEPTED: a connection failure of f/conversation. The page sends no resume and starts polling.",
  StreamDrops |-> "SIMULATED: the stream ends before its terminal event. The resume carries the number of events received as offset.",
  ServiceRestarts |-> "Backend API 2026-12-02 LIVE. A reload attempted resume at offset 0. FR-06 keeps the original receipt.",
  ResumeContinues |-> "LIVE: the resume answers 200 text/event-stream and the reply continues from the offset.",
  ResumeFails |-> "SIMULATED drop, LIVE: while the network is cut the page sends the resume again at growing delays. The count of 12 tries is a bound of the page's scripts (BUNDLE), not a state.",
  ResumeGivesUp |-> "LIVE: the resume answers 404 tokenless_resume_unavailable. The same step follows the last try of the bound.",
  PollUnfinished |-> "LIVE: a polling round shows a reply that is not finished; the partial reply grows.",
  PollFinished |-> "Backend API 2026-12-02 LIVE. COMPLETE and a finished reply. FR-06 requires the outgoing message's descendant on the selected turn.",
  PollTimeLimit |-> "INTERCEPTED: 601 s of polling with no finished reply.",
  PollUnlistedAnswer |-> "Constitution III: an answer that this module does not list stops the recovery, and the operation names the value.",
  OwnerRetry |-> "INTERCEPTED: the owner clicks Retry. After a refused send the request has action variant and regeneration_source error_retry. After a first send that did not leave, the page's Retry opens an empty new chat and sends nothing (2026-12-04). The Retry request after a recovery timeout is not yet observed (T013)."]

ASSUME DOMAIN Evidence = Actions

ObserveReceipt == UNCHANGED vars

Read(authorized, sameSubmission) ==
  IF ~authorized THEN "denied"
  ELSE IF ~sameSubmission THEN "conflicting reuse"
  ELSE IF released THEN "original receipt without body"
  ELSE "original receipt"

StopResult ==
  IF released \/ state = "unavailable" THEN "unavailable"
  ELSE IF state = "terminalConfirmed" THEN
    IF stop = "interrupted" THEN "stopped" ELSE "already ended"
  ELSE "unconfirmed"

Init ==
  /\ temporary \in BOOLEAN
  /\ preparation = "journaled"
  /\ hold \in {"none", "history", "send", "selected model", "other model"}
  /\ stop = "none"
  /\ source = "none"
  /\ conflict = FALSE
  /\ released = FALSE
  /\ state = "prepared"
  /\ recovery = "none"
  /\ sends = 0
  /\ retries = 0
  /\ resumeTries = 0
  /\ rounds = 0
  /\ faults = 0

Prepare ==
  /\ state = "prepared"
  /\ preparation = "journaled"
  /\ hold \notin {"send", "selected model"}
  /\ preparation' = "isolated preparation ended"
  /\ UNCHANGED <<operation, temporary, hold, stop, source, conflict, released>>

DeadlinePassed ==
  /\ hold # "none"
  /\ hold' = "none"
  /\ UNCHANGED <<operation, temporary, preparation, stop, source, conflict, released>>

HistoryLimited ==
  /\ recovery = "poll"
  /\ hold = "none"
  /\ faults < MaxFaults
  /\ hold' = "history"
  /\ faults' = faults + 1
  /\ UNCHANGED <<state, recovery, sends, retries, resumeTries, rounds,
                temporary, preparation, stop, source, conflict, released>>

PreSendFails ==
  /\ state = "prepared"
  /\ state' = "notSent"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

Dispatch ==
  /\ state = "prepared"
  /\ preparation = "isolated preparation ended"
  /\ state' = "dispatching"
  /\ sends' = sends + 1
  /\ UNCHANGED <<recovery, retries, resumeTries, rounds, faults>>

Refuse ==
  /\ state = "dispatching"
  /\ state' = "refused"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

Accept ==
  /\ state = "dispatching"
  /\ state' = "accepted"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

FirstEvent ==
  /\ state = "accepted"
  /\ state' = "streaming"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

TerminalEvent ==
  /\ state = "streaming"
  /\ source' = "message_stream_complete"
  /\ state' = "terminalConfirmed"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

StopAcknowledged ==
  /\ state \in {"accepted", "streaming", "uncertain"}
  /\ stop = "none"
  /\ stop' = "unconfirmed"
  /\ UNCHANGED <<operation, temporary, preparation, hold, source, conflict, released>>

StreamError ==
  /\ state \in {"accepted", "streaming"}
  /\ state' = "providerError"
  /\ source' = "conversation_too_large"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

LoseTemporary ==
  /\ temporary
  /\ state \in {"dispatching", "accepted", "streaming", "uncertain"}
  /\ state' = "unavailable"
  /\ released' = TRUE
  /\ recovery' = "none"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults,
                temporary, preparation, hold, stop, source, conflict>>

ReleaseTemporary ==
  /\ temporary /\ ~released /\ state \in Rest
  /\ released' = TRUE
  /\ UNCHANGED <<operation, temporary, preparation, hold, stop, source, conflict>>

SendConnectionFails ==
  /\ state = "dispatching"
  /\ ~temporary
  /\ state' = "uncertain"
  /\ recovery' = "poll"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

StreamDrops ==
  /\ state \in {"accepted", "streaming"}
  /\ faults < MaxFaults
  /\ state' = "uncertain"
  /\ recovery' = "resume"
  /\ resumeTries' = 0
  /\ faults' = faults + 1
  /\ UNCHANGED <<sends, retries, rounds>>

ServiceRestarts ==
  /\ ~temporary
  /\ state \in {"dispatching", "accepted", "streaming", "uncertain"}
  /\ faults < MaxFaults
  /\ state' = "uncertain"
  /\ recovery' = "resume"
  /\ resumeTries' = 0
  /\ faults' = faults + 1
  /\ UNCHANGED <<sends, retries, rounds>>

ResumeContinues ==
  /\ state = "uncertain"
  /\ recovery = "resume"
  /\ resumeTries < MaxResumeTries
  /\ state' = "streaming"
  /\ recovery' = "none"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

ResumeFails ==
  /\ state = "uncertain"
  /\ recovery = "resume"
  /\ resumeTries < MaxResumeTries
  /\ resumeTries' = resumeTries + 1
  /\ UNCHANGED <<state, recovery, sends, retries, rounds, faults>>

ResumeGivesUp ==
  /\ ~temporary
  /\ state = "uncertain"
  /\ recovery = "resume"
  /\ recovery' = "poll"
  /\ UNCHANGED <<state, sends, retries, resumeTries, rounds, faults>>

PollUnfinished(candidate) ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ rounds < MaxPollRounds
  /\ rounds' = rounds + 1
  /\ conflict' = (conflict \/ candidate \in {"prior turn", "other branch", "different message"})
  /\ UNCHANGED <<state, recovery, sends, retries, resumeTries, faults>>

PollFinished ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ state' = "terminalConfirmed"
  /\ source' = "stored terminal record"
  /\ recovery' = "none"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

PollTimeLimit ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ rounds = MaxPollRounds \/ hold = "history"
  /\ state' = "recoveryEnded"
  /\ recovery' = "none"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

PollUnlistedAnswer ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ state' = "unknownAnswer"
  /\ recovery' = "none"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

OwnerRetry ==
  /\ ~released
  /\ RetryEnabled(state)
  /\ retries < MaxRetries
  /\ state' = "prepared"
  /\ retries' = retries + 1
  /\ preparation' = "journaled"
  /\ UNCHANGED <<recovery, sends, resumeTries, rounds, faults,
                temporary, hold, stop, source, conflict, released>>

Next ==
  \/ ObserveReceipt \/ Prepare \/ DeadlinePassed \/ HistoryLimited \/ StopAcknowledged
  \/ LoseTemporary \/ ReleaseTemporary \/ OwnerRetry
  \/ /\ (PreSendFails \/ Dispatch \/ Refuse \/ Accept \/ FirstEvent
         \/ SendConnectionFails \/ StreamDrops \/ ServiceRestarts
         \/ ResumeContinues \/ ResumeFails \/ ResumeGivesUp \/ PollTimeLimit
         \/ (hold # "history" /\ PollUnlistedAnswer))
     /\ UNCHANGED receipt
  \/ /\ (TerminalEvent \/ StreamError \/ (hold # "history" /\ PollFinished))
     /\ stop' \in IF stop = "unconfirmed" /\ state' = "terminalConfirmed"
                  THEN {"interrupted", "finished"} ELSE {stop}
     /\ UNCHANGED <<temporary, preparation, hold, conflict, released>>
  \/ /\ hold # "history"
     /\ \E candidate \in {"prior turn", "other branch", "different message",
                          "unfinished", "status only"} : PollUnfinished(candidate)
     /\ UNCHANGED <<temporary, preparation, hold, stop, source, released>>

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

TypeOK ==
  /\ state \in States
  /\ recovery \in Recoveries
  /\ sends \in 0..(MaxRetries + 1)
  /\ retries \in 0..MaxRetries
  /\ resumeTries \in 0..MaxResumeTries
  /\ rounds \in 0..MaxPollRounds
  /\ faults \in 0..MaxFaults
  /\ temporary \in BOOLEAN /\ released \in BOOLEAN /\ conflict \in BOOLEAN
  /\ hold \in {"none", "history", "send", "selected model", "other model"}
  /\ preparation \in {"journaled", "isolated preparation ended"}
  /\ stop \in {"none", "unconfirmed", "interrupted", "finished"}
  /\ source \in {"none", "message_stream_complete", "stored terminal record",
                 "conversation_too_large"}

ReceiptEvidence ==
  /\ Read(FALSE, TRUE) = "denied" /\ Read(TRUE, FALSE) = "conflicting reuse"
  /\ released => Read(TRUE, TRUE) = "original receipt without body"
  /\ StopResult \in {"stopped", "already ended"} => state = "terminalConfirmed"
  /\ stop = "unconfirmed" /\ ~released => StopResult = "unconfirmed"
  /\ (state = "terminalConfirmed") <=>
       source \in {"message_stream_complete", "stored terminal record"}
  /\ (state = "providerError") <=> (source = "conversation_too_large")
  /\ StopResult = "stopped" => stop = "interrupted"
  /\ stop \in {"interrupted", "finished"} => state = "terminalConfirmed"
  /\ released => temporary /\ state \in Rest
  /\ temporary => rounds = 0 /\ recovery # "poll" /\ source # "stored terminal record"

DispatchAndRecovery ==
  [][/\ sends' > sends => state = "prepared" /\ preparation = "isolated preparation ended"
                          /\ hold \notin {"send", "selected model"} /\ ~released
     /\ hold = "history" => rounds' = rounds /\ (source' = "stored terminal record" => source' = source)
     /\ conflict => conflict'
     /\ released => released'
     /\ state = "uncertain" => UNCHANGED <<sends, retries, temporary>>]_vars

NoResendWithoutOwner == sends <= retries + 1

RecoveryOnlyWhenUncertain == (recovery # "none") <=> (state = "uncertain")

RetryOnlyWhereShown == RetryEnabled(state) => "Retry" \in Controls[state]

ComesToRest == <>[](state \in Rest)
==============================================================================
