# Design notes: `extension/chatgpt-dom.js`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `CLF_DOM`

Everything that knows what ChatGPT's page looks like.

This is the only file that will break when ChatGPT changes, which is why it is the
only file allowed to contain a selector. Every function returns a safe empty value
instead of throwing, so a redesign degrades the companion to "records nothing new"
rather than breaking the page the user is working in.

Anchors used, in order of how directly the live page exposes them:
  · turn/message data-* attributes when present (data-turn-id, data-message-id,
    data-message-author-role, data-interrupted, data-testid)
  · `.markdown` for assistant prose when the current renderer supplies no assistant
    data-message-id; progress markdown under data-interrupted is excluded
  · the composer: #prompt-textarea, or the ProseMirror textbox inside
    form[data-chatgpt-composer] on the newer build, and the send/stop/dictation buttons
    beside it, which is where our own composer control is anchored
  · one structural tool-message class substring, plus a display-contents row shape that
    is confirmed structurally (short header line, no prose) before it is believed

None of these are a public ChatGPT API. In the live 2026-08-15 page one logical
assistant request can also be split into several sections sharing data-turn-id, so
turns are grouped before messages, progress or tool blocks are counted. Hashed
CSS-module class names are never matched because they are intentionally ephemeral.

## `CLF_DOM > UNIT`

ChatGPT's 2026-09-27 frontend (html[data-codex-window-type]) has no turn sections. One
`[data-turn-key]` block holds an exchange, and each role is a unit keyed
`<turn>:<n>:user|assistant` by the page's own search index. Message ids live on
`data-chatgpt-search-message-ids` (user) and `data-chatgpt-selection-message-id`
(assistant); the assistant node also names the server conversation id.

## `CLF_DOM > TOOL_LEGACY`

ChatGPT has used both shapes in the live renderer: the older tool-message span

and, as of 2026-08-15, a display-contents row wrapping the visible tool label.

Keep both explicit structural anchors; hashed CSS-module names remain off limits.

## `CLF_DOM > CONNECTOR`

The control ChatGPT puts inside a *connector* tool row and nowhere else.

Collapsed, a connector row carries no name, no tool id and no connector attribute —
inspected live it is a `group/tool-message` span wrapping a button whose only
distinguishing mark is this label, above turn-level attributes that say nothing about
what ran. The identity ChatGPT holds (`api_tool`, the connector's name, the request
path) appears only once the row or its side panel is opened, and opening rows behind
the user's back to read it is not something this extension will do.

So this is the one structural thing that separates a connector row from a built-in
one — "Searched the web" and friends are a different component. It matters because
the app uses these rows as its only evidence of *where a tool call came from*: a row
that is not a connector row must never vouch for a connector call, or a turn that
merely searched the web ends up adopting a call made from another device.

## `CLF_DOM > TRAILING`

The composer's own trailing controls, where the send and dictation buttons live.

## `CLF_DOM > COMPLETION_ACTION`

A control ChatGPT mounts for a completed assistant message, scoped to that turn.

`Copy message` is intentionally exact. Code blocks have their own Copy controls while a
response is still streaming, so a generic copy button would turn ordinary interim prose
into false terminal evidence. The current live renderer exposes the accessible label and
recent renderers also used the explicit test id below.

2026-09-27 frontend: the assistant action bar's copy button is labelled plain "Copy";

"Copy message" there belongs to the user message.

## `CLF_DOM > OWN_SURFACES`

Visible page text with every CLF-owned surface removed first.

The synthetic stream is mounted inside an assistant turn. On the live page ChatGPT's
reasoning container can later expand/reparent around that mount, so reading the outer
container's textContent naively feeds our own rendered transcript back into the recorder.
That is the exact loop that produced twenty copies of the same assistant update. Clone
and strip our nodes before extracting page text. Unknown/fake DOMs fall back safely.

## `CLF_DOM > stripOwn`

Removes this extension's own rendered surfaces from a clone, in place.

Every read of assistant DOM has to do this, not just pageText: our stream is mounted
inside the turn, so anything that reads the turn and feeds the result back into the
stream compounds on each repaint — one copy, then two, then three.

## `CLF_DOM > SCREEN_READER_ONLY`

How an accessible page hides a live region from sight while keeping it announced.

## `CLF_DOM > displayed`

Whether a node is rendered for a person to read, rather than only announced.

The one thing this separates is a visible banner from a screen-reader-only live region.
Both are `role="alert"`; only one of them is an error the user saw.

