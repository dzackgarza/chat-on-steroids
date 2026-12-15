# Design notes: `src/renderer/chat.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The Chat panel: recorded sessions, their timeline, the brief a compaction left behind,
and the three numbers those need. The switches that decide what ChatGPT can reach live
in the Home permission list, and pairing the extension is a Setup step.

This is a viewer, not a second ChatGPT client, and not a place a compaction is started:
a session is compacted by the chat it lives in, from the button the extension puts beside
ChatGPT's composer. Everything here arrives through the same fixed IPC channels as the
rest of the renderer.

The timeline is drawn from what the recorder actually stored. Where a value is a
local estimate rather than a fact — token counts above all — the UI says so, because
the whole point of this panel is to be more honest than the wall of "Called tool".

## `KIND_ICON`

Sprite id per tool-call family. Deliberately reuses the existing icon set.

## `GOAL_SCROLL_MARGIN`

How close to the end of the model list counts as asking for the next page, in pixels.
A little over one row, so the fetch starts while there is still something to read.

## `MAX_TIMELINE_ROWS`

Hard renderer budgets: durable history may be larger, but one paint may not be.

## `UNATTRIBUTED`

Which agent's events the timeline is showing.

`null` is everything. `UNATTRIBUTED` is its own bucket rather than being folded into
"all", because a call this app could not tie to any agent is a real category — with
ChatGPT's stateless connector it is the *default* category — and hiding it inside the
total would let a filtered view look complete when it is not.

## `filterFor`

The session the current filter was chosen in; selecting a different one resets it.

## `Deps > save`

The renderer's single save path — reads every control, including ours.

## `loadedOlderSessions`

True after the user has explicitly paged beyond the newest page.

## `detailFor`

The session whose `events`/cursor pair belongs together.

## `swarm`

The last swarm the app reported, so the header can summarise it without the log.

## `badgeKey`

Badges the list is currently drawn with. See repaintBadges.

## `handoff`

Handoff currently shown, and the id it was loaded for.

## `pressureOf`

------------------------------------------------------------------ sessions

## `Badge`

A short word about a session, drawn as a chip on its row.

## `AGENT_BADGE`

Live word per worker state, in the user's vocabulary rather than the protocol's.

## `AGENT_BADGE > detached`

Still working, as far as this app knows — only its browser tab is gone. Said as

"no tab" rather than "detached" because that is the part a user can act on.

## `AGENT_BADGE > sleeping`

Between jobs, not over. Its chat is intact and the prime can put it back to work in it,

so the word has to read as a pause rather than as an ending — a user who reads "finished"

here closes the tab, which is the one thing that costs nothing and helps nothing.

## `sessionBadges`

What a row is, and what it is doing right now.

Once resume and multi-agent mode are in use, most rows in the list are chats this app
opened, and they are all recorded within a minute of each other. A name alone cannot
separate them — which run a chat belonged to, whether its tab ever opened, whether the
worker in it ever joined — and that is how a user loses track of a delayed tab. The
first badge is durable and comes from the session itself; the second is live and comes
from the swarm or the compaction currently reported by the app.

The one session that is not a chat. Saying so on the row is what stops it reading

as a chat that mysteriously lost its name.

## `sessionBadges > agent`

Agent ids are reused across runs (`worker-1`, `worker-2`, ...). Matching only by that

short id made old worker sessions inherit the *current* run's live badge, so a worker

chat from 20 minutes ago suddenly said "joined" again when a new worker-2 started.

Conversation id is the durable identity of the actual ChatGPT tab, so only that exact

worker session may borrow the live swarm state.

## `loadSessions`

Once older pages have been requested, a hot refresh only replaces/updates the newest page.

Throwing the older rows away here would make scrolling history vanish every 400 ms while a

live chat is recording. Before pagination begins, replacing the first page is cheaper and

also removes a session that was deleted elsewhere.

## `mergeDetailDelta`

Merge one sequence-cursor delta without letting canonical message revisions duplicate rows.

## `loadDetail`

User/assistant prose is canonical in messages.json, while structured page activity stays

append-only by design: ChatGPT can grow one commentary caption or rewrite one activity

label several times. `foldProgress` turns those snapshots back into the one logical row

their stable progressId/messageId names, then chronology places that row at its first

appearance. This helper existed already but was never wired into the desktop reader,

which is why "Inspecting…" and "Inspected…" still appeared as siblings.

A burst can contain more than one renderer-sized page between coalesced notifications.

Drain it page by page rather than silently jumping the cursor or lifting the payload cap.

## `textBlock`

------------------------------------------------------------------ timeline

## `messageBox`

Builds one recorded message with a small, named action for its stored text.

## `renderedMessage`

Sanitizes ChatGPT's captured rendered HTML without reparsing Markdown.

The page is untrusted input even though the extension produced the observation. Preserve
semantic Markdown tags, discard executable/form/embed content, strip every attribute by
default, and allow only the tiny attribute set that affects normal Markdown semantics.

