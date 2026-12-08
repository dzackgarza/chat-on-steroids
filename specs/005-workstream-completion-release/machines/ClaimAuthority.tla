------------------------- MODULE ClaimAuthority -------------------------
EXTENDS Naturals, Sequences, FiniteSets, TLC

\* Authority of one execution, independent of the assignment's disposition.
\* Facts are observed under the same serialization lock as the transition.
Phases == <<"active", "advancing", "recovering", "archiving", "opening", "blocked", "paused">>
Ordinary == <<"active", "advancing", "recovering">>
Identities == <<"malformed", "unrecognized", "superseded", "current">>
Flags == <<"no", "yes">>
SetOf(xs) == {xs[i] : i \in 1..Len(xs)}
States == [phase: SetOf(Phases), released: SetOf(Flags)]
IsOrdinary(p) == p \in SetOf(Ordinary)

Eq(field, value) == <<field, <<value>>>>
In(field, values) == <<field, values>>
\* Ordered rules; "=" preserves a field. Rotate requests a new opaque claim.
Rule(op, when, result, phase, released, rotate) ==
  <<op, when, result, phase, released, rotate>>
Refuse(op, when, result) == Rule(op, when, result, "=", "=", "no")

PhaseRules == <<
  <<"restore_legacy_block", <<"blocked">>, "active", "yes">>,
  <<"turn_advance", Ordinary, "advancing", "no">>,
  <<"turn_recover", Ordinary, "recovering", "no">>,
  <<"scheduled_rollover", <<"recovering">>, "opening", "no">>,
  <<"turn_park", Ordinary, "active", "no">>,
  <<"terminal_recover", <<"active", "advancing", "recovering", "blocked">>, "recovering", "no">>,
  <<"configure", <<"active", "advancing", "recovering", "archiving", "blocked">>, "active", "yes">>,
  <<"pause", Phases, "paused", "yes">>,
  <<"resume", <<"paused">>, "active", "yes">>,
  <<"replace_unbound", <<"active", "recovering", "blocked">>, "opening", "no">>,
  <<"replace_bound", <<"active", "advancing", "recovering", "blocked">>, "archiving", "no">>,
  <<"recover_now", <<"active", "advancing", "blocked">>, "recovering", "no">>,
  <<"prepare_archive_recovery", <<"active", "blocked">>, "blocked", "no">>,
  <<"unbound_terminal_replace", <<"active", "blocked">>, "opening", "no">>,
  <<"archive_disabled", <<"archiving">>, "recovering", "no">>,
  <<"blocked_replace", <<"blocked">>, "opening", "no">>,
  <<"blocked_archive", <<"blocked">>, "archiving", "no">>,
  <<"missing_conversation", <<"recovering">>, "blocked", "no">>,
  <<"provisional_replace", <<"recovering">>, "opening", "no">>,
  <<"recovery_exhausted", <<"recovering">>, "archiving", "no">>,
  <<"delivery_failure", <<"advancing">>, "recovering", "no">>,
  <<"recovery_delivered", <<"recovering", "advancing">>, "active", "no">>,
  <<"action_blocked", Phases, "blocked", "no">>,
  <<"archive_finished", <<"archiving">>, "opening", "no">>,
  <<"reopen_unsent", <<"active">>, "opening", "no">>
>>
PhaseRule(p) ==
  Rule(p[1], <<In("phase", p[2]), In("released", IF p[4] = "yes" THEN Flags ELSE <<"no">>)>>,
       "transitioned", p[3], "=", "no")

