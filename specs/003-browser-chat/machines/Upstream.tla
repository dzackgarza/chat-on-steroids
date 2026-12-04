------------------------------- MODULE Upstream -------------------------------
EXTENDS TLC

VARIABLES local, connection, session, history, sending, quota, last

vars == <<local, connection, session, history, sending, quota, last>>

Locals == {"connected", "lost"}

Connections == {"available", "offline", "not known"}
Sessions == {"signed in", "sign-in necessary"}
Timed == {"open", "limited", "not known"}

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
  "the time of a limit passed"}

Init ==
  /\ local = "connected"
  /\ connection = "not known"
  /\ session = "signed in"
  /\ history = "open"
  /\ sending = "open"
  /\ quota = "open"
  /\ last = "none"

LocalConnectionLost ==
  /\ local' = "lost"
  /\ last' = "the event subscription of the interface dropped"
  /\ UNCHANGED <<connection, session, history, sending, quota>>

LocalConnectionRestored ==
  /\ local = "lost"
  /\ local' = "connected"
  /\ last' = "the event subscription of the interface connected again"
  /\ UNCHANGED <<connection, session, history, sending, quota>>

RequestAnswered ==
  /\ connection' = "available"
  /\ last' = "a request was answered"
  /\ UNCHANGED <<local, session, history, sending, quota>>

ConnectionError ==
  /\ connection' = "offline"
  /\ last' = "connection error: name resolution, refused or reset connection, TLS failure"
  /\ UNCHANGED <<local, session, history, sending, quota>>

Timeout ==
  /\ connection' = "not known"
  /\ last' = "timeout"
  /\ UNCHANGED <<local, session, history, sending, quota>>

SessionRefused ==
  /\ session' = "sign-in necessary"
  /\ last' = "the session was refused"
  /\ UNCHANGED <<local, connection, history, sending, quota>>

SignIn ==
  /\ session = "sign-in necessary"
  /\ session' = "signed in"
  /\ last' = "sign-in"
  /\ UNCHANGED <<local, connection, history, sending, quota>>

HistoryLimited ==
  /\ history' = "limited"
  /\ last' = "a body read answered 429 with Retry-After"
  /\ UNCHANGED <<local, connection, session, sending, quota>>

HistoryOpen ==
  /\ history' = "open"
  /\ last' = "a body read answered 200"
  /\ UNCHANGED <<local, connection, session, sending, quota>>

SendingBlocked ==
  /\ sending' = "limited"
  /\ last' = "conversation/init gave blocked_features with name send"
  /\ UNCHANGED <<local, connection, session, history, quota>>

SendingOpen ==
  /\ sending' = "open"
  /\ last' = "conversation/init gave no send block"
  /\ UNCHANGED <<local, connection, session, history, quota>>

QuotaReached ==
  /\ quota' = "limited"
  /\ last' = "wham/usage gave rate_limit.limit_reached with reset_at"
  /\ UNCHANGED <<local, connection, session, history, sending>>

QuotaOpen ==
  /\ quota' = "open"
  /\ last' = "wham/usage gave no reached limit"
  /\ UNCHANGED <<local, connection, session, history, sending>>

TimePasses ==
  /\ \/ history = "limited" /\ history' = "not known" /\ UNCHANGED <<sending, quota>>
     \/ sending = "limited" /\ sending' = "not known" /\ UNCHANGED <<history, quota>>
     \/ quota = "limited" /\ quota' = "not known" /\ UNCHANGED <<history, sending>>
  /\ last' = "the time of a limit passed"
  /\ UNCHANGED <<local, connection, session>>

Next ==
  \/ LocalConnectionLost \/ LocalConnectionRestored
  \/ RequestAnswered \/ ConnectionError \/ Timeout \/ SessionRefused \/ SignIn
  \/ HistoryLimited \/ HistoryOpen \/ SendingBlocked \/ SendingOpen
  \/ QuotaReached \/ QuotaOpen \/ TimePasses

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
