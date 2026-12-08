------------------------- MODULE ExecutionLifecycle -------------------------
EXTENDS Naturals, FiniteSets, Sequences, TLC

CONSTANTS MaxInvocations, MaxMessages, MaxClaims, MaxEnvironments, Modes
VARIABLE execution

\* The workstream is a durable identity. This machine is its execution lineage,
\* not a model of the contents of a task or a browser tab. All serial numbers
\* stand for distinct opaque identities; a receipt is scoped to the request,
\* invocation and environment that issued it. No observation is inferred from
\* elapsed time or from the existence of a claim.

AllModes == {"interactive", "one_shot", "driven"}
Lifetimes == {"idle", "open", "returned", "completed", "stopped"}
TurnStates == {"none", "accepted_unread", "running", "ended_unread", "healthy",
               "interrupted", "failed", "exhausted", "owner_stopped"}
DeliveryStates == {"none", "planned", "submitted", "uncertain", "accepted"}
Purposes == {"none", "initial", "normal", "recovery", "replacement"}
ProviderStates == {"none", "in_flight", "accepted", "refused"}
TerminalResults == {"healthy","interrupted","failed","exhausted","owner_stopped"}
StopStates == {"none", "owner_requested", "controller_requested"}
BoundaryOutcomes == <<"healthy", "interrupted", "failed", "exhausted", "owner_stopped", "unknown">>
NoTurn == [id |-> 0, invocation |-> 0, environment |-> 0, status |-> "none"]
NoDelivery == [id |-> 0, invocation |-> 0, environment |-> 0, status |-> "none", purpose |-> "none"]
NewTurn(s, id) == [id |-> id, invocation |-> s.invocation, environment |-> s.environment, status |-> "running"]
Pending(s) == s.delivery.status \in {"planned", "submitted", "uncertain"}
InFlight(s) == s.delivery.status \in {"submitted", "uncertain"}
UnfinishedTurn(s) == s.turn.status \in {"accepted_unread", "running", "ended_unread"}
Open(s) == s.lifetime = "open"
Authorized(s) == Open(s) /\ ~s.paused
CurrentTurn(s, invocation, environment, id) ==
  /\ invocation = s.invocation /\ environment = s.environment
  /\ s.turn.invocation = invocation /\ s.turn.environment = environment
  /\ s.turn.id = id /\ id # 0
CurrentDelivery(s, invocation, environment, id) ==
  /\ invocation = s.invocation /\ environment = s.environment
  /\ s.delivery.invocation = invocation /\ s.delivery.environment = environment
  /\ s.delivery.id = id /\ id # 0

\* Owner's normative decision matrix: only a real, identified terminal
\* observation may be passed to this function. A healthy answer returns control
\* to the ordinary authority, not a claim that the mathematical/task objective
\* is complete. Interruption is not an owner stop. An unknown outcome is a read
\* obligation, never authority to send another message.
BoundaryDecision(mode, recovery, outcome) ==
  CASE outcome = "healthy" -> IF mode = "driven" THEN "continue" ELSE "park"
    [] outcome = "owner_stopped" -> "park"
    [] outcome = "unknown" -> "unresolved"
    [] outcome = "exhausted" -> IF recovery THEN "rollover" ELSE "unresolved"
    [] outcome \in {"interrupted", "failed"} -> IF recovery THEN "recover" ELSE "unresolved"

