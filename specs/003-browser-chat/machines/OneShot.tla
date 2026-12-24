------------------------------- MODULE OneShot -------------------------------
EXTENDS Naturals, Sequences

VARIABLES permitted, holder, lifetime, bodies, journal, dispatched, failed, final
vars == <<permitted, holder, lifetime, bodies, journal, dispatched, failed, final>>
live == lifetime = "live"

Vacant == 0
Claims == 1..2
Owner == [execution |-> 1, account |-> 1, claim |-> holder, invocation |-> 1]
Requests == [execution : 1..2, account : 1..2, claim : Claims, invocation : 1..2]
Held == permitted /\ holder # Vacant
Authorized(r) == Held /\ r = Owner
Operations == {"a", "b"}
Parents == 1..3
Current == Len(journal) + 1
Busy == live /\ final < Current

Message == INSTANCE MessageState WITH observation <- final

Init ==
  /\ permitted \in BOOLEAN
  /\ holder = 1
  /\ lifetime = "live"
  /\ bodies = {1}
  /\ journal = <<>>
  /\ dispatched = <<1>>
  /\ failed = {}
  /\ final = 0

Used == {journal[i] : i \in DOMAIN journal} \cup {f.op : f \in failed}

Decision(r, p, op, sameInstruction) ==
  IF ~Authorized(r) THEN <<"denied">>
  ELSE IF op \in Used
    THEN IF /\ \/ p \in DOMAIN journal /\ journal[p] = op
               \/ [parent |-> p, op |-> op] \in failed
            /\ sameInstruction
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
  /\ UNCHANGED <<permitted, holder, lifetime, dispatched, failed, final>>

Dispatch ==
  /\ live /\ permitted /\ Len(dispatched) < Current
  /\ dispatched' = Append(dispatched, Current)
  /\ UNCHANGED <<permitted, holder, lifetime, bodies, journal, failed, final>>

Fail ==
  /\ Busy /\ journal # <<>>
  /\ failed' = failed \cup {[parent |-> Current - 1, op |-> journal[Current - 1]]}
  /\ journal' = SubSeq(journal, 1, Current - 2)
  /\ dispatched' = SubSeq(dispatched, 1, Current - 1)
  /\ bodies' = bodies \ {Current}
  /\ UNCHANGED <<permitted, holder, lifetime, final>>

Observe ==
  /\ Busy /\ Len(dispatched) = Current
  /\ \E o \in [source : {"no terminal evidence", "message_stream_complete"},
              candidate : Message!Candidates, canonical : {"deferral", "empty"},
              authorizedResolution : {FALSE}] :
       LET result == Message!Result(o)
       IN final' = IF result.terminal /\ result.finalRecord THEN Current ELSE final
  /\ UNCHANGED <<permitted, holder, lifetime, bodies, journal, dispatched, failed>>

Forget(reason) ==
  /\ live
  /\ lifetime' = reason /\ bodies' = {}
  /\ UNCHANGED <<permitted, holder, journal, dispatched, failed, final>>

End ==
  /\ holder # Vacant /\ holder' = Vacant
  /\ UNCHANGED <<permitted, lifetime, bodies, journal, dispatched, failed, final>>

Succeed ==
  /\ holder = Vacant /\ holder' = 2
  /\ UNCHANGED <<permitted, lifetime, bodies, journal, dispatched, failed, final>>

Next ==
  \/ End \/ Succeed
  \/ Reserve \/ Dispatch \/ Fail \/ Observe
  \/ (\E r \in Requests : Release(r) = "released" /\ Forget("released"))
  \/ Forget("exit")
  \/ /\ permitted' = ~permitted
     /\ UNCHANGED <<holder, lifetime, bodies, journal, dispatched, failed, final>>

Spec == Init /\ [][Next]_vars

Access ==
  /\ \A r \in Requests :
       r # Owner \/ ~Held =>
         /\ Read(r) = <<"denied">> /\ Release(r) = "denied"
         /\ \A p \in Parents, op \in Operations :
              Decision(r, p, op, TRUE) = <<"denied">>
  /\ Held /\ Busy => Release(Owner) = "busy"
  /\ Held /\ ~Busy => Release(Owner) = "released"
  /\ bodies = (IF live THEN 1..Current ELSE {})
  /\ Held /\ live => Read(Owner) = <<journal, bodies>>
  /\ Held /\ ~live => Read(Owner) = <<journal, "unavailable">>

OneWinner ==
  /\ Current \in Parents /\ final \in 0..Len(dispatched)
  /\ \A i, j \in DOMAIN journal : journal[i] = journal[j] => i = j
  /\ \A f \in failed, i \in DOMAIN journal : f.op # journal[i]
  /\ \A i \in DOMAIN dispatched : dispatched[i] = i /\ i <= Current
  /\ Held =>
       /\ \A p \in DOMAIN journal :
            /\ Decision(Owner, p, journal[p], TRUE) = <<"receipt", journal[p]>>
            /\ Decision(Owner, p, journal[p], FALSE) = <<"conflict">>
       /\ \A f \in failed :
            /\ Decision(Owner, f.parent, f.op, TRUE) = <<"receipt", f.op>>
            /\ Decision(Owner, f.parent, f.op, FALSE) = <<"conflict">>
       /\ \A op \in Operations \ Used, p \in Parents :
            /\ live /\ p \in DOMAIN journal => Decision(Owner, p, op, TRUE) = <<"stale", journal[p]>>
            /\ (Decision(Owner, p, op, TRUE) = <<"accept", op>>) <=>
                 (live /\ final = Current /\ p = Current)

NoReplay ==
  [][ /\ Len(journal') > Len(journal) => live /\ Held /\ final = Current
                               /\ SubSeq(journal', 1, Len(journal)) = journal
      /\ Len(dispatched') > Len(dispatched) => live /\ permitted /\ Len(dispatched) < Current
      /\ Len(journal') < Len(journal) => live /\ final < Current
                               /\ failed' = failed \cup {[parent |-> Len(journal), op |-> journal[Len(journal)]]}
      /\ failed \subseteq failed'
      /\ live /\ lifetime' = "released" => Held /\ ~Busy
      /\ holder' # holder => UNCHANGED <<lifetime, bodies, journal, dispatched, failed, final>>
      /\ ~live => UNCHANGED <<lifetime, bodies, journal, dispatched, failed, final>> ]_vars
==============================================================================