Two independent signals, because either alone is brittle: the conventional hiding class,
and a box clipped to the couple of pixels that hiding leaves behind.

Anything else counts as displayed, including a box of zero size — that is what a DOM
with no layout engine reports for every node, and a DOM that cannot answer must not be
able to delete evidence of a real transport failure. The turn-outcome check reads this
same list, and silently losing an error there turns a failed turn into a completed one.

## `CLF_DOM > messageText`

ChatGPT sometimes renders transport failures inside the same `.markdown` shape as
a final assistant answer. Treating "Message delivery timed out … Retry" as model
prose makes a broken/reloaded turn look completed. role=alert remains the primary
signal; these are narrow fallbacks for failure copy observed on the live site.

Authored message text, without ChatGPT's controls around it.

Reading the whole `[data-message-id].textContent` also captures UI chrome. The live
page reproduced stored messages ending `Show moreShow less`, which polluted session
history and compaction. Prefer ChatGPT's content subtrees; strip controls only as a
fallback for an unfamiliar renderer shape.

Structural test fakes and a future partial DOM shim may not implement cloneNode.

The live browser always does, but falling back to the node's own text is safer than

turning an otherwise valid authored message into an empty string. Real ChatGPT

still takes the clone/remove path, which is what strips Show more / Show less.

Our own surfaces first, and this is not defensive tidying. A live assistant

container with no authored `.markdown` fell through to here and returned the whole

node — which contains the stream this extension drew into that very turn. The

recorder stored `▣Listed open windows … ›_Ran …` as the assistant's final answer.

Anything that reads a turn and feeds the result back into the stream compounds on

every repaint, so the strip has to happen before any fallback, not only in

pageText().

Everything the preferred path above excludes, excluded here too — otherwise the

fallback is not a fallback, it is a different and much laxer rule that fires

exactly when the strict one found nothing.

Tool rows are ChatGPT's chrome, not its prose, and are reported separately as

page_tool activity; reading them here turned one answer into a transcript of its

own tool labels. Commentary is not the answer either: a turn that narrated its

work and then produced no prose would otherwise have its narration promoted to

`final: true`, which is what closes a turn and what a recovery later trusts.

Nothing authored left is the honest record. An assistant final is the one thing a

reader takes as "what it said", so absence beats a plausible-looking invention.

## `CLF_DOM > workstreamClaimTexts`

Authored assistant text eligible to carry a workstream ownership claim.
During a streaming response, an authored response body can be mounted before
its enclosing role unit is indexed. Recognize that body by its own message
identity and explicit assistant prose style, without treating activity labels,
user text, or the extension's synthetic stream as assistant messages.

## `CLF_DOM > sectionSignature`

What ChatGPT itself has put into a section, as a value comparable with a later reading.

Deliberately not `textContent`. content.js uses "this section's text changed since the
baseline" as evidence that the generation now running is writing into it — and this
extension rewrites the visible label of tool rows *inside assistant sections* as steps
land (`applyLabel`, `applyPageLabel`). Raw text therefore changes in sections ChatGPT
has not touched, and our own relabel of an old row was enough to bind a finished
section to the new generation and file this turn's work under the previous answer.

So it is built only from signals this extension does not write: authored prose, and how
many tool rows the page is showing. A relabel moves neither. New prose or a new row
moves one, which is precisely the page-authored activity the caller is asking about.

## `CLF_DOM > rows`

Structural, so it survives a relabel: this extension rewrites what a row *says*,

never how many there are. A row appearing is page activity; "Inspecting" becoming

"Inspected" is ours.

## `CLF_DOM > clone`

Everything ChatGPT put here, with the two things this extension writes taken out:

its own surfaces, and the tool rows whose labels it rewrites. Commentary counts —

it is usually the *first* thing a new generation writes, and a signature made of

final prose and rows alone stayed identical through the whole commentary phase,

so a generation writing into an already-mounted section could not be recognised

and its visible commentary was never recorded at all.

## `CLF_DOM > conversationId`

The conversation this tab is on, or null for a chat that has not been sent yet.

## `CLF_DOM > match`

ChatGPT now uses legacy UUID routes, WEB:<uuid> routes and (since 2026-09-27)

local-chatgpt:<uuid> routes, percent-encoded in the path, for real authored

conversations. The prefix is part of the conversation id and must survive intact

through recording/controller routing. An unrecognised route left every fresh chat

unbound, so the app replaced working chats every two minutes.

## `CLF_DOM > conversationId`