\* Derived operational view, from independent durable authorities and actual
\* events. In particular, a held claim is neither a running turn nor an open
\* assignment, and a submitted command is neither an accepted message nor a
\* turn. No separate writable "active" or "recovering" flag exists here.
View(s) ==
  CASE s.delivery.status = "uncertain" -> "reconcile_delivery"
    [] s.delivery.status = "submitted" -> "await_receipt"
    [] s.lifetime = "completed" -> "assignment_complete"
    [] s.lifetime = "stopped" -> "owner_stopped"
    [] s.paused -> "owner_paused"
    [] s.lifetime = "idle" -> IF s.held THEN "claim_without_observed_request" ELSE "idle"
    [] ~s.observed -> "reconcile_observation"
    [] s.stop # "none" -> "await_stop_receipt"
    [] s.call # 0 -> "executing_tool"
    [] s.turn.status = "running" -> IF s.held THEN "model_running" ELSE "model_running_before_claim"
    [] s.turn.status = "accepted_unread" -> "read_stream_status"
    [] s.turn.status = "ended_unread" -> "read_terminal_result"
    [] s.lifetime = "returned" -> "await_owner"
    [] ~s.available -> "dependency_unavailable"
    [] s.delivery.status = "planned" ->
         IF s.delivery.purpose = "replacement" THEN "opening_replacement" ELSE "authorized_delivery"
    [] s.turn.status = "none" -> IF s.mode = "interactive" THEN "await_owner" ELSE "initial_request"
    [] s.turn.status \in {"healthy", "failed", "interrupted", "exhausted", "owner_stopped"} ->
         CASE BoundaryDecision(s.mode, s.recovery, s.turn.status) = "continue" -> "next_driven_request"
           [] BoundaryDecision(s.mode, s.recovery, s.turn.status) = "recover" -> "same_chat_recovery"
           [] BoundaryDecision(s.mode, s.recovery, s.turn.status) = "rollover" -> "deep_recovery"
           [] BoundaryDecision(s.mode, s.recovery, s.turn.status) = "park" -> "await_owner"
           [] OTHER -> "await_authority"
    [] OTHER -> "await_authority"

PurposeFor(view) ==
  CASE view = "initial_request" -> "initial"
    [] view = "next_driven_request" -> "normal"
    [] view = "same_chat_recovery" -> "recovery"
    [] view = "deep_recovery" -> "replacement"
    [] OTHER -> "none"

Initial ==
  [invocation |-> 0, mode |-> "none", lifetime |-> "idle",
   paused |-> FALSE, recovery |-> TRUE, available |-> TRUE, observed |-> TRUE,
   environment |-> 0, bound |-> FALSE,
   generation |-> 0, held |-> FALSE, call |-> 0, callInvocation |-> 0,
   callEnvironment |-> 0, callTurn |-> 0, handoffEligible |-> FALSE,
   serial |-> 0, accepted |-> {}, providerAccepted |-> {}, provider |-> "none",
   actualTurn |-> NoTurn, turn |-> NoTurn, delivery |-> NoDelivery, stop |-> "none",
   occurrence |-> 0, lastOccurrence |-> 0]

Init == execution = Initial

CanActivate(s) ==
  /\ s.lifetime \in {"idle", "returned", "completed", "stopped"}
  /\ ~Pending(s) /\ ~UnfinishedTurn(s) /\ s.call = 0 /\ s.stop = "none"
  /\ s.invocation < MaxInvocations /\ ~s.paused

NewInvocation(s, mode, fresh) ==
  [s EXCEPT !.invocation = @ + 1, !.mode = mode, !.lifetime = "open",
    !.observed = TRUE, !.delivery = NoDelivery, !.turn = NoTurn,
    !.actualTurn = NoTurn, !.provider = "none", !.occurrence = 0,
    !.environment = IF fresh THEN @ + 1 ELSE @,
    !.bound = IF fresh THEN FALSE ELSE @,
    !.held = IF fresh THEN FALSE ELSE @,
    !.handoffEligible = FALSE]

ActivateLocal(s, t) ==
  /\ CanActivate(s)
  /\ \E mode \in Modes \cap {"one_shot", "driven"}:
       \E fresh \in BOOLEAN:
         /\ IF fresh THEN s.environment < MaxEnvironments ELSE s.bound
         /\ t = NewInvocation(s, mode, fresh)

\* Interactive authorization is the actual accepted user message, not the
\* model's registration of a claim. This path exists even before a first call.
OwnerMessage(s, t) ==
  /\ "interactive" \in Modes /\ CanActivate(s) /\ s.serial < MaxMessages
  /\ \E fresh \in BOOLEAN:
       /\ IF fresh THEN s.environment < MaxEnvironments ELSE s.bound
       /\ LET n == NewInvocation(s, "interactive", fresh)
          IN t = [n EXCEPT !.serial = @ + 1, !.bound = TRUE,
                            !.accepted = @ \cup {s.serial + 1},
                            !.providerAccepted = @ \cup {s.serial + 1},
                            !.actualTurn = NewTurn(n, s.serial + 1),
                            !.turn = [NewTurn(n,s.serial+1) EXCEPT !.status = "accepted_unread"],
                            !.observed = FALSE]

