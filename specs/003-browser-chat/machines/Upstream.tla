------------------------------- MODULE Upstream -------------------------------
EXTENDS TLC

VARIABLES local, connection, session, history, sending, quota, pins, last

vars == <<local, connection, session, history, sending, quota, pins, last>>

Locals == {"connected", "lost"}

Connections == {"available", "offline", "not known"}
Sessions == {"signed in", "sign-in necessary"}
Timed == {"open", "limited", "not known"}
Pins == {"open", "limit reached"}

Evidence == {
  "none",
  "the event subscription of the interface dropped",
  "the event subscription of the interface connected again",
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
  /\ local = "connected"
  /\ connection = "not known"
  /\ session = "signed in"
  /\ history = "open"
  /\ sending = "open"
  /\ quota = "open"
  /\ pins = "open"
  /\ last = "none"

LocalConnectionLost ==
  /\ local' = "lost"
  /\ last' = "the event subscription of the interface dropped"
  /\ UNCHANGED <<connection, session, history, sending, quota, pins>>

LocalConnectionRestored ==
  /\ local = "lost"
  /\ local' = "connected"
  /\ last' = "the event subscription of the interface connected again"
  /\ UNCHANGED <<connection, session, history, sending, quota, pins>>

RequestAnswered ==
  /\ connection' = "available"
  /\ last' = "a request was answered"
  /\ UNCHANGED <<local, session, history, sending, quota, pins>>

ConnectionError ==
  /\ connection' = "offline"
  /\ last' = "connection error: name resolution, refused or reset connection, TLS failure"
  /\ UNCHANGED <<local, session, history, sending, quota, pins>>

Timeout ==
  /\ connection' = "not known"
  /\ last' = "timeout"
  /\ UNCHANGED <<local, session, history, sending, quota, pins>>

SessionRefused ==
  /\ session' = "sign-in necessary"
  /\ last' = "the session was refused"
  /\ UNCHANGED <<local, connection, history, sending, quota, pins>>

SignIn ==
  /\ session = "sign-in necessary"
  /\ session' = "signed in"
  /\ last' = "sign-in"
  /\ UNCHANGED <<local, connection, history, sending, quota, pins>>

HistoryLimited ==
  /\ history' = "limited"
  /\ last' = "a body read answered 429 with Retry-After"
  /\ UNCHANGED <<local, connection, session, sending, quota, pins>>

HistoryOpen ==
  /\ history' = "open"
  /\ last' = "a body read answered 200"
  /\ UNCHANGED <<local, connection, session, sending, quota, pins>>

SendingBlocked ==
  /\ sending' = "limited"
  /\ last' = "conversation/init gave blocked_features with name send"
  /\ UNCHANGED <<local, connection, session, history, quota, pins>>

SendingOpen ==
  /\ sending' = "open"
  /\ last' = "conversation/init gave no send block"
  /\ UNCHANGED <<local, connection, session, history, quota, pins>>

QuotaReached ==
  /\ quota' = "limited"
  /\ last' = "wham/usage gave rate_limit.limit_reached with reset_at"
  /\ UNCHANGED <<local, connection, session, history, sending, pins>>

QuotaOpen ==
  /\ quota' = "open"
  /\ last' = "wham/usage gave no reached limit"
  /\ UNCHANGED <<local, connection, session, history, sending, pins>>

TimePasses ==
  /\ \/ history = "limited" /\ history' = "not known" /\ UNCHANGED <<sending, quota>>
     \/ sending = "limited" /\ sending' = "not known" /\ UNCHANGED <<history, quota>>
     \/ quota = "limited" /\ quota' = "not known" /\ UNCHANGED <<history, sending>>
  /\ last' = "the time of a limit passed"
  /\ UNCHANGED <<local, connection, session, pins>>

PinLimitReached ==
  /\ pins' = "limit reached"
  /\ last' = "a pin answered 429: You cannot pin more than 10 conversations"
  /\ UNCHANGED <<local, connection, session, history, sending, quota>>

PinLimitEnds ==
  /\ pins = "limit reached"
  /\ pins' = "open"
  /\ last' = "a pins list has fewer than 10 chats"
  /\ UNCHANGED <<local, connection, session, history, sending, quota>>

Next ==
  \/ LocalConnectionLost \/ LocalConnectionRestored
  \/ RequestAnswered \/ ConnectionError \/ Timeout \/ SessionRefused \/ SignIn
  \/ HistoryLimited \/ HistoryOpen \/ SendingBlocked \/ SendingOpen
  \/ QuotaReached \/ QuotaOpen \/ TimePasses \/ PinLimitReached \/ PinLimitEnds

Spec == Init /\ [][Next]_vars

Banner ==
  IF local = "lost" THEN "Local connection lost"
  ELSE IF session = "sign-in necessary" THEN "Sign-in necessary"
  ELSE IF connection = "offline" THEN "Offline"
  ELSE IF history # "open" THEN "Rate-limited"
  ELSE IF sending # "open" THEN "Sending blocked"
  ELSE IF quota # "open" THEN "Quota reached"
  ELSE "none"

Banners == {"Local connection lost", "Sign-in necessary", "Offline",
            "Rate-limited", "Sending blocked", "Quota reached", "none"}

BannerText ==
  "Local connection lost" :> "The interface lost the service; it connects again; sends are disabled until then. Source: AUI connection-state."
  @@ "Sign-in necessary" :> "The session ended; cached chats are readable; the sign-in step. No request was sent. Source: NEW, the service holds the session of its own transport."
  @@ "Offline" :> "A connection error stops all requests to the server since a time; cached chats are readable; sends are disabled. Source: NEW, the replica keeps chats readable with no connection."
  @@ "Rate-limited" :> "Full reads are limited until a time; cached chats are readable; sends are not affected. After the time: not known since HH:MM. Source: API rate limit 1."
  @@ "Sending blocked" :> "The account cannot send until a time; reads are not affected. After the time: not known since HH:MM. Source: API rate limit 2."
  @@ "Quota reached" :> "A quota window of the account is used up until its reset time; reads are not affected. After the time: not known since HH:MM. Source: API rate limit 3, limit_reached and reset_at."
  @@ "none" :> "No banner."

ASSUME DOMAIN BannerText = Banners

TypeOK ==
  /\ local \in Locals
  /\ connection \in Connections
  /\ session \in Sessions
  /\ history \in Timed
  /\ sending \in Timed
  /\ quota \in Timed
  /\ pins \in Pins
  /\ last \in Evidence
  /\ Banner \in Banners

OfflineNeedsConnectionError ==
  [][(connection' = "offline" /\ connection # "offline") =>
       last' = "connection error: name resolution, refused or reset connection, TLS failure"]_vars

OpenNeedsRead ==
  [][/\ (history' = "open" /\ history # "open") => last' = "a body read answered 200"
     /\ (sending' = "open" /\ sending # "open") => last' = "conversation/init gave no send block"
     /\ (quota' = "open" /\ quota # "open") => last' = "wham/usage gave no reached limit"
     /\ (connection' = "available" /\ connection # "available") => last' = "a request was answered"]_vars
==============================================================================