A local-chatgpt:<uuid> route is never rewritten in the URL; the page names the server

conversation on its rendered assistant messages instead. Reporting it is the

provisional -> server promotion that WEB: routes get from their URL rewrite.

## `CLF_DOM > conversationTitle`

Human ChatGPT title when one has actually been generated; never conversation identity.

## `CLF_DOM > unitTurns`

Logical conversation turns, newest last.

ChatGPT can render one assistant request as several sibling `section` elements
carrying the same data-turn-id. Treating each section as a turn makes a five-call
request look like several partial requests, so every one fails content.js's
one-block-per-call safety check and the page is left with a wall of "Called tool".
Group only sections that explicitly share role + id; id-less sections stay
independent because merging those would be a guess.

Role units of the 2026-09-27 layout, newest last, one per unit key.

The same unit key appears on nested wrappers; document order puts the outermost first.

## `CLF_DOM > presentationTurns`

Logical turns for presentation only.

Keep this separate from `turns()`: the recorder has a deliberately conservative model
that other code depends on. The renderer needs one extra guarantee the live ChatGPT DOM
no longer gives it: `data-turn-id` can be reused by later requests. Grouping every
section with the same id across the whole page therefore lets one old id swallow several
different assistant turns and the overwrite renderer hides them all as one block.

Split sections of one response are adjacent, while a later response is separated by a
user turn. So presentation groups only consecutive sections with the same role + id.
This changes no observation, attribution or recording path; it is only the list the
synthetic stream paints into.

## `CLF_DOM > messages`

Visible messages, newest last.

textContent rather than innerText on purpose: a long user message is visually
clamped by ChatGPT, and the clamped part is exactly the part a five-hour session
cannot afford to lose.

## `CLF_DOM > messagesIn`

The messages of exactly one turn.

Split out of messages() rather than duplicated because callers that need turn-scoped
evidence — "did *this* turn produce an answer" — must read the page the same way the
whole-conversation scan does, including the no-data-message-id fallback below. Asking
that question by filtering messages() on `turnId` is not the same thing: sections
ChatGPT renders without a turn id all report `turnId: null`, so the filter silently
merges every id-less turn into one.

`seen` is shared by the whole-conversation scan so a message id rendered in two
sections is reported once. On its own each turn gets a fresh one.

The current ChatGPT renderer no longer gives streaming assistant prose a

data-message-id. Final prose is still exposed as `.markdown`; live progress

prose is also `.markdown`, but lives under `[data-interrupted]`. Only use the

fallback when there is no explicit assistant message and only collect

markdown outside progress/tool containers. content.js itself waits until the

turn has stopped generating before recording this as the final answer.

## `CLF_DOM > value`

The live renderer can leave several assistant-authored markdown blocks in one

logical turn: interim commentary messages followed by the actual final answer.

Joining them all promoted the whole visible work log to one "final answer" and

later re-recorded those interim messages under an older reused page turn id.

The final answer is the last authored markdown block. Canonical transcript

identity/content is captured from ChatGPT's message model by fiber.js; this DOM

fallback is used only for local lifecycle/compaction decisions.

## `CLF_DOM > completionAction`

ChatGPT's completed-message action for exactly this logical assistant turn, if mounted.

This is corroborating lifecycle evidence only. content.js still requires a quiet turn,
authored assistant prose, a matching healthy Fiber descriptor and no unanswered connector
call before it may use this node as a completion fallback.

## `CLF_DOM > block`

The 2026-09-27 layout puts the action bar beside the assistant unit, inside the

exchange's [data-turn-key] block: take the first action that follows this unit.

## `CLF_DOM > generating`

True while ChatGPT is producing a turn. The stop button is the honest signal.

## `CLF_DOM > progressLine`

The live progress line of a turn.

ChatGPT keeps its running commentary inside the block it also marks with
data-interrupted, so that attribute doubles as the anchor for both.

Outermost containers only. These boxes nest, and reading whichever one came last

in document order made this value flip between the whole reasoning block and

whatever inner box was newest. A shrink is not a prefix of what came before, so

the delta below could only report it as brand-new text — which is exactly how the

same commentary line came to be printed two and three times.

## `CLF_DOM > adoptedProseId`

The outermost commentary containers of one section, in document order.

Outermost only. These boxes nest, and a scan that returns the inner ones too reports
the same sentence under two identities — which is how one caption came to be recorded,
and drawn, several times over.

The identity a commentary root inherits from the prose block it swallowed, if any.