\* A due occurrence is an explicit local authorization, not a recovery.
\* This lineage uses the skip overlap policy; independent new-chat runs use
\* other lineages. Repeated notifications for the same occurrence are no-ops.
Due(s, occurrence, fresh) ==
  IF occurrence <= s.lastOccurrence THEN s
  ELSE IF CanActivate(s) /\ "one_shot" \in Modes /\
          (IF fresh THEN s.environment < MaxEnvironments ELSE s.bound)
       THEN [NewInvocation(s,"one_shot",fresh) EXCEPT
               !.occurrence = occurrence, !.lastOccurrence = occurrence]
       ELSE [s EXCEPT !.lastOccurrence = occurrence]
ScheduleDue(s,t) ==
  /\ "one_shot" \in Modes /\ s.lastOccurrence < MaxInvocations
  /\ \E fresh \in BOOLEAN: t = Due(s,s.lastOccurrence+1,fresh)
ExplicitAdoption(s,t) ==
  /\ "driven" \in Modes /\ Open(s) /\ s.mode \in {"interactive","one_shot"}
  /\ ~s.paused /\ ~Pending(s) /\ s.stop = "none"
  /\ t = [s EXCEPT !.mode = "driven"]

\* The controller authorizes one delivery from the derived operational state.
\* Replacement fences the old environment and claim before the new send.
Plan(s, t) ==
  LET purpose == PurposeFor(View(s))
      replacement == purpose = "replacement"
      n == [s EXCEPT !.environment = IF replacement THEN @ + 1 ELSE @,
                     !.bound = IF replacement THEN FALSE ELSE @,
                     !.held = IF replacement THEN FALSE ELSE @,
                     !.handoffEligible = IF replacement THEN FALSE ELSE @]
  IN /\ purpose # "none" /\ s.serial < MaxMessages
     /\ ~Pending(s) /\ s.call = 0 /\ Authorized(s)
     /\ (replacement => s.environment < MaxEnvironments)
     /\ t = [n EXCEPT !.serial = @ + 1,
              !.provider = "none", !.delivery = [id |-> s.serial + 1, invocation |-> n.invocation,
                            environment |-> n.environment, purpose |-> purpose, status |-> "planned"]]

Submit(s, t) ==
  /\ View(s) \in {"authorized_delivery", "opening_replacement"}
  /\ Authorized(s) /\ s.call = 0 /\ ~UnfinishedTurn(s)
  /\ t = [s EXCEPT !.delivery.status = "submitted", !.provider = "in_flight"]

LoseReceipt(s, t) ==
  /\ s.delivery.status = "submitted"
  /\ t = [s EXCEPT !.delivery.status = "uncertain"]

\* Upstream truth and the controller's knowledge are distinct. The provider
\* can accept and run the exact message even if the response is lost. The
\* application does not get to choose whether reconciliation finds it.
ProviderAccept(s,t) ==
  /\ InFlight(s) /\ s.provider = "in_flight"
  /\ s.delivery.id \notin s.providerAccepted
  /\ t = [s EXCEPT !.provider = "accepted",
            !.providerAccepted = @ \cup {s.delivery.id},
            !.actualTurn = NewTurn(s,s.delivery.id)]
ProviderRefuse(s,t) ==
  /\ InFlight(s) /\ s.provider = "in_flight"
  /\ t = [s EXCEPT !.provider = "refused"]

Receipt(s, invocation, environment, id, present) ==
  IF InFlight(s) /\ CurrentDelivery(s, invocation, environment, id) /\
     (IF present THEN s.provider = "accepted" ELSE s.provider = "refused")
  THEN IF present
       THEN [s EXCEPT !.delivery.status = "accepted", !.accepted = @ \cup {id},
                      !.bound = TRUE,
                      !.turn = [NewTurn(s,id) EXCEPT !.status = "accepted_unread"],
                      !.observed = FALSE]
       ELSE [s EXCEPT !.delivery = IF s.lifetime \in {"completed","stopped"} THEN NoDelivery
                                   ELSE [@ EXCEPT !.status = "planned"],
                      !.provider = "none", !.observed = TRUE]
  ELSE s

