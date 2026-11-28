# Data model

All records are transient projections; ChatGPT owns conversation and message identities. The app owns command receipts.

- Summary: id, title, update time. Page: items, next offset or cursor.
- Conversation: id, title, updatedAt, readOnly, messages (id, role, text); current branch only. Visible text or attachment placeholder, not hidden context or reasoning.
- Project: id, name; pages have next cursor.
- Status: stream status and conversation update time from the existing reader.
- Receipt: commandId, conversationId (nullable until accepted), state, message. The browser holds only its current navigation, draft and pending receipt state in memory.