The two families of item here are told apart by where the text sits: prose blocks are
`.markdown` *outside* a `[data-interrupted]` container, commentary is what is inside
one. ChatGPT moves text across that line mid-answer — it mounts the markdown first and
wraps it a moment later — and the same visible words were then reported twice, once
under each family's stamp. The commentary chain revises itself correctly, so what the
user saw was a frozen truncated prefix of their answer sitting above the answer:
"Yeah bro, I'll stay on the **current" and then the whole paragraph, in one turn.

It is one block of text, so it gets one identity: the stamp the prose block already
carries from this same generation. Only when the root has exactly one stamped block —
two would make the inheritance a guess, and a guess here merges two different things
into one row.

## `CLF_DOM > stampIdentities`

Stamps a list of nodes with per-generation identities, reusing a stamp only within the
generation that minted it.

The namespace is the caller's generation key, and that is the whole point. Stamping
with ChatGPT's `data-turn-id` looked equivalent and was not: live, the page reuses the
id `request-<conversation>-0` for turn after turn, and it reuses the commentary
container node itself across turns as well. So a stamp minted on turn one was still
sitting on the node during turn four, every turn's commentary was recorded under one
identity, and the recorder folded four different captions into one row at the position
of the first. A stamp from another generation is therefore treated as absent.

Within a generation the stamp is what ties identity to the node's own lifecycle: React
keeping the node — including reparenting it — keeps the id, and a container ChatGPT
genuinely replaces gets a new one. The ordinal is only how an unstamped node is *named*;
two nodes carrying the same stamp (React cloned a subtree) are separated rather than
merged, because merging them would put two different things in one row.

A DOM that will not take the stamp still gets a usable id for this pass; it

simply cannot keep it across a redraw. One row per redraw is the old failure,

so the caller's own per-id state is what actually holds the line here.

## `CLF_DOM > MARKDOWN_CHAR`

One commentary container's text, with the streaming double-write collapsed.

`textContent` of a live commentary container is not the sentence on screen. While
ChatGPT streams, the container holds the raw markdown buffer *and* the parsed render of
the same words at the same time, so reading it naively returns
`…**that screenshot basically confirms` immediately followed by
`…that screenshot basically confirms the gate theory`. That is a real duplication in
what the page exposes, not a bug in how it is read, and every layer downstream that
tried to reconcile snapshots against each other was reconciling text that already said
everything twice.

Two collapses, because the page produces the duplication in two shapes.

Within a line, because there is very often no newline between the two copies at all.
The recorded example is a single line reading
`Yep bro, **that screenshot basically confirmsYep bro, that screenshot basically
confirms the gate theory` — the raw buffer runs straight into the rendered copy, and a
deduper that only looks across lines cannot see it. So a line that begins with a long
prefix which then starts again immediately is cut back to the second copy, which is the
complete one: the buffer is always the shorter, earlier half.

Then across lines, where a block contained in one already kept — or containing one —
collapses to the longer of the two.

Markdown punctuation is ignored for both comparisons; the text kept is always the
page's own, never a rewritten one. The prefix has to be long to count, because prose
legitimately repeats short openings and this must never eat a real sentence.

## `CLF_DOM > MIN_ECHO_CHARS`

Shortest repeated opening that is taken as a streaming double-write rather than prose.

## `CLF_DOM > echoCut`

Where the segment starting at `from` is immediately restated, or -1.

A restatement has to be exact and back-to-back — `plain.slice(from, cut)` repeated at
`cut` — so this never fires on prose that merely opens the same way twice. The candidate
positions are the places the segment's own opening occurs again, which is a handful of
indices rather than every one; a commentary line can be thousands of characters long and
this runs on every container on every tick. The nearest candidate wins, because the
shortest restated segment is the one that was interrupted earliest.

Two words at minimum. A repeated single long word is a word, not a double-write.

## `CLF_DOM > dropEcho`

A line the page wrote over itself while streaming, reduced to its last and fullest pass.

Measured live: ChatGPT's commentary container briefly holds the paragraph it is replacing
alongside the replacement, and `innerText` runs the two together without a newline. The
result is not `A + A` but a chain of ever-longer prefixes — `**Schritt 3 erled` then
`Schritt 3 erledigt: Die ersten 15 Zeilen` then the same sentence carried further — all on
one line, which is how a single interim message came to be stored reading itself three and
four times over. Only `A + A` was recognised before, so none of that chain was caught.

