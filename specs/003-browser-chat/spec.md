# Feature Specification: Private browser chat

**Feature Branch**: main | **Created**: 2026-11-28 | **Status**: Approved for implementation

**Input**: An in-browser alternative to ChatGPT.com using the actual account conversations on rack.

## User Scenarios & Testing

### US1 — Find and read a conversation (P1)

The owner opens the private client, sees real conversation titles, pages through ordinary and archived chats, browses projects, or opens a known conversation ID/URL. Selecting a chat shows the current branch's visible user and assistant text in order, including text from multimodal messages and an indication of unsupported attachments. Switching chats cannot display the previous chat's messages.

**Independent test**: Compare a listed chat and the visible messages against the authenticated server's records; open an archived/project chat or a known ID directly; switch twice.

### US2 — Continue a conversation and receive updates (P1)

The owner writes a message, sends it once to the selected conversation, and sees the delivery state and subsequent stored messages without reopening the native site. Updates also arrive when a turn is initiated elsewhere. A refused send retains the draft; uncertain delivery is not retried automatically.

**Independent test**: Send a unique short prompt in a dedicated live test chat, observe server-recorded user and assistant messages, then reload and see the same conversation. While running, select a different chat; updates must remain associated with their original chat.

### US3 — Start a conversation (P1)

The owner clicks New chat, writes the first message and sees the new real chat, its reply and its sidebar entry. No local chat identity is invented; a new chat is selected only after the app reports its actual ID.

**Independent test**: Create a disposable chat, receive its reply, find it in the live list, and send a second message.

### Edge cases

Signed-out or unavailable browser, history budget exhausted, missing or inaccessible ID, empty history, unsupported attachments, stale asynchronous response, send refused/busy/unknown, and connection loss. Display the fact and preserve existing visible messages/draft where appropriate. Do not retry an uncertain send.

## Requirements

- **FR-001**: Show paginated account conversation titles, including archive and project navigation; support opening a known accessible ID/URL.
- **FR-002**: Render the selected conversation's current branch and keep navigation identity intact.
- **FR-003**: Send explicit text to the selected existing chat or start a new one through the existing authorized app; show the real delivery outcome, never fake a user/assistant message.
- **FR-004**: Show automatically refreshed messages and generation state for the selected chat while visible, plus manual refresh; respect upstream history rate limits.
- **FR-005**: No public listener, session credentials in the browser client, new account permissions, persistent chat copy, arbitrary upstream proxy, or access to other bridge commands.
- **FR-006**: Use the existing rack integration without changing other workers or requiring a browser/app restart. Document private access and limits.

### Key Entities

Conversation summary (real ID, title); conversation view (ID, title, ordered visible messages); send receipt (app command ID, target, observed state); project (ID, display name, paging cursor).

## Success Criteria

- **SC-001**: The authenticated live list and a selected branch are displayed through the owner's actual entry point; a second selection does not mix histories.
- **SC-002**: A dedicated short live prompt creates a real chat and a follow-up reaches that same chat; the reply is visible without a native-site visit.
- **SC-003**: Unauthenticated external origins and unrecognized routes cannot read or mutate conversations; no new TCP listener on rack.
- **SC-004**: The smallest live check uses one list page, one history read, and a short message; no unbounded polling.

## Assumptions

Linux rack and an SSH-capable desktop browser; plain text and attachment placeholders, not full ChatGPT rendering, branches, uploads, model controls, or account management. Existing send limit applies. Native account access remains the authority.
