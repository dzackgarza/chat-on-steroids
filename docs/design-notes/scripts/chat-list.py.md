# Design notes: `scripts/chat-list.py`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `recorded_states`

A message is rewritten in its own shard while it streams, so the newest one is not in events.jsonl at all and is often the only thing that happened recently. Ordered by seq as well as time: a turn ending and the next one starting share a second, and the clock alone reports the chat as having just stopped when it started. turn_start when ChatGPT begins generating, turn_end when it finishes. Only turn_end is a clean ending: a turn that dies to an error or a closed tab keeps turn_start as its newest turn event, so those two alone report a dead chat as busy forever. A stall report is not an ending: the turn often resumes. Anything recorded after one is the chat working again, so `wedged` stands only while the error is last. The clock is the last action's own time, never meta.updatedAt: the recorder touches that on any observation of the chat, including its own polling. A turn nothing has added to for 90 s is not generating, whatever the last event says. Deliberately eager: the cost of being early is one refused push, because callers compare this timestamp before and after the attempt; the cost of being late is a whole polling interval of a chat doing nothing.

## `activity_rows`

The page shows an error banner (e.g. "Message delivery timed out"); the server still answers COMPLETE because the message never arrived. ChatGPT keeps IS_STREAMING (batch async_status 3) on some chats for weeks after their last update. A stale stream flag plus an in_progress DOM marker is not evidence of an active turn, and does not authorize inventing an error banner.

## `main`

The list pages 100 at a time and a full pass over a large account takes about a minute (1409 chats: 52 s). Its first pages hold the newest chats, so read only enough of them for the candidates, with headroom for the few pinned chats that come first out of order. A title match has to search the whole list. A live tab can already carry the final title while the sidebar and batch still report "New chat". The page identity was checked above. Model and size need the whole conversation, which is under ChatGPT's history-detail budget (HTTP 429), so only the chats that survived the activity window are read in full.