Each pass is a prefix of the one after it, so stripping the restated segment repeatedly
peels the chain from the front and leaves the last pass. Markdown punctuation is ignored
for the comparison; the text kept is always the page's own, never a rewritten one, and a
line the page did not double is returned untouched.

## `CLF_DOM > compact`

React can briefly mount the old streaming buffer immediately beside the new one with

no separator at all. The smallest live reproducer was `I’veI’ve gotI’ve got ...`:

the old long-echo guard intentionally ignored the four-character first pass, so the

corruption survived and every later snapshot compounded it. Peel only *immediate*

duplicate prefixes whose join has no whitespace; normal prose such as `ha ha` keeps

its separating space and is therefore untouched. Repeating this also handles the

growing-prefix chain: A + AB + ABC -> AB + ABC -> ABC.

## `CLF_DOM > progressItems`

This turn's visible commentary, as identified items rather than as one blob of text.

`progressLine()` answers "what does the whole reasoning area say right now", which is
the wrong question for recording. ChatGPT grows one caption block in place, reparents
it, shrinks it during a re-layout and grows it again; a caller comparing consecutive
blobs can only see "the text changed" and has to guess whether that is new commentary
or the same commentary redrawn. It guessed wrong, repeatedly, and every wrong guess
became another stored event and another row on screen.

`key` is the caller's generation key — see stampIdentities for why it may not be
ChatGPT's turn id.

## `CLF_DOM > TURN_LIFECYCLE_STATES`

ChatGPT's own lifecycle state for the exchange that holds this turn.

The 2026-09-27 thread layout renders the turn object's `status` on the exchange's
container as `data-talvt-turn-state`: `in_progress` while the model works, then
`complete` or `cancelled`. In that layout the Fiber helper finds no turn sections, so it
never reports `end_turn`, and before this was read every managed turn ended only through
the five-minute stall verdict (2026-10-10: research turns that finished in about a minute
were closed as stalled five minutes after they started).

A brand-new exchange briefly reads `complete` before it switches to `in_progress`, but at
that moment it holds only the user's message. Callers pass a generation-owned assistant
turn, so that window never reaches them. `absent` means the older layout; `unrecognised`
means ChatGPT introduced a state this file does not know, which is never read as an end.

## `CLF_DOM > markProgress`

Marks ChatGPT's own progress/reasoning containers so our CSS can make them legible.

## `CLF_DOM > isToolBlock`

Is this candidate really one tool row?

`div.pointer-events-none.contents` is a layout shape, not a semantic one: ChatGPT uses
display-contents wrappers in several places, and matching the class alone once counted
containers that hold a whole answer. A tool row is a short header line — no prose, no
nested tool row — so require that shape rather than trusting the class.

A block we have already relabelled is always accepted. Expanding one puts its output
inside, which would otherwise make our own row stop looking like a tool row and let
its call be handed to a different block on the next repaint.

A row that carries the tool-call control is a tool row whatever its size. Expanding

one puts its result — markdown and all — inside it, and the length/markdown test

below would then stop recognising it. Judging by the control instead of by the body

is what keeps an expanded connector result out of the chronology as prose.

## `CLF_DOM > collapseNested`

Collapse nested selector matches without comparing every node with every other node.
Long chats can contain hundreds of activity rows; the old `filter(...some(...))`
shape turned every transcript pass into quadratic containment work.

## `CLF_DOM > toolBlocks`

The tool-call blocks of one logical turn, across every split section, in DOM order.

The two shapes nest — the display-contents wrapper can sit inside the legacy

span — and relabelling both would put our icon and title inside our own row.

Keep the innermost, which is the element that actually carries the label.

## `CLF_DOM > activityItems`

Whether this block is a connector (API tool) row rather than a built-in one.

Structural, not textual: the row carries the control named by CONNECTOR, and built-in
rows — "Searched the web", canvas, image generation — do not. That makes it stable
across locales and immune to the label games a name-frequency guess is open to.

It says "a connector", not "this connector". The provider's identity — the account
name, the tool name, the request path — exists in ChatGPT's client state and appears
in the expanded card and the side panel, but nothing in the collapsed row carries it,
so a Gmail or Calendar row is indistinguishable from this app's from here. Callers
that use this as evidence must treat it as narrowing, not as proof of provider.

Visible assistant activity in the exact DOM order ChatGPT drew it.

Chat On Steroids remains authoritative for its own call labels/results. This only supplies
the missing chronology: a visible commentary paragraph can sit between two calls, and
the recorder clock cannot recover that after a fast turn. ChatGPT's completed DOM can.