ReadReceipt(s, t) ==
  /\ InFlight(s)
  /\ \E present \in BOOLEAN: t = Receipt(s, s.invocation, s.environment, s.delivery.id, present)

\* Stream observation alone cannot determine a terminal result.
ObserverLost(s, t) ==
  /\ (UnfinishedTurn(s) \/ InFlight(s))
  /\ s.observed
  /\ t = [s EXCEPT !.observed = FALSE]
Restart(s, t) ==
  /\ (UnfinishedTurn(s) \/ InFlight(s))
  /\ t = [s EXCEPT !.observed = FALSE,
                    !.delivery.status = IF @ = "submitted" THEN "uncertain" ELSE @]
ReadRunning(s, t) ==
  /\ CurrentTurn(s, s.invocation, s.environment, s.turn.id)
  /\ UnfinishedTurn(s) /\ s.actualTurn.id = s.turn.id /\ s.actualTurn.status = "running"
  /\ t = [s EXCEPT !.observed = TRUE, !.turn.status = "running"]
ReadStreamEnded(s, t) ==
  /\ UnfinishedTurn(s) /\ s.actualTurn.id = s.turn.id /\ s.actualTurn.status \in TerminalResults
  /\ t = [s EXCEPT !.observed = TRUE, !.turn.status = "ended_unread"]

\* The stop's recorded cause, not a terminal string, determines whether
\* interruption created a recovery obligation.
RequestOwnerStop(s, t) ==
  /\ (Open(s) \/ s.lifetime = "returned")
  /\ t = [s EXCEPT !.lifetime = "stopped",
      !.stop = IF UnfinishedTurn(s) THEN "owner_requested" ELSE "none",
      !.delivery = IF @.status = "planned" THEN NoDelivery ELSE @]
ConfirmWedgeAndRequestStop(s, t) ==
  /\ Authorized(s) /\ s.recovery /\ s.observed /\ s.available
  /\ s.turn.status = "running" /\ s.actualTurn.status = "running"
  /\ s.call = 0 /\ ~Pending(s) /\ s.stop = "none"
  /\ t = [s EXCEPT !.stop = "controller_requested"]

ProviderEnd(s,t) ==
  /\ s.actualTurn.status = "running"
  /\ \E result \in TerminalResults:
       t = [s EXCEPT !.actualTurn.status = result]

EndTurn(s, invocation, environment, id, result) ==
  IF CurrentTurn(s, invocation, environment, id) /\ UnfinishedTurn(s) /\
     s.actualTurn.id = id /\ s.actualTurn.status = result /\ result \in TerminalResults
  THEN LET outcome == IF s.stop = "owner_requested" \/ result = "owner_stopped"
                      THEN "owner_stopped"
                      ELSE IF result = "interrupted" /\ s.stop = "controller_requested"
                           THEN "failed" ELSE result
       IN [s EXCEPT !.turn.status = outcome, !.observed = TRUE, !.stop = "none",
              !.lifetime = IF @ = "completed" \/ @ = "stopped" THEN @
                          ELSE IF outcome = "owner_stopped" THEN "stopped"
                          ELSE IF outcome = "healthy" /\ s.mode # "driven" THEN "returned"
                          ELSE @]
  ELSE s

ReadTerminal(s, t) ==
  /\ UnfinishedTurn(s)
  /\ s.actualTurn.status \in TerminalResults
  /\ t = EndTurn(s, s.invocation, s.environment, s.turn.id, s.actualTurn.status)

\* Owner configuration is independent of transport. Pausing does not erase an
\* uncertain send or undo a provider acceptance; it suspends new actions.
OwnerPause(s, t) ==
  /\ Open(s) /\ ~s.paused
  /\ t = [s EXCEPT !.paused = TRUE]
OwnerResume(s, t) ==
  /\ s.paused /\ t = [s EXCEPT !.paused = FALSE]
OwnerRecoverySetting(s, t) ==
  /\ Open(s) /\ ~Pending(s)
  /\ t = [s EXCEPT !.recovery = ~@]
DependencyObservation(s, t) ==
  /\ Open(s) /\ t = [s EXCEPT !.available = ~@]