Parsing untrusted captured HTML constructs a second tree before sanitisation. Bound it

before innerHTML so a valid but huge recorded turn cannot freeze/OOM the renderer.

## `renderedMessage > visit`

Namespace elements (SVG/MathML) are not HTMLElements. Checking HTMLElement here

would let exactly the foreign content in DROP_RENDERED_TAGS bypass traversal and

attribute stripping. nodeType is realm-agnostic and covers every DOM Element.

## `openTools`

Tool calls the user has opened, by their durable call id.

The timeline is redrawn from scratch whenever anything is recorded, and a fresh
`<details>` is closed. So opening a call to read its arguments and then having ChatGPT
make one more MCP call — which is to say, the normal case — silently collapsed what you
were reading, several times a minute. Remembering the open set outside the DOM is what
makes a redraw invisible; the ids are the recorder's own, so they survive the rebuild.

Cleared when a different session is selected, not on every repaint: the whole point is
that a repaint must not be able to change what is open.

## `eventBody`

Rendered rather than left to fall through to "Unknown event".

The timeline is how the user checks what the agents actually said to each other, and
a run of grey "Unknown event" rows in the middle of a multi-agent session reads as a
broken log — the one impression a session recorder cannot afford to give.

## `eventBody > label`

Which end of the message this record is. The same message is written once here and

once in the other agent's session, so without this a pair reads as two messages.

## `paintAgentFilter`

The agent chips above the timeline.

Drawn only when this session actually has more than one attribution in it, so a
single-agent session — which is every session unless multi-agent mode is running —
keeps exactly the view it had before.

A filter belongs to the session it was chosen in. Carrying it across a selection

change showed the next session's timeline as empty with no chip lit to explain why —

and agent ids repeat between runs, so it could also silently hide half of one. The

same guard catches an agent that simply is not in this session's events.

## `boundedTimeline`

Newest-first selection, returned chronologically, under row and text/HTML budgets.

## `paintDetail > pane`

The scroller is the card body, not the list: a live session appends to the bottom,

so stay pinned there unless the user has scrolled up to read something — and if they

have, put them back exactly where they were instead of letting the rebuild jump.

## `paintHandoff`

-------------------------------------------------------------------- handoff

The brief the last compaction of this session left behind.

A record, not a control. The compaction itself happens in the ChatGPT conversation — the
chat writes its own brief as its final answer — so what is worth showing here is the
document that came out of it, and any warning attached to it.

## `paintStateLine`

One line under the header saying what is happening right now.

The complaint this answers: the only place a user could find out whether a worker's chat
had opened was the raw Activity log, which is a diagnostics view rather than an answer to
"what is happening".

## `repaintBadges`

Redraws the list when a row's badges would change, and not otherwise.

The badges follow live state, which changes as fast as the recorder writes. Rebuilding
every row for each of those would be a list that flickers while it is being read, so the
redraw is keyed on the badges themselves.

## `stateLine > selected`

Recording follows the conversation the browser can see. A tool call arrives over the

connector carrying nothing that identifies its caller, so work driven from the phone,

from another browser or from another machine can only be recorded as what it is:

real, complete, and not placeable in any chat this app can observe.

## `stateLine`

"invited" is a worker whose ChatGPT tab has been asked for but has not joined yet.

Detached is a live worker with no tab: its turn is running on OpenAI's servers and its

tool calls still arrive here, so it is counted among the working rather than the lost.

Said as "waiting" rather than counted with the finished ones: these are the run's reusable

chats, and the number the user wants is how much of the run is still available to it.

## `extensionPathShown`

----------------------------------------------------------------- settings

Shows where the extension actually is on this machine.

An installed build has no source tree, so "load extension/ from the repo" is advice
that cannot be followed. Asked once and cached, because the answer cannot change while
the app is running.

## `paintSwarm > over`

Clearing is offered where the agent is, not only as one global reset at the

bottom of a settings form. The two rows mean different things and the tooltip

says which: clearing the prime ends the run, clearing a worker ends only its session.

## `paintSwarm`

Why it failed, not just that it did. A worker only reaches this state when its

chat could not be opened, and the reason is the only actionable part.

Usable whenever there is a run to clear, not only while a worker is still going.

Gating on `running` left finished-but-present swarm state with no way out, which is

exactly the state a user wants to clear before starting the next run.

## `urgentFrom`

The meter's red line, derived from the one threshold the user actually sets.

There used to be three numbers for one quantity — "suggest at", "urgent at" and
"compact at" — all measured in the same local estimate and all editable apart. That is
three ways to describe one line, and they drifted: a meter could sit red for an hour on
a chat whose automatic trigger was set far higher, or fill only halfway on the turn that
compaction actually fired. The threshold is now the amber line by definition, and the red
line sits a third further on, which is the relation the app's own defaults have always
carried (300k → 400k when the threshold was 300k; 400k → 533k now).