Rules == <<
  Refuse("admit", <<Eq("identity", "malformed")>>, "WORKSTREAM_CLAIM_MALFORMED"),
  Refuse("admit", <<Eq("identity", "unrecognized")>>, "WORKSTREAM_CLAIM_UNRECOGNIZED"),
  Refuse("admit", <<Eq("identity", "superseded")>>, "WORKSTREAM_CLAIM_SUPERSEDED"),
  Refuse("admit", <<Eq("released", "yes")>>, "WORKSTREAM_CLAIM_RELEASED"),
  Refuse("admit", <<Eq("phase", "opening")>>, "WORKSTREAM_OPENING"),
  Refuse("admit", <<Eq("phase", "archiving")>>, "WORKSTREAM_ARCHIVING"),
  Refuse("admit", <<Eq("phase", "blocked")>>, "WORKSTREAM_BLOCKED"),
  Refuse("admit", <<Eq("phase", "paused")>>, "WORKSTREAM_PAUSED"),
  Refuse("admit", <<Eq("busy", "yes")>>, "WORKSTREAM_BUSY"),
  Rule("admit", <<Eq("identity", "current"), Eq("released", "no"), In("phase", Ordinary), Eq("busy", "no"), Eq("pending", "yes")>>, "admitted", "=", "=", "no"),
  Rule("admit", <<Eq("identity", "current"), Eq("released", "no"), In("phase", Ordinary), Eq("busy", "no")>>, "admitted", "active", "no", "no"),
  Refuse("continue", <<Eq("released", "yes"), Eq("capacity", "no")>>, "capacity"),
  Refuse("continue", <<Eq("phase", "archiving")>>, "unavailable"),
  Refuse("continue", <<Eq("busy", "yes")>>, "running"),
  Refuse("continue", <<Eq("released", "no"), In("phase", <<"active", "advancing", "recovering", "paused">>), Eq("idle", "no")>>, "grace"),
  Rule("continue", <<>>, "claimed", "active", "no", "yes"),
  Refuse("handoff", <<Eq("released", "yes")>>, "unavailable"),
  Refuse("handoff", <<In("phase", <<"opening", "archiving">>)>>, "unavailable"),
  Refuse("handoff", <<Eq("busy", "yes")>>, "running"),
  Refuse("handoff", <<Eq("idle", "no")>>, "grace"),
  Rule("handoff", <<>>, "eligible", "=", "=", "no"),
  Refuse("done", <<In("identity", <<"malformed", "unrecognized", "superseded">>)>>, "not_current"),
  Rule("done", <<Eq("released", "yes"), Eq("completion", "yes")>>, "already_done", "=", "=", "no"),
  Refuse("done", <<Eq("released", "yes")>>, "not_current"),
  Refuse("done", <<Eq("busy", "yes")>>, "busy"),
  Refuse("done", <<In("phase", <<"opening", "archiving", "blocked", "paused">>)>>, "transition_pending"),
  Refuse("done", <<Eq("pending", "yes")>>, "transition_pending"),
  Rule("done", <<>>, "completed", "active", "yes", "no"),
  Refuse("release", <<Eq("busy", "yes")>>, "busy"),
  Rule("release", <<>>, "released", "=", "yes", "no"),
  Rule("reserve", <<Eq("released", "yes")>>, "reserved", "opening", "no", "yes"),
  Rule("reserve", <<Eq("released", "no")>>, "reserved", "opening", "no", "no"),
  Rule("start", <<Eq("released", "yes")>>, "started", "active", "no", "yes"),
  Refuse("start", <<>>, "invalid_transition"),
  Rule("empty_slot", <<Eq("released", "yes")>>, "initialized", "active", "yes", "yes"),
  Refuse("empty_slot", <<>>, "invalid_transition")
>> \o [i \in 1..Len(PhaseRules) |-> PhaseRule(PhaseRules[i])]
   \o [i \in 1..Len(PhaseRules) |-> Refuse(PhaseRules[i][1], <<>>, "invalid_transition")]

Operations == {Rules[i][1] : i \in 1..Len(Rules)}
PhaseOperations == {PhaseRules[i][1] : i \in 1..Len(PhaseRules)}
Facts(identity, busy, capacity, idle, completion, pending) ==
  [identity |-> identity, busy |-> busy, capacity |-> capacity,
   idle |-> idle, completion |-> completion, pending |-> pending]
DefaultFacts == Facts("current", "no", "yes", "yes", "no", "no")
Contexts(op) ==
  CASE op = "admit" -> {Facts(i,b,"yes","yes","no",p) : i \in SetOf(Identities), b,p \in SetOf(Flags)}
    [] op = "continue" -> {Facts("current",b,c,t,"no","no") : b,c,t \in SetOf(Flags)}
    [] op = "handoff" -> {Facts("current",b,"yes",t,"no","no") : b,t \in SetOf(Flags)}
    [] op = "done" -> {Facts(i,b,"yes","yes",c,p) : i \in SetOf(Identities), b,c,p \in SetOf(Flags)}
    [] op = "release" -> {Facts("current",b,"yes","yes","no","no") : b \in SetOf(Flags)}
    [] OTHER -> {DefaultFacts}
Match(r, op, s, f) ==
  /\ r[1] = op
  /\ \A j \in 1..Len(r[2]):
        LET c == r[2][j]
            value == IF c[1] \in DOMAIN s THEN s[c[1]] ELSE f[c[1]]
        IN value \in SetOf(c[2])
Candidates(op,s,f) == {i \in 1..Len(Rules) : Match(Rules[i],op,s,f)}
Decide(op,s,f) ==
  LET matching == Candidates(op,s,f)
      i == CHOOSE k \in matching : \A j \in matching : k <= j
      r == Rules[i]
  IN [result |-> r[3],
      state |-> [phase |-> IF r[4] = "=" THEN s.phase ELSE r[4],
                 released |-> IF r[5] = "=" THEN s.released ELSE r[5]],
      rotate |-> r[6]]

VARIABLE state
Init == state \in States
Next == \E op \in Operations: \E f \in Contexts(op) : state' = Decide(op,state,f).state
Spec == Init /\ [][Next]_state

\* Include all persisted combinations, not only states reached by a new start.
Total == \A op \in Operations: \A f \in Contexts(op) : Candidates(op,state,f) # {}
Typed == state \in States
RefusalIsNoop ==
  \A op \in Operations: \A f \in Contexts(op):
    LET d == Decide(op,state,f)
    IN d.result \notin {"admitted","claimed","eligible","already_done","completed","released","reserved","started","initialized","transitioned"}
       => d.state = state /\ d.rotate = "no"