\* A claimant may appear before the app has a message receipt, and even
\* before the invocation is known. Claiming does not create an invocation,
\* change its mode or supply a browser receipt.
Claim(s, t) ==
  /\ ~s.held /\ ~s.paused /\ s.lifetime \notin {"stopped","completed"}
  /\ s.generation < MaxClaims /\ s.call = 0
  /\ t = [s EXCEPT !.held = TRUE, !.generation = @ + 1, !.handoffEligible = FALSE]
ObserveIdleLease(s, t) ==
  /\ s.held /\ s.call = 0 /\ ~s.handoffEligible
  /\ t = [s EXCEPT !.handoffEligible = TRUE]
ExplicitHandoff(s, t) ==
  /\ s.held /\ s.handoffEligible /\ s.call = 0 /\ s.generation < MaxClaims
  /\ ~s.paused /\ ~Pending(s)
  /\ t = [s EXCEPT !.generation = @ + 1, !.handoffEligible = FALSE]

\* One representative admitted call per lineage. Its exact owner, invocation,
\* environment and turn are retained until it settles. The absence test means
\* that every admitted call in the real lineage has settled.
Admit(s, generation) ==
  IF s.held /\ generation = s.generation /\ s.call = 0 /\ ~s.paused /\
     s.lifetime \notin {"completed","stopped"}
  THEN [s EXCEPT !.call = generation, !.callInvocation = s.invocation,
                   !.callEnvironment = s.environment, !.callTurn = 0,
                   !.handoffEligible = FALSE]
  ELSE s
AdmitCall(s,t) == t = Admit(s,s.generation)
SettleCall(s,t) ==
  /\ s.call # 0
  /\ t = [s EXCEPT !.call = 0, !.callInvocation = 0, !.callEnvironment = 0, !.callTurn = 0]
Done(s,generation) ==
  IF s.held /\ generation = s.generation /\ s.call = 0 /\ ~s.paused /\ ~InFlight(s) /\ s.stop = "none"
  THEN [s EXCEPT !.held = FALSE, !.lifetime = "completed", !.handoffEligible = FALSE,
                 !.delivery = IF @.status = "planned" THEN NoDelivery ELSE @]
  ELSE s
WorkerDone(s,t) == t = Done(s,s.generation)

\* Deliberately exercise delayed events from earlier generations, turns,
\* conversations and invocations, not merely a correct-key input.
StaleEvidence(s,t) ==
  /\ s.serial > 0
  /\ \/ t = Receipt(s, s.invocation, s.environment, s.serial - 1, TRUE)
     \/ t = Receipt(s, s.invocation - 1, s.environment, s.serial, TRUE)
     \/ t = Receipt(s, s.invocation, s.environment - 1, s.serial, TRUE)
     \/ t = EndTurn(s, s.invocation, s.environment, s.turn.id - 1, "healthy")
     \/ t = EndTurn(s, s.invocation - 1, s.environment, s.turn.id, "failed")
     \/ t = EndTurn(s, s.invocation, s.environment - 1, s.turn.id, "exhausted")
     \/ t = Admit(s,s.generation - 1)
     \/ t = Done(s,s.generation - 1)