## `CLF_DOM > clone`

ChatGPT's reasoning is one outer data-interrupted container. Its inner

display-contents activity rows are the *actual chronology slots*; plain text

between them is the visible commentary. Replacing those rows with sentinels in

a clone gives us the ordering without having to depend on hashed prose classes.

Strip our own stream before reading a single character of this subtree. Without

it, every repaint reads back what we rendered last time and republishes it.

## `CLF_DOM > isConnectorBlock`

Whether this row is one of our own connector calls rather than something ChatGPT did.

The answer is remembered on the row once it is known, and that is the point. The only
live marker is the control ChatGPT puts in a connector row, and it does not survive
everything the page does to that row: a collapse, a relabel, a React replacement of the
button can all take it away. A row that loses its marker then reads as ChatGPT-native,
and the call this app already recorded first-hand — with its arguments, outcome and
duration — gets written down a second time as an anonymous page caption.

Being wrong in this direction is cheap and the other direction is not: a row wrongly
remembered as ours is one missing native caption, while a row wrongly read as native is
a duplicate of work already in the log.

## `CLF_DOM > markLocalBlock`

Records that a row belongs to this connector, for callers who know it from elsewhere.

The Fiber pass can prove it — a request whose resource path is this app's — and that
proof outlives the DOM control, so it is worth keeping on the row.

## `CLF_DOM > hasConnectorRow`

Whether this node is a connector row or contains one.

Separate from isConnectorBlock because the questions are different: that one asks what
a known tool row is, and answers upwards as well, while this one asks whether an
arbitrary node that just appeared brought any evidence with it. React inserts whole
subtrees, so the row is as often a descendant of what was added as it is the node
itself, and only looking at the node would miss it.

## `CLF_DOM > connectorRows`

The connector rows inside a root, outermost first and counted once each.

The evidence path asks this rather than filtering toolBlocks(), and that is deliberate.
toolBlocks() exists for *relabelling*, so it has to find the element that carries the
visible title, which means the display-contents/tool-message shapes and a heuristic
about what a row looks like. Attribution needs none of that: it only needs to know how
many connector calls this page has shown, and the one anchor that says so is CONNECTOR.
Depending on the relabelling shapes for it meant a renderer change that moved the title
silently turned every call in the browser into an unplaceable one.

Nested matches are collapsed to the outermost, so a row whose control is labelled twice
— the wrapper and the button inside it — is still one call.

## `CLF_DOM > fiberRef`

The exact MAIN-world scan reference stamped on this block's connector row, or null.

An index alone is not identity: React can leave a row stamped `0` from an earlier scan
while the next scan also has a completely different descriptor at index 0. The helper
therefore stamps `{scanToken,index}` and callers must match both. Numeric/legacy stamps
deliberately fail closed rather than being reinterpreted against a newer frame.

## `CLF_DOM > toolLabel`

The single text node inside a tool block that reads "Called tool".

Found structurally — the first text-bearing leaf of the block's header button —
rather than by matching the English string, so it also works in other languages.

## `CLF_DOM > errors`

Visible error banners plus narrowly recognised transport-failure markdown.

Occurrences, not strings. The same wording failing twice is two failures, and the
caller has to be able to tell them apart: keyed on text alone, "Message delivery timed
out" on turn nine was indistinguishable from the same banner on turn three, so the
second one was never recorded and — because the outcome check consults the same
filter — the failed turn could be written down as completed instead.

What gives an occurrence its identity is the node it is rendered in, plus the turn it
belongs to when it is inside one. A toast lives outside every turn, so it has no
turnId; its node is still its identity.

"Visible" is load-bearing and used to be assumed rather than checked. ChatGPT announces
ordinary UI state through screen-reader-only `role="alert"` live regions, so a session
accumulated "Reasoning details opened", "Actions refreshed." and "Dictation is active
and in use" as recorded chat errors — 60 of them against 5 real transport failures in
one run — and every error count the app showed was inflated by them. An offscreen
announcement is not a banner. Neither is this extension's own surface, which was
recording "Chat On Steroids Desktop is now connected" as a ChatGPT failure.

## `CLF_DOM > dismissErrors`

Dismisses ChatGPT's visible error banners and reports how many were closed.

A rate-limit banner is modal in effect rather than decorative: while it stands, the
conversation refuses a new message, and reopening the tab brings the same banner back
because it belongs to the conversation rather than to the tab. Closing it is the first of
the three things a person does to recover such a chat, ahead of stopping the turn and
sending a continuation.

