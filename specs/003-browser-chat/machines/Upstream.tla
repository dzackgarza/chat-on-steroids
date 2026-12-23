------------------------------- MODULE Upstream -------------------------------
EXTENDS TLC

VARIABLES local, connection, session, history, sending, held, sendRequest, last

vars == <<local, connection, session, history, sending, held, sendRequest, last>>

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
  "the time of a limit passed",
  "the retained send hold expired",
  "the owner requested a send"}

Init ==
  /\ local = "connected"
  /\ connection = "not known"
  /\ session = "signed in"
  /\ history = "open"
  /\ sending = "open"
  /\ held = FALSE
  /\ sendRequest = FALSE
  /\ last = "none"

LocalConnectionLost ==
  /\ local' = "lost"
  /\ last' = "the event subscription of the interface dropped"
  /\ UNCHANGED <<connection, session, history, sending, held, sendRequest>>

LocalConnectionRestored ==
  /\ local = "lost"
  /\ local' = "connected"
  /\ last' = "the event subscription of the interface connected again"
  /\ UNCHANGED <<connection, session, history, sending, held, sendRequest>>

RequestAnswered ==
  /\ connection' = "available"
  /\ last' = "a request was answered"
  /\ UNCHANGED <<local, session, history, sending, held, sendRequest>>

ConnectionError ==
  /\ connection' = "offline"
  /\ last' = "connection error: name resolution, refused or reset connection, TLS failure"
  /\ UNCHANGED <<local, session, history, sending, held, sendRequest>>

Timeout ==
  /\ connection' = "not known"
  /\ last' = "timeout"
  /\ UNCHANGED <<local, session, history, sending, held, sendRequest>>

SessionRefused ==
  /\ session' = "sign-in necessary"
  /\ last' = "the session was refused"
  /\ UNCHANGED <<local, connection, history, sending, held, sendRequest>>

SignIn ==
  /\ session = "sign-in necessary"
  /\ session' = "signed in"
  /\ last' = "sign-in"
  /\ UNCHANGED <<local, connection, history, sending, held, sendRequest>>

HistoryLimited ==
  /\ history' = "limited"
  /\ last' = "a body read answered 429 with Retry-After"
  /\ UNCHANGED <<local, connection, session, sending, held, sendRequest>>

HistoryOpen ==
  /\ history' = "open"
  /\ last' = "a body read answered 200"
  /\ UNCHANGED <<local, connection, session, sending, held, sendRequest>>

SendingBlocked ==
  /\ sending' = "limited"
  /\ held' = TRUE
  /\ last' = "conversation/init gave blocked_features with name send"
  /\ UNCHANGED <<local, connection, session, history, sendRequest>>

SendingOpen ==
  /\ sending' = "open"
  /\ last' = "conversation/init gave no send block"
  /\ UNCHANGED <<local, connection, session, history, held, sendRequest>>

TimePasses ==
  /\ \/ history = "limited" /\ history' = "not known" /\ UNCHANGED sending
     \/ sending = "limited" /\ sending' = "not known" /\ UNCHANGED history
  /\ last' = "the time of a limit passed"
  /\ UNCHANGED <<local, connection, session, held, sendRequest>>

\* The effective local deadline includes any margin and later calculated hold.
\* A negative provider response or provider-deadline expiry cannot clear it.
HoldExpires ==
  /\ held
  /\ sending # "limited"
  /\ held' = FALSE
  /\ last' = "the retained send hold expired"
  /\ UNCHANGED <<local, connection, session, history, sending, sendRequest>>

SendEligible == ~held /\ sending # "limited"

\* Toggle the occurrence bit for each explicit admitted send. This represents
\* the request occurrence, not the total count or an eventual provider reply.
OwnerSend ==
  /\ SendEligible
  /\ local = "connected"
  /\ session = "signed in"
  /\ connection # "offline"
  /\ sendRequest' = ~sendRequest
  /\ last' = "the owner requested a send"
  /\ UNCHANGED <<local, connection, session, history, sending, held>>

Next ==
  \/ LocalConnectionLost \/ LocalConnectionRestored
  \/ RequestAnswered \/ ConnectionError \/ Timeout \/ SessionRefused \/ SignIn
  \/ HistoryLimited \/ HistoryOpen \/ SendingBlocked \/ SendingOpen \/ TimePasses \/ HoldExpires \/ OwnerSend

Spec == Init /\ [][Next]_vars

Banner ==
  IF local = "lost" THEN "Local connection lost"
  ELSE IF session = "sign-in necessary" THEN "Sign-in necessary"
  ELSE IF connection = "offline" THEN "Offline"
  ELSE IF history # "open" THEN "Rate-limited"
  ELSE IF held \/ sending # "open" THEN "Sending blocked"
  ELSE "none"

Banners == {"Local connection lost", "Sign-in necessary", "Offline",
            "Rate-limited", "Sending blocked", "none"}

BannerText ==
  "Local connection lost" :> "The interface lost the service; it connects again; sends are disabled until then. Source: AUI connection-state."
  @@ "Sign-in necessary" :> "The session ended; cached chats are readable; the sign-in step. No request was sent. Source: NEW, the service holds the session of its own transport."
  @@ "Offline" :> "A connection error stops all requests to the server since a time; cached chats are readable; sends are disabled. Source: NEW, the replica keeps chats readable with no connection."
  @@ "Rate-limited" :> "Full reads are limited until a time; cached chats are readable; sends are not affected. After the time: not known since HH:MM. Source: API rate limit 1."
  @@ "Sending blocked" :> "The account cannot send until a time; reads are not affected. After the time: not known since HH:MM. Source: API rate limit 2."
  @@ "none" :> "No banner."

ASSUME DOMAIN BannerText = Banners

TypeOK ==
  /\ local \in Locals
  /\ connection \in Connections
  /\ session \in Sessions
  /\ history \in Timed
  /\ sending \in Timed
  /\ held \in BOOLEAN
  /\ sendRequest \in BOOLEAN
  /\ last \in Evidence
  /\ Banner \in Banners

OfflineNeedsConnectionError ==
  [][(connection' = "offline" /\ connection # "offline") =>
       last' = "connection error: name resolution, refused or reset connection, TLS failure"]_vars

OpenNeedsRead ==
  [][/\ (history' = "open" /\ history # "open") => last' = "a body read answered 200"
     /\ (sending' = "open" /\ sending # "open") => last' = "conversation/init gave no send block"
     /\ (connection' = "available" /\ connection # "available") => last' = "a request was answered"]_vars
RetainedHoldNeedsExpiry ==
  [][(held /\ ~held') => last' = "the retained send hold expired"]_vars

NoSendOnHoldExpiry ==
  [][(last' = "the retained send hold expired" /\ held /\ ~held') =>
       UNCHANGED <<local, connection, session, history, sending, sendRequest>>]_vars

SendNeedsOwnerAndEligibility ==
  [][(sendRequest' # sendRequest) =>
       (SendEligible /\ last' = "the owner requested a send")]_vars

HeldNotEligible == held => ~SendEligible
==============================================================================