Next ==
  \/ ActivateLocal(execution,execution') \/ OwnerMessage(execution,execution')
  \/ ScheduleDue(execution,execution') \/ ExplicitAdoption(execution,execution')
  \/ Plan(execution,execution') \/ Submit(execution,execution')
  \/ LoseReceipt(execution,execution') \/ ReadReceipt(execution,execution')
  \/ ProviderAccept(execution,execution') \/ ProviderRefuse(execution,execution')
  \/ ObserverLost(execution,execution') \/ Restart(execution,execution')
  \/ ReadRunning(execution,execution') \/ ReadStreamEnded(execution,execution')
  \/ RequestOwnerStop(execution,execution') \/ ConfirmWedgeAndRequestStop(execution,execution')
  \/ ProviderEnd(execution,execution') \/ ReadTerminal(execution,execution')
  \/ OwnerPause(execution,execution') \/ OwnerResume(execution,execution')
  \/ OwnerRecoverySetting(execution,execution') \/ DependencyObservation(execution,execution')
  \/ Claim(execution,execution') \/ ObserveIdleLease(execution,execution')
  \/ ExplicitHandoff(execution,execution') \/ AdmitCall(execution,execution')
  \/ SettleCall(execution,execution') \/ WorkerDone(execution,execution')
  \/ StaleEvidence(execution,execution')

Spec == Init /\ [][Next]_execution

TypeOK ==
  LET s == execution IN
  /\ s.invocation \in 0..MaxInvocations /\ s.mode \in Modes \cup {"none"}
  /\ s.lifetime \in Lifetimes /\ s.paused \in BOOLEAN /\ s.recovery \in BOOLEAN
  /\ s.available \in BOOLEAN /\ s.observed \in BOOLEAN /\ s.bound \in BOOLEAN
  /\ s.environment \in 0..MaxEnvironments /\ s.generation \in 0..MaxClaims
  /\ s.held \in BOOLEAN /\ s.handoffEligible \in BOOLEAN
  /\ s.call \in 0..MaxClaims /\ s.callInvocation \in 0..MaxInvocations
  /\ s.callEnvironment \in 0..MaxEnvironments /\ s.callTurn \in 0..MaxMessages
  /\ s.serial \in 0..MaxMessages /\ s.accepted \subseteq s.providerAccepted
  /\ s.providerAccepted \subseteq 1..s.serial /\ s.provider \in ProviderStates
  /\ s.actualTurn.status \in TurnStates /\ s.actualTurn.id \in 0..s.serial
  /\ s.occurrence \in 0..s.lastOccurrence /\ s.lastOccurrence \in 0..MaxInvocations
  /\ s.turn.status \in TurnStates /\ s.delivery.status \in DeliveryStates
  /\ s.delivery.purpose \in Purposes /\ s.stop \in StopStates
  /\ s.turn.id \in 0..s.serial /\ s.delivery.id \in 0..s.serial
  /\ s.turn.invocation \in 0..s.invocation /\ s.delivery.invocation \in 0..s.invocation
  /\ s.turn.environment \in 0..s.environment /\ s.delivery.environment \in 0..s.environment

IdentitySafety ==
  LET s == execution IN
  /\ s.turn.id # 0 => s.turn.id \in s.accepted /\ s.turn.invocation = s.invocation
  /\ s.delivery.id # 0 => s.delivery.invocation = s.invocation /\ s.delivery.environment = s.environment
  /\ Pending(s) => s.delivery.id # 0 /\ s.delivery.id \notin s.accepted
  /\ s.delivery.status = "accepted" => s.delivery.id \in s.accepted /\ s.turn.id = s.delivery.id
  /\ UnfinishedTurn(s) => s.bound /\ s.turn.environment = s.environment
  /\ s.call # 0 => s.held /\ s.generation = s.call /\
                   s.invocation = s.callInvocation /\ s.environment = s.callEnvironment
  /\ s.held => s.generation # 0
  /\ s.actualTurn.id # 0 => s.actualTurn.id \in s.providerAccepted /\ s.actualTurn.invocation = s.invocation
  /\ s.provider = "accepted" => s.delivery.id \in s.providerAccepted
  /\ s.provider = "in_flight" => InFlight(s) /\ s.delivery.id \notin s.providerAccepted
  /\ s.provider = "refused" => InFlight(s) /\ s.delivery.id \notin s.providerAccepted

NoDuplicateAcceptedRequest ==
  [][LET s == execution IN
      /\ s.accepted \subseteq execution'.accepted
      /\ s.providerAccepted \subseteq execution'.providerAccepted
      /\ (execution'.providerAccepted # s.providerAccepted =>
          execution'.providerAccepted \ s.providerAccepted = {execution'.actualTurn.id}
          /\ execution'.actualTurn.id \notin s.providerAccepted)
      /\ (execution'.accepted # s.accepted =>
          (execution'.accepted \ s.accepted = {execution'.turn.id}
            /\ execution'.turn.id \notin s.accepted))]_execution

NoUnauthorizedDispatch ==
  [][LET s == execution IN
      (execution'.delivery.status = "submitted" /\ s.delivery.status # "submitted") =>
      /\ Authorized(s) /\ s.available /\ s.observed /\ s.call = 0
      /\ s.delivery.status = "planned" /\ ~UnfinishedTurn(s)
      /\ s.actualTurn.status # "running" /\ s.delivery.id \notin s.providerAccepted
      /\ s.stop = "none"
      /\ execution'.delivery.id = s.delivery.id]_execution

OnlyDriverGetsNormalTurns ==
  [][LET s == execution IN
      (execution'.delivery.id # s.delivery.id /\ execution'.delivery.purpose = "normal") =>
      /\ s.mode = "driven" /\ s.turn.status = "healthy" /\ Open(s)
      /\ execution'.invocation = s.invocation]_execution

RecoveryIsSameInvocation ==
  [][LET s == execution IN
      (execution'.delivery.id # s.delivery.id /\ execution'.delivery.purpose \in {"recovery","replacement"}) =>
      /\ s.recovery /\ Open(s) /\ s.observed
      /\ s.turn.status \in {"interrupted","failed","exhausted"}
      /\ execution'.invocation = s.invocation /\ execution'.mode = s.mode
      /\ execution'.occurrence = s.occurrence]_execution

NeverAbandonUncertainSend ==
  [][LET s == execution IN
      InFlight(s) =>
       /\ execution'.invocation = s.invocation /\ execution'.environment = s.environment
       /\ (execution'.delivery.id = s.delivery.id \/
            (execution'.lifetime = "stopped" /\ execution'.delivery = NoDelivery /\ s.provider = "refused"))
     ]_execution

NoReplaceLiveCall ==
  [][LET s == execution IN
      s.call # 0 => execution'.generation = s.generation /\ execution'.environment = s.environment
                      /\ execution'.invocation = s.invocation /\ execution'.held]_execution

WorkerCompletionIsExplicit ==
  [][(execution'.lifetime = "completed" /\ execution.lifetime # "completed") =>
      execution.held /\ execution.call = 0 /\ ~InFlight(execution)
      /\ ~execution'.held /\ execution'.invocation = execution.invocation]_execution

NoAutomaticNewInvocation ==
  [][execution'.invocation # execution.invocation =>
      CanActivate(execution) /\ execution'.invocation = execution.invocation + 1]_execution

NoScheduleOverlap ==
  [][(execution'.lastOccurrence # execution.lastOccurrence /\ Open(execution)) =>
      execution'.invocation = execution.invocation /\ execution'.occurrence = execution.occurrence]_execution

NoNewAuthorityFromClaim ==
  [][(execution'.generation # execution.generation) =>
      execution'.invocation = execution.invocation /\ execution'.mode = execution.mode
      /\ execution'.occurrence = execution.occurrence]_execution

ProviderTruth ==
  LET s == execution IN
  /\ s.turn.status = "running" => s.turn.id = s.actualTurn.id
  /\ s.turn.status \in TerminalResults => s.turn.id = s.actualTurn.id \/ Pending(s)
  /\ s.delivery.status = "uncertain" => PurposeFor(View(s)) = "none"
  /\ s.actualTurn.status = "running" => PurposeFor(View(s)) = "none"

RefuseStaleEvidence ==
  LET s == execution IN
  /\ Receipt(s, s.invocation - 1, s.environment, s.delivery.id, TRUE) = s
  /\ Receipt(s, s.invocation, s.environment - 1, s.delivery.id, TRUE) = s
  /\ Receipt(s, s.invocation, s.environment, s.delivery.id - 1, TRUE) = s
  /\ EndTurn(s, s.invocation - 1, s.environment, s.turn.id, "failed") = s
  /\ EndTurn(s, s.invocation, s.environment - 1, s.turn.id, "exhausted") = s
  /\ EndTurn(s, s.invocation, s.environment, s.turn.id - 1, "healthy") = s
  /\ Admit(s,s.generation - 1) = s /\ Done(s,s.generation - 1) = s

ModeOrder == <<"interactive","one_shot","driven">>
ExportInit ==
  /\ execution = Initial
  /\ \A m \in 1..Len(ModeOrder): \A r \in BOOLEAN: \A o \in 1..Len(BoundaryOutcomes):
       PrintT(<<"EXECUTION_BOUNDARY", ModeOrder[m], IF r THEN "yes" ELSE "no",
                BoundaryOutcomes[o], BoundaryDecision(ModeOrder[m],r,BoundaryOutcomes[o])>>)
ExportNext == UNCHANGED execution
=============================================================================