AdmissionSafety ==
  \A f \in Contexts("admit"):
    LET d == Decide("admit",state,f)
    IN /\ (d.result = "admitted") <=>
           (f.identity = "current" /\ state.released = "no" /\ IsOrdinary(state.phase) /\ f.busy = "no")
       /\ d.rotate = "no"
       /\ (d.result = "admitted" => d.state = IF f.pending = "yes" THEN state ELSE [phase |-> "active", released |-> "no"])
AdmissionReason ==
  \A f \in Contexts("admit"):
    Decide("admit",state,f).result =
      CASE f.identity = "malformed" -> "WORKSTREAM_CLAIM_MALFORMED"
        [] f.identity = "unrecognized" -> "WORKSTREAM_CLAIM_UNRECOGNIZED"
        [] f.identity = "superseded" -> "WORKSTREAM_CLAIM_SUPERSEDED"
        [] state.released = "yes" -> "WORKSTREAM_CLAIM_RELEASED"
        [] state.phase = "paused" -> "WORKSTREAM_PAUSED"
        [] state.phase = "blocked" -> "WORKSTREAM_BLOCKED"
        [] state.phase = "opening" -> "WORKSTREAM_OPENING"
        [] state.phase = "archiving" -> "WORKSTREAM_ARCHIVING"
        [] f.busy = "yes" -> "WORKSTREAM_BUSY"
        [] OTHER -> "admitted"
HandoffCandidateSafety ==
  \A f \in Contexts("handoff"):
    (Decide("handoff",state,f).result = "eligible") <=>
       (state.released = "no" /\ state.phase \notin {"archiving","opening"} /\
        f.busy = "no" /\ f.idle = "yes")
CompletionSafety ==
  \A f \in Contexts("done"):
    LET d == Decide("done",state,f)
    IN /\ (d.result = "completed") <=>
          (f.identity = "current" /\ state.released = "no" /\ IsOrdinary(state.phase) /\ f.busy = "no" /\ f.pending = "no")
       /\ (d.result = "already_done") <=>
          (f.identity = "current" /\ state.released = "yes" /\ f.completion = "yes")
       /\ (d.result = "completed" => d.state = [phase |-> "active", released |-> "yes"])
       /\ d.rotate = "no"
HandoffSafety ==
  \A f \in Contexts("continue"):
    LET d == Decide("continue",state,f)
    IN /\ (d.result = "claimed") <=>
          (state.phase # "archiving" /\ f.busy = "no" /\
            (state.released = "yes" => f.capacity = "yes") /\
            (state.released = "yes" \/ state.phase \in {"opening","blocked"} \/ f.idle = "yes"))
       /\ (d.result = "claimed" => d.rotate = "yes" /\ d.state = [phase |-> "active", released |-> "no"])
PhasePreservesAuthority ==
  \A op \in PhaseOperations:
    LET d == Decide(op,state,DefaultFacts)
    IN d.state.released = state.released /\ d.rotate = "no"
ReleaseSafety ==
  \A f \in Contexts("release"):
    LET d == Decide("release",state,f)
    IN /\ (d.result = "released") <=> (f.busy = "no")
       /\ (d.result = "released" => d.state.released = "yes" /\ d.state.phase = state.phase)
       /\ d.rotate = "no"
ReservationSafety ==
  LET d == Decide("reserve",state,DefaultFacts)
  IN /\ d.state = [phase |-> "opening", released |-> "no"]
     /\ (d.rotate = "yes") <=> (state.released = "yes")

\* Export the checked rules themselves, not a separately authored table.
ExportInit == /\ state = [phase |-> "active", released |-> "yes"]
              /\ PrintT(<<"CLAIM_PHASES",Phases>>)
              /\ PrintT(<<"CLAIM_RULE_COUNT",Len(Rules)>>)
              /\ PrintT(<<"CLAIM_CASE_COUNT",Cardinality(UNION {{<<s,op,f>> : s \in States, f \in Contexts(op)} : op \in Operations})>>)

              /\ PrintT(<<"CLAIM_IDENTITIES",Identities>>)
              /\ PrintT(<<"CLAIM_PHASE_EVENTS", [i \in 1..Len(PhaseRules) |-> PhaseRules[i][1]]>>)
              /\ \A i \in 1..Len(Rules): PrintT(<<"CLAIM_RULE",i,Rules[i]>>)
              /\ \A s \in States: \A op \in Operations: \A f \in Contexts(op):
                    LET d == Decide(op,s,f)
                    IN PrintT(<<"CLAIM_CASE",op,s.phase,s.released,f.identity,f.busy,
                               f.capacity,f.idle,f.completion,f.pending,
                               d.result,d.state.phase,d.state.released,d.rotate>>)

ExportNext == UNCHANGED state

=============================================================================
