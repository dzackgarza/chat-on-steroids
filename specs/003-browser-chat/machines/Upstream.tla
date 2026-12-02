------------------------------- MODULE Upstream -------------------------------
\* What the client knows about the ChatGPT backend, and the evidence that
\* sets each fact. The evidence is that of docs/chatgpt-backend-api.md: rate
\* limits 1 to 3 and the pin limit. Elapsed time gives "not known" and never
\* a good state (constitution II).

VARIABLES connection, session, history, sending, quota, pins, last

vars == <<connection, session, history, sending, quota, pins, last>>

Connections == {"available", "offline", "not known"}
Sessions == {"signed in", "sign-in necessary"}
Timed == {"open", "limited", "not known"}
Pins == {"open", "limit reached"}

Evidence == {
  "none",
  "a request was answered",
  "connection error: name resolution, refused or reset connection, TLS failure",
  "timeout",
  "the session was refused",
  "sign-in",
  "a body read answered 429 with Retry-After",
  "a body read answered 200",
  "conversation/init gave blocked_features with name send",
  "conversation/init gave no send block",
  "wham/usage gave rate_limit.limit_reached with reset_at",
  "wham/usage gave no reached limit",
  "the time of a limit passed",
  "a pin answered 429: You cannot pin more than 10 conversations",
  "a pins list has fewer than 10 chats"}

Init ==
  /\ connection = "not known"
  /\ session = "signed in"
  /\ history = "open"
  /\ sending = "open"
  /\ quota = "open"
  /\ pins = "open"
  /\ last = "none"

RequestAnswered ==
  /\ connection' = "available"
  /\ last' = "a request was answered"
  /\ UNCHANGED <<session, history, sending, quota, pins>>

ConnectionError ==
  /\ connection' = "offline"
  /\ last' = "connection error: name resolution, refused or reset connection, TLS failure"
  /\ UNCHANGED <<session, history, sending, quota, pins>>

Timeout ==
  /\ connection' = "not known"
  /\ last' = "timeout"
  /\ UNCHANGED <<session, history, sending, quota, pins>>

SessionRefused ==
  /\ session' = "sign-in necessary"
  /\ last' = "the session was refused"
  /\ UNCHANGED <<connection, history, sending, quota, pins>>

SignIn ==
  /\ session = "sign-in necessary"
  /\ session' = "signed in"
  /\ last' = "sign-in"
  /\ UNCHANGED <<connection, history, sending, quota, pins>>

HistoryLimited ==
  /\ history' = "limited"
  /\ last' = "a body read answered 429 with Retry-After"
  /\ UNCHANGED <<connection, session, sending, quota, pins>>

HistoryOpen ==
  /\ history' = "open"
  /\ last' = "a body read answered 200"
  /\ UNCHANGED <<connection, session, sending, quota, pins>>

SendingBlocked ==
  /\ sending' = "limited"
  /\ last' = "conversation/init gave blocked_features with name send"
  /\ UNCHANGED <<connection, session, history, quota, pins>>

SendingOpen ==
  /\ sending' = "open"
  /\ last' = "conversation/init gave no send block"
  /\ UNCHANGED <<connection, session, history, quota, pins>>

QuotaReached ==
  /\ quota' = "limited"
  /\ last' = "wham/usage gave rate_limit.limit_reached with reset_at"
  /\ UNCHANGED <<connection, session, history, sending, pins>>

QuotaOpen ==
  /\ quota' = "open"
  /\ last' = "wham/usage gave no reached limit"
  /\ UNCHANGED <<connection, session, history, sending, pins>>

\* The time of a timed limit passes. The limit becomes "not known". It is
\* "open" again only when a read shows it.
TimePasses ==
  /\ \/ history = "limited" /\ history' = "not known" /\ UNCHANGED <<sending, quota>>
     \/ sending = "limited" /\ sending' = "not known" /\ UNCHANGED <<history, quota>>
     \/ quota = "limited" /\ quota' = "not known" /\ UNCHANGED <<history, sending>>
  /\ last' = "the time of a limit passed"
  /\ UNCHANGED <<connection, session, pins>>

PinLimitReached ==
  /\ pins' = "limit reached"
  /\ last' = "a pin answered 429: You cannot pin more than 10 conversations"
  /\ UNCHANGED <<connection, session, history, sending, quota>>

PinLimitEnds ==
  /\ pins = "limit reached"
  /\ pins' = "open"
  /\ last' = "a pins list has fewer than 10 chats"
  /\ UNCHANGED <<connection, session, history, sending, quota>>

Next ==
  \/ RequestAnswered \/ ConnectionError \/ Timeout \/ SessionRefused \/ SignIn
  \/ HistoryLimited \/ HistoryOpen \/ SendingBlocked \/ SendingOpen
  \/ QuotaReached \/ QuotaOpen \/ TimePasses \/ PinLimitReached \/ PinLimitEnds

Spec == Init /\ [][Next]_vars

\* The one banner above the thread view, most severe first. A limit that is
\* "not known" keeps its banner with the text "not known since HH:MM".
Banner ==
  IF session = "sign-in necessary" THEN "Sign-in necessary"
  ELSE IF connection = "offline" THEN "Offline"
  ELSE IF history # "open" THEN "Rate-limited"
  ELSE IF sending # "open" THEN "Sending blocked"
  ELSE IF quota # "open" THEN "Quota reached"
  ELSE "none"

Banners == {"Sign-in necessary", "Offline", "Rate-limited", "Sending blocked",
            "Quota reached", "none"}

TypeOK ==
  /\ connection \in Connections
  /\ session \in Sessions
  /\ history \in Timed
  /\ sending \in Timed
  /\ quota \in Timed
  /\ pins \in Pins
  /\ last \in Evidence
  /\ Banner \in Banners

\* "Offline" needs a connection error. A timeout alone gives "not known".
OfflineNeedsConnectionError ==
  [][(connection' = "offline" /\ connection # "offline") =>
       last' = "connection error: name resolution, refused or reset connection, TLS failure"]_vars

\* A limit is "open" again only when a read shows it, never because its
\* time passed.
OpenNeedsRead ==
  [][/\ (history' = "open" /\ history # "open") => last' = "a body read answered 200"
     /\ (sending' = "open" /\ sending # "open") => last' = "conversation/init gave no send block"
     /\ (quota' = "open" /\ quota # "open") => last' = "wham/usage gave no reached limit"
     /\ (connection' = "available" /\ connection # "available") => last' = "a request was answered"]_vars
==============================================================================