Only controls inside a visible alert are clicked, and never one of this extension's own.

A rate limit arrives as a modal dialog, not as the alert banner other failures use, and

its only control is labelled "Got it". Matching alerts and close-shaped labels alone

meant the one failure that most needs clearing was the one never seen.

## `CLF_DOM > blockingDialogText`

Text of any visible modal dialog, which a caller matches against its own recoverable set.

Kept separate from errors(): that feed is the chat's error history and is counted, whereas a
dialog is a live obstruction that stops the composer accepting anything at all.

## `CLF_DOM > acknowledgeBlockingDialog`

Clicks the acknowledgement on ChatGPT's own blocking dialog (never one of ours).

ChatGPT's "You're making requests too quickly … temporarily limited access" notice clears
within about 30 s once acknowledged; left open it blocks the composer indefinitely.
Prefers an explicit acknowledgement label, else a dialog's only button.

## `CLF_DOM > COMPOSER_SELECTOR`

ChatGPT serves two composer builds at once. The older one carries #prompt-textarea; the home

page rolled out 2026-09-25 renders a ProseMirror textbox with no id inside

form[data-chatgpt-composer]. Matching only the id left every fresh chat with "no usable

composer" and stopped all workstream replacements and worker bootstraps.

## `CLF_DOM > composerSubmitReady`

Whether ChatGPT's editing host is presently safe to receive a new user message.

This deliberately says nothing about whether *our* recorder still considers the previous
turn open; content.js owns that stronger lifecycle state. It is the page-native half of the
same proof: a connected/editable composer, no Stop/generation control, and no user draft.
Keeping the emptiness check here also makes it impossible for a revival waiter to "reserve"
the composer by inserting its text before the page is actually ready.

`ignoreDraft` is for one caller only: the revival/send waiter that has proven the

draft static and is about to compare it against the app's own typed-text ledger.

Everything that types unconditionally keeps the empty-composer requirement.

## `CLF_DOM > composerBox`

The composer as a whole, used as the root to watch for React replacing it.

## `CLF_DOM > pageTheme`

Whether the page is currently drawn light or dark: `'light'` or `'dark'`.

