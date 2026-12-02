---------------------------- MODULE SendOperation ----------------------------
\* One send operation of the client: a send, an edit or a regenerate of one
\* user message. The machine is the recovery of the ChatGPT page, as
\* docs/chatgpt-backend-api.md records it ("Send failures and recovery",
\* 2026-12-02). The service adds no recovery of its own. Each action names
\* the observation that it copies: LIVE, INTERCEPTED, SIMULATED or BUNDLE.
EXTENDS Naturals

CONSTANTS
  MaxResumeTries,
  MaxPollRounds,
  MaxFaults,
  MaxRetries,
  RetryAfterNotSentObserved,
  RetryAfterRecoveryEndedObserved

\* MaxResumeTries is 12 on the page (BUNDLE: first delay 300 ms, factor 1.5,
\* 5 s maximum). MaxPollRounds is 10 minutes of rounds, one every 5 s (LIVE:
\* the row changed after 601 s). MaxFaults and MaxRetries bound the model
\* only. The two Retry constants are FALSE until task T013 observes the
\* request that Retry sends in that state.

VARIABLES state, recovery, sends, retries, resumeTries, rounds, faults

vars == <<state, recovery, sends, retries, resumeTries, rounds, faults>>

States == {"prepared", "notSent", "dispatching", "refused", "accepted",
           "streaming", "uncertain", "recoveryEnded", "terminalConfirmed"}

Rest == {"notSent", "refused", "recoveryEnded", "terminalConfirmed"}

Recoveries == {"none", "resume", "poll"}

\* What the interface shows for each state. The texts in single quotation
\* marks are the texts of the page.
Display == [
  prepared |-> "The message with a pending mark.",
  notSent |-> "'No response from ChatGPT. Check your connection.' The composer keeps the text.",
  dispatching |-> "The message with a pending mark.",
  refused |-> "The detail or error of the JSON body, word for word; 'Unknown error' when the body has neither.",
  accepted |-> "The reply as it streams; the Running mark.",
  streaming |-> "The reply as it streams; the Running mark.",
  uncertain |-> "'Connection interrupted. Waiting for the complete answer'. The partial reply stays.",
  recoveryEnded |-> "'Message delivery timed out. Please try again.'",
  terminalConfirmed |-> "The reply with its message state (MessageState.tla)."]

\* The controls that the page shows for each state.
Controls == [
  prepared |-> {},
  notSent |-> {"Retry"},
  dispatching |-> {},
  refused |-> {"Retry"},
  accepted |-> {"Stop"},
  streaming |-> {"Stop"},
  uncertain |-> {},
  recoveryEnded |-> {"Retry"},
  terminalConfirmed |-> {"Message actions"}]

\* Retry starts a request only where that request is observed. Elsewhere the
\* control shows disabled as "not yet available (T013)".
RetryEnabled(s) ==
  \/ s = "refused"
  \/ s = "notSent" /\ RetryAfterNotSentObserved
  \/ s = "recoveryEnded" /\ RetryAfterRecoveryEndedObserved

ASSUME DOMAIN Display = States
ASSUME DOMAIN Controls = States
ASSUME \A s \in States : "Retry" \in Controls[s] <=> s \in Rest \ {"terminalConfirmed"}

Init ==
  /\ state = "prepared"
  /\ recovery = "none"
  /\ sends = 0
  /\ retries = 0
  /\ resumeTries = 0
  /\ rounds = 0
  /\ faults = 0

\* LIVE, offline before the send: a request before f/conversation fails with
\* a connection error, and f/conversation does not leave.
PreSendFails ==
  /\ state = "prepared"
  /\ state' = "notSent"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

\* The journal records that f/conversation left.
Dispatch ==
  /\ state = "prepared"
  /\ state' = "dispatching"
  /\ sends' = sends + 1
  /\ UNCHANGED <<recovery, retries, resumeTries, rounds, faults>>

\* INTERCEPTED, 500 and 429: f/conversation answers a status other than 200.
Refuse ==
  /\ state = "dispatching"
  /\ state' = "refused"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

\* LIVE: f/conversation answers 200 text/event-stream.
Accept ==
  /\ state = "dispatching"
  /\ state' = "accepted"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

