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

vars == <<state, recovery, sends, retries, resumeTries, rounds, faults>>

States == {"prepared", "notSent", "dispatching", "refused", "accepted",
           "streaming", "uncertain", "recoveryEnded", "unknownAnswer",
           "terminalConfirmed"}

Rest == {"notSent", "refused", "recoveryEnded", "unknownAnswer",
         "terminalConfirmed"}

Recoveries == {"none", "resume", "poll"}

Display == [
  prepared |-> "The message with a pending mark.",
  notSent |-> "'No response from ChatGPT. Check your connection.' The composer keeps the text.",
  dispatching |-> "The message with a pending mark.",
  refused |-> "The detail or error of the JSON body, word for word; 'Unknown error' when the body has neither.",
  accepted |-> "The reply as it streams; the Running mark.",
  streaming |-> "The reply as it streams; the Running mark.",
  uncertain |-> "'Connection interrupted. Waiting for the complete answer'. The partial reply stays.",
  recoveryEnded |-> "'Message delivery timed out. Please try again.' and the time of the last read of the server record, which showed no finished reply.",
  unknownAnswer |-> "'unknown (value)': the answer that the recovery read, word for word. The partial reply stays.",
  terminalConfirmed |-> "The reply with its message state (MessageState.tla)."]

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
  terminalConfirmed |-> {"Message actions"}]

RetryEnabled(s) ==
  \/ s = "refused"
  \/ s = "notSent" /\ RetryAfterNotSentObserved
  \/ s \in {"recoveryEnded", "unknownAnswer"} /\ RetryAfterRecoveryEndedObserved

ASSUME DOMAIN Display = States
ASSUME DOMAIN Controls = States
ASSUME \A s \in States : "Retry" \in Controls[s] <=> s \in Rest \ {"terminalConfirmed"}

Actions == {"PreSendFails", "Dispatch", "Refuse", "Accept", "FirstEvent",
            "TerminalEvent", "SendConnectionFails", "StreamDrops",
            "ServiceRestarts", "ResumeContinues", "ResumeFails",
            "ResumeGivesUp", "PollUnfinished", "PollFinished",
            "PollTimeLimit", "PollUnlistedAnswer", "OwnerRetry"}

Evidence == [
  PreSendFails |-> "LIVE, offline before the send: a request before f/conversation fails with a connection error, and f/conversation does not leave.",
  Dispatch |-> "The journal records that f/conversation left.",
  Refuse |-> "INTERCEPTED, 500 and 429: f/conversation answers a status other than 200.",
  Accept |-> "LIVE: f/conversation answers 200 text/event-stream.",
  FirstEvent |-> "LIVE: the first event of the stream.",
  TerminalEvent |-> "LIVE: the terminal event of the stream.",
  SendConnectionFails |-> "INTERCEPTED: a connection failure of f/conversation. The page sends no resume and starts polling.",
  StreamDrops |-> "SIMULATED: the stream ends before its terminal event. The resume carries the number of events received as offset.",
  ServiceRestarts |-> "LIVE, reload in a turn: the page sends the resume with offset 0. The service does the same after a restart.",
  ResumeContinues |-> "LIVE: the resume answers 200 text/event-stream and the reply continues from the offset.",
  ResumeFails |-> "SIMULATED drop, LIVE: while the network is cut the page sends the resume again at growing delays. The count of 12 tries is a bound of the page's scripts (BUNDLE), not a state.",
  ResumeGivesUp |-> "LIVE: the resume answers 404 tokenless_resume_unavailable. The same step follows the last try of the bound.",
  PollUnfinished |-> "LIVE: a polling round shows a reply that is not finished; the partial reply grows.",
  PollFinished |-> "LIVE: stream_status COMPLETE together with a finished reply.",
  PollTimeLimit |-> "INTERCEPTED: 601 s of polling with no finished reply.",
  PollUnlistedAnswer |-> "Constitution III: an answer that this module does not list stops the recovery, and the operation names the value.",
  OwnerRetry |-> "INTERCEPTED: the owner clicks Retry. After a refused send the request has action variant and regeneration_source error_retry. After a first send that did not leave, the page's Retry opens an empty new chat and sends nothing (2026-12-04). The Retry request after a recovery timeout is not yet observed (T013)."]

ASSUME DOMAIN Evidence = Actions

Init ==
  /\ state = "prepared"
  /\ recovery = "none"
  /\ sends = 0
  /\ retries = 0
  /\ resumeTries = 0
  /\ rounds = 0
  /\ faults = 0

PreSendFails ==
  /\ state = "prepared"
  /\ state' = "notSent"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

Dispatch ==
  /\ state = "prepared"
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
  /\ state' = "terminalConfirmed"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

SendConnectionFails ==
  /\ state = "dispatching"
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
  /\ state = "uncertain"
  /\ recovery = "resume"
  /\ recovery' = "poll"
  /\ UNCHANGED <<state, sends, retries, resumeTries, rounds, faults>>

PollUnfinished ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ rounds < MaxPollRounds
  /\ rounds' = rounds + 1
  /\ UNCHANGED <<state, recovery, sends, retries, resumeTries, faults>>

PollFinished ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ state' = "terminalConfirmed"
  /\ recovery' = "none"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

PollTimeLimit ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ rounds = MaxPollRounds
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
  /\ RetryEnabled(state)
  /\ retries < MaxRetries
  /\ state' = "prepared"
  /\ retries' = retries + 1
  /\ UNCHANGED <<recovery, sends, resumeTries, rounds, faults>>

Next ==
  \/ PreSendFails \/ Dispatch \/ Refuse \/ Accept \/ FirstEvent
  \/ TerminalEvent \/ SendConnectionFails \/ StreamDrops \/ ServiceRestarts
  \/ ResumeContinues \/ ResumeFails \/ ResumeGivesUp \/ PollUnfinished
  \/ PollFinished \/ PollTimeLimit \/ PollUnlistedAnswer \/ OwnerRetry

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

TypeOK ==
  /\ state \in States
  /\ recovery \in Recoveries
  /\ sends \in 0..(MaxRetries + 1)
  /\ retries \in 0..MaxRetries
  /\ resumeTries \in 0..MaxResumeTries
  /\ rounds \in 0..MaxPollRounds
  /\ faults \in 0..MaxFaults

NoResendWithoutOwner == sends <= retries + 1

RecoveryOnlyWhenUncertain == (recovery # "none") <=> (state = "uncertain")

RetryOnlyWhereShown == RetryEnabled(state) => "Retry" \in Controls[state]

ComesToRest == <>[](state \in Rest)
==============================================================================