Not `prefers-color-scheme`. ChatGPT's appearance setting is its own — it can be pinned
to Light on a dark Windows and the other way round — so asking the operating system
gives our injected menu the opposite surface from the page it is sitting on. Not the
`html` class either: the theme classes are ChatGPT's and would be one more name to
break. What is asked instead is the paint: the composer's own background, which is the
surface our control physically sits on, climbing until an ancestor is actually opaque
(the composer's inner layers are transparent over the one that carries the colour).

## `CLF_DOM > luminance`

Perceived brightness of a painted colour, or null if it paints nothing at all.

A transparent layer shows what is behind it, so it is not this node's answer.

## `CLF_DOM > composerActions`

Where a control of ours belongs in the composer: `{ host, before }`.

ChatGPT gives its trailing button row no stable id, so the anchor is the send button
(or the stop button that replaces it while generating, or the dictation button when
the composer is empty and there is no send button at all). Our control goes *before*
that anchor, so send stays the rightmost thing in the composer — moving the primary
action of the page is not ours to do.

## `CLF_DOM > host`

The row that holds several controls, not the wrapper around this one button.

Capped: climbing all the way to <body> because every ancestor happens to have one

child would put our control somewhere it has no business being.

## `CLF_DOM > firstUserMessage`

The node holding the text of the chat's first user message, if there is one.

Only ever asked for on a chat this app opened, where the first user message is the
instruction the app typed. Returns the message element itself, so the caller folds
away the text and nothing structural around it.

## `CLF_DOM > composerStack`

Where a panel of ours belongs *above* the composer: `{ host, before }`.

Outside the composer's own container rather than inside it. A block element inside
ChatGPT's input row fights the row's layout, and a click that lands anywhere in there
is turned into "focus the textarea" — so a panel with text to read and scroll cannot
live there.

## `CLF_DOM > turnMount`

Stable mount point for the extension-owned activity stream of one assistant turn.
The stream is a sibling of ChatGPT's own activity, so replacing a tool/reasoning
subtree cannot take the local transcript with it.

Where ChatGPT itself put this turn's activity. Anchoring there is the whole point:

the stream stands in for that block, so it has to occupy the same place in the

turn. Mounting at the top of the section instead — which is what this did — lifted

every reconstructed call and caption above the commentary and prose they belong

between, and made a long turn read as if all the work happened first.

No activity block yet. The answer is the only other fixed landmark, and the stream

belongs above it: everything in the stream happened before the turn could answer.

Neither: append, rather than prepend. An assistant section with tool rows and no

reasoning box renders those rows first, and the stream stands after them.

## `CLF_DOM > holdsAnswer`

Does this progress box also contain the turn's answer?

ChatGPT's reasoning container can expand and reparent around content that started
outside it, so a `[data-interrupted]` subtree is not reliably progress-only. Hiding
one that has grown to hold the final prose is what leaves a turn showing "Worked for
45s" above an empty gap with no answer under it.

## `CLF_DOM > hideProgress`

Hides/restores only ChatGPT's own visible progress boxes for this logical turn.

Restoring is always safe; hiding is not. A box carrying the answer stays.

## `CLF_DOM > replaceTurn`

Makes one assistant turn an app-owned surface without deleting any React-owned DOM.

The recorder still needs ChatGPT's native subtree to exist so it can observe final
prose, progress and lifecycle changes. The visible stream deliberately lives *beside*
ChatGPT's turn sections, not inside one of them. React transiently moves/reuses assistant
sections while mounting the next user turn; keeping our stream inside such a section made
the already-correct assistant answer jump across the new user message for one paint before
reconciliation put it back. A connected sibling stream therefore never follows a native
section that React moves. Turning Overwrite off only removes markers/the sibling; React
never has to reconstruct anything we destroyed.

## `CLF_DOM > clearComposer`

Empties the composer, and reports whether it really is empty afterwards.

Only ever called on a draft the caller has already proven to be this app's own — a text
the bridge's ledger says the app itself asked to type, left unsent by a background-tab
click that silently no-opped. Clearing user writing is never this function's business;
the caller owns that proof, this owns only the editing mechanics.

The same native editing path insertPrompt() uses, so React observes the mutation.

Some composer builds ignore execCommand deletion; fall back to replacing the

children and telling React explicitly.

## `CLF_DOM > insertPrompt`

Types into the composer. Refuses if the user already has a draft there.

## `CLF_DOM > selection`

An empty ProseMirror host does not reliably receive a caret merely because focus()

returned, especially while hydration is replacing the editor node. Put the selection

inside the exact host before using the native editing path.

## `CLF_DOM > replacement`

focus()/selection can synchronously cause ChatGPT to replace the ProseMirror host.

Retry once only when a different, still-empty editor has taken its place. Never retry

over text: that could be a user draft created during the replacement.

## `CLF_DOM > modelPicker`

Read the native, visible composer model selector, not a saved preference.

## `CLF_DOM > requireThinkingEffort`

Select Extra High using ChatGPT's own model picker, and verify the displayed
value after closing it. A missing, locked, or changed control is a refusal,
not permission to submit using Instant or another effort.

## `CLF_DOM > picker`

A fresh page can mount the composer before the model selector is enabled.

Read the live selection only after the native control finishes loading.

## `CLF_DOM > labels`

Power names the selected effort in its accessible position announcement.

The separate "Select model" row also includes the model family (e.g. "6 Pro").

## `CLF_DOM > POWER_ORDER`

The five positions of ChatGPT's power control, in the order of its slider.

## `CLF_DOM > setPower`

Moves ChatGPT's power control to one named position with the control's own keys.

It reports what it did and what it saw. It decides nothing about a send: the app checks
the model and effort in the page's send request (src/main/scheduled/deliver.ts).

## `CLF_DOM > sendControl`

Where ChatGPT's send control is and whether it is enabled. The app clicks it.

## `CLF_DOM > send`

Async executor: the send path awaits the send control becoming live before clicking.

Acceptance is observed, so a long window only delays a genuine failure. The home

composer rolled out 2026-09-25 takes ~6 s to show acceptance (it navigates to the new

/c/ route first); a 3 s window reported every real send as not-accepted, the app

opened another chat, and each retry created one more real conversation.

## `CLF_DOM > enabledSend`

The home composer rolled out 2026-09-25 renders before its send control is live: the

button stays disabled for a moment after text is inserted, and the Enter fallback

below is an untrusted event ChatGPT ignores. Every workstream bootstrap typed into

that window and sat unsent. Wait for the button to enable before choosing a path.

## `CLF_DOM > send`

Close the race where the acceptance mutation happens synchronously inside the

click/keyboard handler before MutationObserver gets its microtask callback.
