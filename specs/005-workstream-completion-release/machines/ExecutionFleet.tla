--------------------------- MODULE ExecutionFleet ----------------------------
EXTENDS Naturals, FiniteSets, TLC

\* The local ExecutionLifecycle machine owns turn and delivery transitions.
\* This composition models only the resources shared between its lineages:
\* a named workstream's claim capacity, exclusive live conversation routing,
\* and authorization of a scheduled occurrence. A local step has no write
\* authority over its peers. Generations are local to a lineage.

CONSTANTS Slots, Routes, CapacityBound, EpochBound
VARIABLES slots, capacity, issued

vars == <<slots,capacity,issued>>
Empty == [claim |-> "free", generation |-> 0, invocation |-> 0,
          open |-> FALSE, conversation |-> 0, delivery |-> 0, call |-> 0,
          occurrence |-> 0]
Init ==
  /\ slots = [i \in Slots |-> Empty]
  /\ capacity = 1
  /\ issued = {}
Occupied(s) == s.claim \in {"reserved","held"}
Usage(ss) == Cardinality({i \in Slots : Occupied(ss[i])})
CanActivate(s) == ~s.open /\ s.delivery = 0 /\ s.call = 0
RouteAvailable(i,r) ==
  \A j \in Slots \ {i}: slots[j].conversation # r

SetCapacity ==
  /\ \E n \in 1..CapacityBound:
       /\ n >= Usage(slots) /\ capacity' = n
  /\ UNCHANGED <<slots,issued>>

Reserve(i) ==
  LET s == slots[i] IN
  /\ s.claim = "free" /\ Usage(slots) < capacity
  /\ s.generation < EpochBound
  /\ slots' = [slots EXCEPT ![i].claim = "reserved", ![i].generation = @ + 1]
  /\ UNCHANGED <<capacity,issued>>

Claim(i) ==
  LET s == slots[i] IN
  /\ s.claim = "reserved"
  /\ slots' = [slots EXCEPT ![i].claim = "held"]
  /\ UNCHANGED <<capacity,issued>>

Activate(i) ==
  LET s == slots[i] IN
  /\ CanActivate(s) /\ s.invocation < EpochBound
  /\ slots' = [slots EXCEPT ![i].open = TRUE, ![i].invocation = @ + 1,
                             ![i].occurrence = 0]
  /\ UNCHANGED <<capacity,issued>>

Due(i,n) ==
  LET s == slots[i] IN
  /\ n \in 1..EpochBound /\ n \notin issued
  /\ issued' = issued \cup {n}
  /\ slots' = IF CanActivate(s) /\ s.invocation < EpochBound
              THEN [slots EXCEPT ![i].open = TRUE, ![i].invocation = @ + 1,
                                  ![i].occurrence = n]
              ELSE slots
  /\ UNCHANGED capacity

\* Conversation ownership is established by the exact current invocation's
\* receipt, not by choosing any row with a matching conversation name.
Bind(i,epoch,r) ==
  /\ slots[i].open /\ slots[i].invocation = epoch
  /\ slots[i].conversation = 0 /\ RouteAvailable(i,r)
  /\ slots' = [slots EXCEPT ![i].conversation = r]
  /\ UNCHANGED <<capacity,issued>>

BeginDelivery(i) ==
  LET s == slots[i] IN
  /\ s.open /\ s.delivery = 0 /\ s.call = 0
  /\ slots' = [slots EXCEPT ![i].delivery = s.invocation]
  /\ UNCHANGED <<capacity,issued>>

Receipt(i,epoch) ==
  /\ epoch # 0 /\ slots[i].delivery = epoch /\ slots[i].invocation = epoch
  /\ slots' = [slots EXCEPT ![i].delivery = 0]
  /\ UNCHANGED <<capacity,issued>>

Admit(i,generation) ==
  /\ slots[i].claim = "held" /\ slots[i].generation = generation
  /\ slots[i].call = 0
  /\ slots' = [slots EXCEPT ![i].call = generation]
  /\ UNCHANGED <<capacity,issued>>

Settle(i) ==
  /\ slots[i].call # 0
  /\ slots' = [slots EXCEPT ![i].call = 0]
  /\ UNCHANGED <<capacity,issued>>

Release(i,generation) ==
  LET s == slots[i] IN
  /\ s.claim = "held" /\ s.generation = generation
  /\ s.call = 0 /\ s.delivery = 0
  /\ slots' = [slots EXCEPT ![i].claim = "free", ![i].open = FALSE,
                             ![i].conversation = 0]
  /\ UNCHANGED <<capacity,issued>>

ReturnToOwner(i) ==
  LET s == slots[i] IN
  /\ s.open /\ s.delivery = 0 /\ s.call = 0
  /\ slots' = [slots EXCEPT ![i].open = FALSE]
  /\ UNCHANGED <<capacity,issued>>

Replace(i) ==
  LET s == slots[i] IN
  /\ s.open /\ s.call = 0 /\ s.delivery = 0 /\ s.conversation # 0
  /\ s.claim = "held" /\ s.generation < EpochBound
  /\ slots' = [slots EXCEPT ![i].claim = "reserved", ![i].generation = @ + 1,
                             ![i].conversation = 0]
  /\ UNCHANGED <<capacity,issued>>

Next ==
  \/ SetCapacity
  \/ \E i \in Slots:
        \/ Reserve(i) \/ Claim(i) \/ Activate(i) \/ BeginDelivery(i)
        \/ Settle(i) \/ ReturnToOwner(i) \/ Replace(i)
        \/ \E n \in 1..EpochBound: Due(i,n) \/ Receipt(i,n) \/ Admit(i,n) \/ Release(i,n)
        \/ \E n \in 1..EpochBound, r \in Routes: Bind(i,n,r)

Spec == Init /\ [][Next]_vars
CapacitySafety == Usage(slots) <= capacity /\ capacity \in 1..CapacityBound
RouteSafety ==
  \A i,j \in Slots: (i # j /\ slots[i].conversation # 0) =>
                      slots[i].conversation # slots[j].conversation
OccurrenceSafety ==
  \A i,j \in Slots:
    /\ slots[i].occurrence # 0 => slots[i].occurrence \in issued
    /\ (i # j /\ slots[i].open /\ slots[j].open /\ slots[i].occurrence # 0) =>
         slots[i].occurrence # slots[j].occurrence
Fencing ==
  \A i \in Slots:
    /\ slots[i].call # 0 => slots[i].claim = "held" /\ slots[i].call = slots[i].generation
    /\ slots[i].delivery # 0 => slots[i].open /\ slots[i].delivery = slots[i].invocation
IsolatedStep ==
  [][Cardinality({i \in Slots : slots'[i] # slots[i]}) <= 1]_vars
NoLiveHandoff ==
  [][\A i \in Slots: slots[i].call # 0 =>
      slots'[i].generation = slots[i].generation /\ slots'[i].claim = "held"
      /\ slots'[i].invocation = slots[i].invocation /\ (slots[i].conversation # 0 => slots'[i].conversation = slots[i].conversation)
     ]_vars
NoPendingReplacement ==
  [][\A i \in Slots: slots[i].delivery # 0 =>
      slots'[i].invocation = slots[i].invocation /\ (Occupied(slots[i]) => slots'[i].generation = slots[i].generation)
     ]_vars
NoOccurrenceReissue == [][issued \subseteq issued']_vars
=============================================================================