## `chatSettingsPatch`

Reads the three config sections this panel owns, for the renderer's save path.

## `chatSettingsPatch > advisoryTokens`

Both follow the single threshold above rather than being typed separately.

## `chatSettingsPatch > model`

The chosen model is held here rather than in an input, because it is picked from a

list and never typed. `current` is the fallback for the first save after a repaint.

## `chatSettingsPatch > prompt`

Blank means "restore the safe default", not "send an unconstrained system message".

## `goalModel`

--------------------------------------------------------------- the goal loop

The OpenRouter model this panel currently has chosen.

Kept beside the controls rather than in one, because the picker is a list that is not
loaded most of the time: an `<input>` would have to hold an id nobody typed, and a
`<select>` would have to hold several hundred options nobody asked for.

## `goalModels`

The catalogue as far as it has been paged in, and how long it actually is.

## `releasedOn`

The release date OpenRouter publishes, as a person would date a model.

## `loadGoalModels`

Loads the next twenty models, newest first.

Paged rather than fetched whole because the catalogue is several hundred entries long and
the question this list answers — what is new — is answered by the first screen of it.

`run` has already shown the reason. Say what it means *here*: the list is empty and

the model in use has not changed.

## `paintGoalModels > keep`

Emptying an element scrolls it back to the top, and this repaints the whole list every

time a page lands. Without holding the offset, paging in the next twenty threw the

reader back to the newest model — which is the one place they had already decided

against by scrolling away from it.

## `paintGoalModels`

A page that did not fill the box leaves nothing to scroll, so the scroll handler can

never fire and the list would stop at twenty with more still to come. Ask again here.

## `maybePageGoalModels`

Pages the catalogue in as the list is scrolled.

"Load 20 more" is the deliberate way to ask; scrolling to the bottom is the way people
actually ask. It fires a screenful early rather than at the exact bottom, so the next
twenty are usually already in place by the time the scroll arrives where they go.

A closed picker measures zero in every direction, which reads as "scrolled to the end"

and would page the whole catalogue in behind a panel nobody has open.

## `applyChatValue`

Keep an in-progress form edit when an unrelated main-process push carries the old value.

## `applyChatChecked`

Checkbox counterpart to applyChatValue.

## `applyGoal`

Writes the goal block from app state. Called from chatApply, so it never guesses.

Goal reads the local recorded transcript. Keep the dependency visible at the switch rather

than accepting a click that the config boundary must immediately repair back to off.

The one sentence somebody switching this on needs, and the exact words the extension

shows under the same switch — two places saying the same thing differently is how a

missing key turns into a support question.

## `wireGoal`

The catalogue is fetched on the first press and kept afterwards: the picker closing is

not a reason to spend another round trip on a list that changes weekly.

On blur, like every other key in this app: not saved keystroke by keystroke, and the

field is emptied the moment it has been handed over.

Whitespace is not a key. Passing it through trim as an empty string used to invoke the

remove-key path and then claim a key was stored.

A blur can be followed immediately by refocus + new typing while IPC is in flight.

Clear only the exact value that successfully crossed the secret-store boundary.

## `applyAutoCompactHint`

One clause under the row, not a paragraph: what the switch will do, and the fact that
the number it fires on is this app's own estimate rather than ChatGPT's accounting.

## `CHAT_INPUTS`

Every control on the settings sheet, and the whole of it.

A field that is not here does not save: it keeps what was typed until the next repaint
and then quietly reverts. `autoCompactTokens` was missing, which made the one number the
automatic trigger fires on the one control in the app that never kept what you typed.
`sessRecord` is deliberately absent — it lives in the Home permission list now, with
every other switch that decides what ChatGPT can reach, and saves from there.

## `chatApply`

Writes app state into this panel's controls. Called from the renderer's apply().

`sessRecord` is painted by the renderer's own apply(): it lives in the Home

permission list now, with every other switch that decides what ChatGPT can reach.

## `chatApply > browserRequired`

Extension bridge. Connecting is automatic, so this reports rather than asks.

## `chatVisible`

Called when the Chat tab becomes visible or is left, so it only polls when shown.

## `scheduleReload`

Sessions change on every recorded event, so the reload is coalesced.

## `showView`

------------------------------------------------------------------- wiring

Switches the session card's body.

Settings is reachable only from the gear, so it is deliberately not one of the switcher
buttons: while it is open no switcher button is selected, and the gear itself carries
the selected state instead. That is what keeps a property sheet from reading as a third
view of this session.

## `lastContentView`

Timeline or Compaction — whichever the gear was opened over.

## `toggleSettings`

The gear toggles: pressing it again returns to the view the user came from.

## `initChat`

A different session is a different set of calls; nothing here should arrive open.

Which of the two things happened is decided in the main process and reported back,

so the toast describes the actual outcome rather than the intent of the click.