\* LIVE: the first event of the stream.
FirstEvent ==
  /\ state = "accepted"
  /\ state' = "streaming"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

\* LIVE: the terminal event of the stream.
TerminalEvent ==
  /\ state = "streaming"
  /\ state' = "terminalConfirmed"
  /\ UNCHANGED <<recovery, sends, retries, resumeTries, rounds, faults>>

\* INTERCEPTED: a connection failure of f/conversation. No resume; polling.
SendConnectionFails ==
  /\ state = "dispatching"
  /\ state' = "uncertain"
  /\ recovery' = "poll"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

\* SIMULATED drop: the stream ends before its terminal event. The service
\* sends f/conversation/resume with the number of events received as offset.
StreamDrops ==
  /\ state \in {"accepted", "streaming"}
  /\ faults < MaxFaults
  /\ state' = "uncertain"
  /\ recovery' = "resume"
  /\ resumeTries' = 0
  /\ faults' = faults + 1
  /\ UNCHANGED <<sends, retries, rounds>>

\* LIVE, reload in a turn: after a service restart the service sends the
\* resume with offset 0, as the page does after a reload.
ServiceRestarts ==
  /\ state \in {"dispatching", "accepted", "streaming", "uncertain"}
  /\ faults < MaxFaults
  /\ state' = "uncertain"
  /\ recovery' = "resume"
  /\ resumeTries' = 0
  /\ faults' = faults + 1
  /\ UNCHANGED <<sends, retries, rounds>>

\* LIVE: the resume answers 200 text/event-stream and the reply continues
\* from the offset.
ResumeContinues ==
  /\ state = "uncertain"
  /\ recovery = "resume"
  /\ state' = "streaming"
  /\ recovery' = "none"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

\* BUNDLE: a resume fails and the next try follows after a longer delay.
ResumeFails ==
  /\ state = "uncertain"
  /\ recovery = "resume"
  /\ resumeTries < MaxResumeTries
  /\ resumeTries' = resumeTries + 1
  /\ UNCHANGED <<state, recovery, sends, retries, rounds, faults>>

\* LIVE: the resume answers 404 tokenless_resume_unavailable. BUNDLE: the
\* tries are used up. Polling starts.
ResumeGivesUp ==
  /\ state = "uncertain"
  /\ recovery = "resume"
  /\ recovery' = "poll"
  /\ UNCHANGED <<state, sends, retries, resumeTries, rounds, faults>>

\* LIVE: a round reads GET conversations/{id}?num_turns=10, and stream_status
\* while its last answer is absent or IS_STREAMING. The reply is not
\* finished; the partial reply grows.
PollUnfinished ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ rounds < MaxPollRounds
  /\ rounds' = rounds + 1
  /\ UNCHANGED <<state, recovery, sends, retries, resumeTries, faults>>

\* LIVE: COMPLETE together with a finished reply.
PollFinished ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ state' = "terminalConfirmed"
  /\ recovery' = "none"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

\* INTERCEPTED: 601 s of polling with no finished reply.
PollTimeLimit ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ rounds = MaxPollRounds
  /\ state' = "recoveryEnded"
  /\ recovery' = "none"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

\* Constitution III: an answer of a recovery read that this module does not
\* list stops the recovery, and the operation names the value.
PollUnlistedAnswer ==
  /\ state = "uncertain"
  /\ recovery = "poll"
  /\ state' = "recoveryEnded"
  /\ recovery' = "none"
  /\ UNCHANGED <<sends, retries, resumeTries, rounds, faults>>

\* INTERCEPTED: the owner clicks Retry. After "refused" the request is
\* f/conversation with action "variant", regeneration_source "error_retry"
\* and the failed user message as parent.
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

\* LIVE: nothing was resent after any failure. Each f/conversation request
\* after the first follows one Retry of the owner.
NoResendWithoutOwner == sends <= retries + 1

RecoveryOnlyWhenUncertain == (recovery # "none") <=> (state = "uncertain")

\* Retry starts a request only in a state that shows the Retry control.
RetryOnlyWhereShown == RetryEnabled(state) => "Retry" \in Controls[state]

\* Every operation comes to rest: no state holds an operation for ever.
ComesToRest == <>[](state \in Rest)
==============================================================================
