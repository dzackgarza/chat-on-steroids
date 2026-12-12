------------------------------- MODULE OneShot -------------------------------
EXTENDS Naturals, Sequences

VARIABLES permitted, lifetime, bodies, journal, dispatched, final
vars == <<permitted, lifetime, bodies, journal, dispatched, final>>
live == lifetime = "live"

Owner == [caller |-> 1, account |-> 1, generation |-> 1, invocation |-> 1]
Requests == [caller : 1..2, account : 1..2, generation : 1..2, invocation : 1..2]
Authorized(r) == permitted /\ r = Owner
Operations == {"a", "b"}
Parents == 1..3
Current == Len(journal) + 1
Busy == live /\ final < Current

Message == INSTANCE MessageState WITH observation <- final

Init ==
  /\ permitted \in BOOLEAN
  /\ lifetime = "live"
  /\ bodies = {1}
  /\ journal = <<>>
  /\ dispatched = <<1>>
  /\ final = 0

Decision(r, p, op, sameInstruction) ==
  IF ~Authorized(r) THEN <<"denied">>
  ELSE IF op \in {journal[i] : i \in DOMAIN journal}
    THEN IF p \in DOMAIN journal /\ journal[p] = op /\ sameInstruction
         THEN <<"receipt", op>> ELSE <<"conflict">>
  ELSE IF ~live THEN <<"unavailable">>
  ELSE IF p \in DOMAIN journal THEN <<"stale", journal[p]>>
  ELSE IF p # final THEN <<"stale">>
  ELSE <<"accept", op>>

Release(r) ==
  IF ~Authorized(r) THEN "denied"
  ELSE IF Busy THEN "busy" ELSE "released"

Read(r) ==
  IF ~Authorized(r) THEN <<"denied">>
  ELSE IF live THEN <<journal, bodies>> ELSE <<journal, "unavailable">>

Reserve ==
  /\ \E r \in Requests, p \in Parents, op \in Operations :
       /\ Decision(r, p, op, TRUE) = <<"accept", op>>
       /\ journal' = Append(journal, op)
       /\ bodies' = bodies \cup {p + 1}
  /\ UNCHANGED <<permitted, lifetime, dispatched, final>>

Dispatch ==
  /\ live /\ permitted /\ Len(dispatched) < Current
  /\ dispatched' = Append(dispatched, Current)
  /\ UNCHANGED <<permitted, lifetime, bodies, journal, final>>

Observe ==
  /\ Busy /\ Len(dispatched) = Current
  /\ \E o \in [source : {"no terminal evidence", "message_stream_complete"},
              candidate : Message!Candidates, canonical : {"deferral", "empty"},
              authorizedResolution : {FALSE}] :
       LET result == Message!Result(o)
       IN final' = IF result.terminal /\ result.finalRecord THEN Current ELSE final
  /\ UNCHANGED <<permitted, lifetime, bodies, journal, dispatched>>

Forget(reason) ==
  /\ live
  /\ lifetime' = reason /\ bodies' = {}
  /\ UNCHANGED <<permitted, journal, dispatched, final>>

Next ==
  \/ Reserve \/ Dispatch \/ Observe
  \/ (\E r \in Requests : Release(r) = "released" /\ Forget("released"))
  \/ Forget("exit")
  \/ /\ permitted' = ~permitted
     /\ UNCHANGED <<lifetime, bodies, journal, dispatched, final>>

Spec == Init /\ [][Next]_vars

Access ==
  /\ \A r \in Requests :
       r # Owner \/ ~permitted =>
         /\ Read(r) = <<"denied">> /\ Release(r) = "denied"
         /\ \A p \in Parents, op \in Operations :
              Decision(r, p, op, TRUE) = <<"denied">>
  /\ permitted /\ Busy => Release(Owner) = "busy"
  /\ permitted /\ ~Busy => Release(Owner) = "released"
  /\ bodies = (IF live THEN 1..Current ELSE {})
  /\ permitted /\ ~live => Read(Owner) = <<journal, "unavailable">>

OneWinner ==
  /\ Current \in Parents /\ final \in 0..Len(dispatched)
  /\ \A i, j \in DOMAIN journal : journal[i] = journal[j] => i = j
  /\ \A i \in DOMAIN dispatched : dispatched[i] = i /\ i <= Current
  /\ permitted =>
       /\ \A p \in DOMAIN journal :
            /\ Decision(Owner, p, journal[p], TRUE) = <<"receipt", journal[p]>>
            /\ Decision(Owner, p, journal[p], FALSE) = <<"conflict">>
       /\ \A op \in Operations \ {journal[i] : i \in DOMAIN journal}, p \in Parents :
            /\ live /\ p \in DOMAIN journal => Decision(Owner, p, op, TRUE) = <<"stale", journal[p]>>
            /\ (Decision(Owner, p, op, TRUE) = <<"accept", op>>) <=>
                 (live /\ final = Current /\ p = Current)

NoReplay ==
  [][ /\ journal' # journal => live /\ permitted /\ final = Current
                               /\ SubSeq(journal', 1, Len(journal)) = journal
      /\ dispatched' # dispatched => live /\ permitted /\ Len(dispatched) < Current
      /\ live /\ lifetime' = "released" => permitted /\ ~Busy
      /\ ~live => UNCHANGED <<lifetime, bodies, journal, dispatched, final>> ]_vars
==============================================================================
