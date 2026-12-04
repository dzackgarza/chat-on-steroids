# Design notes: `src/main/config.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

Non-secret settings, stored as one small JSON file in the app's userData folder.
No database: there are at most a handful of roots and a dozen booleans.

Everything read from disk is re-validated, because a hand-edited or corrupted file
must not be able to widen permissions or smuggle in a root that was never approved.

## `DEFAULT_CONTEXT_WINDOW`

Defaults for the newer sections, in one place so the schema and defaultConfig()
cannot drift apart.

Recording starts ON. Everything the app is actually for — the readable timeline, Compact
& resume, and agent attribution — reads the recorded history, so an install that starts
with it off is an install where the main features silently do nothing. It writes only to
this app's own data folder and uploads nothing. Note this changes the default for *new*
configs only: an existing config already carries an explicit `record`, and a user who
turned it off keeps it off.

Existing configs still keep every explicit permission choice. Fresh installs are different:
the Home screen is meant to start fully usable, so every tool permission and the agents
surface begin enabled. The migration defaults below remain conservative so an upgrade never
widens an older config merely because a field did not exist when that config was written.

Where the pressure meter turns amber and red.

These are measured in *this app's* units — `estimateTokens`, four characters to a token,
over the events it kept — and not in whatever ChatGPT counts. The two are not the same
number and never will be: the app cannot see the system prompt, the memory, the file
attachments or the model's own reasoning, and ChatGPT's counter is private.

So the thresholds are calibrated against observed behaviour rather than a published
context window. The first pair (180k/200k) was set from the published figure, and a real
session then ran past 400k of these units before ChatGPT would take no more — meaning the
meter had been demanding a compaction since roughly the halfway mark, for hours, on a
chat that was fine. A warning that cries wolf at half the real capacity is a warning
people learn to click past, which costs more than having no warning at all.

300k/400k put the amber line where there was still comfortable room to compact and the
red line at the point that had actually been seen to fail. In use that was still early:
chats sat amber and compacted themselves well before anything was wrong with them, and a
threshold that fires on a conversation that is fine costs a fresh chat every time. The
window is 400k now, at the figure the ceiling has actually been observed near, and the
red line follows it a third further on.

All of it remains a setting, because the real ceiling moves with the account, the model
and the size of what is attached.

## `DEFAULT_SESSIONS > limitTokens`

Derived, never typed. The Chat panel writes `limit = threshold × 4/3` on every save,

so a default that did not already satisfy that relation would be a state the UI cannot

produce: the red line would move the first time anyone opened the panel and saved.

## `OLD_TOKEN_DEFAULTS`

The 1.7.1 recalibration, applied once to configs that never chose their own numbers.

Raising a default only helps a fresh install: every existing config was written with the
old figures spelled out, so it would keep the too-early warning forever. A stored pair
that is *exactly* the old defaults was never a decision — it is what the app wrote for
itself — so it moves. Anything else the user typed, and it stays put.

## `DEFAULT_COMPACTION > auto`

On, at the advisory line.

Automatic compaction is edge-triggered since 1.8: an old chat that merely opens above

this number does nothing. That is what makes the advisory line usable as the trigger —

the crossing turn still finishes and still writes its handoff, rather than the app

waiting for a chat that is already over the line and compacting it on sight.

## `DEFAULT_GOAL_MODEL`

The goal loop's defaults.

Off, because it types into somebody's chat on its own and because it cannot work at all
until an OpenRouter API key exists. The model is a starting point rather than a
recommendation: the Chat settings picker lists what OpenRouter actually publishes,
newest first, and whatever is chosen there is stored here verbatim.

The `~` prefix is OpenRouter's marker for a family alias: this one always resolves to the
newest DeepSeek V4 Flash, so the default does not quietly rot into a snapshot from months
ago the way a pinned id does. `deepseek/deepseek-v4-flash` was such a pin — it reads like
"the flash model" but OpenRouter publishes it as V4 Flash 0423, and by August there were
two newer revisions the default would never have reached. The alias is also the cheaper
of the two: $0.04/M prompt against the pin's $0.057/M.

## `DEFAULT_MULTI_AGENT`

Two workers, not three: three concurrent workers reproducibly trips ChatGPT's rate limit

("too many requests"), which strands the run rather than making it faster.

## `DEFAULT_SLEEP_WAKE`

Sleep/wake tab architecture. Off by default — it closes browser tabs on its own, which
is only wanted on a steward-driven headless fleet, never as an upgrade surprise.

The numbers come from docs/tabless-generation-experiment-2026-09-09.md: legitimate
mid-turn call gaps reached ~80s, so the quiet threshold sits at four minutes; the
keyless fallback is deliberately far slower because without a bound session key the
app cannot see the call stream at all.

## `ALL_FIRST_LAUNCH_CAPABILITIES`

Fresh-install exposure. Kept separate from migration defaults on purpose.

## `uniqueStoredRoots`

Repairs root names from older/hand-edited configs without ever publishing an ambiguous
virtual namespace. Reserved names and duplicates are renamed deterministically in input
order, preserving the first usable spelling and suffixing later collisions.

## `migrateCapabilities`

Migrates configs written before the tools were consolidated.

`powershell` and `command` used to be one tool each and are now the single
`exec_command`, so a user who had granted only PowerShell keeps the ability they
chose. `deleteFolder` is dropped rather than folded into `deleteFile`: they were never
the same permission, and quietly turning one into the other would widen what the user
approved. Both keys are removed afterwards so the file stops carrying dead permissions.

## `capabilitiesSchema`

Missing capability keys are filled from safe defaults so adding a new optional

permission in an update never resets an existing user's folders/tunnel settings.

## `configSchema > roots`

A config written by hand — or by a build before `/skills` was reserved — must not be

able to claim a reserved virtual root. Renamed rather than rejected: a single bad root

name is not a reason to throw away the whole config and every other approved folder.

## `configSchema > desktopTunnelId`

Optional with an empty default, so a config written before the connector split

loads unchanged and simply has no Desktop tunnel yet — which is also the correct

state for it, since the user has not created that connector in ChatGPT either.

## `configSchema > theme`

Dark is the design the app is drawn for, and a config written before the theme

existed has no stored answer to override — so it is the default rather than the

fallback. An explicit `light` is somebody's own choice and is never touched.

## `configSchema > sessions`

Whole sections are optional, so a config written by an older build keeps working

and simply gains the new features switched off. The default object is spelled out

rather than left as {} because zod 4 returns a default as-is instead of parsing it.

## `configSchema > autoTokens`

The floor is high enough that the threshold cannot be set somewhere a fresh chat

is already past, which would compact every conversation the moment it started.

## `configSchema > autoContinue`

Whether the workstream controller may type into, stop, archive or open chats. Off keeps

the controller's state machine running and suppresses every conversation injection.

## `configSchema > quietMs`

The floor sits above the longest legitimate mid-turn call gap measured live (~80s);

anything lower is a config that wakes generating conversations on every pause.

## `configSchema > goal`

An empty model id is repaired rather than rejected: the id is free text from a

provider listing that changes weekly, and a config that lost it must still load with

every root and permission in it intact.

## `configSchema > reasoning`

Repaired for the same reason, and one this section is specifically exposed to: the

set of levels is a provider's vocabulary, so a config written by a version that

knows one more of them than this one does is a config this app will meet. Rejecting

it would send the whole file — every root, every permission — through conservative

recovery over a word in one field nobody would miss.

## `configSchema > prompt`

Existing configs predate the editor, and a hand-edited blank prompt must not turn

Goal Mode into an unconstrained continuation model. Both adopt the strong default.

## `configSchema > objectivePrompt`

Repaired exactly like `prompt` above, and for the same reason: a config predating the

second editor, or hand-edited to blank, must not leave the goal driver running with no

instruction at all. Both fall back to the shipped default rather than to emptiness.

## `defaultConfig > capabilities`

Computer use is intentionally not part of the macOS/Linux port. Fresh installs on those

hosts should therefore never present Windows-only permissions as granted, even though the

stored schema remains cross-platform so one config can still be moved between machines.

## `conservativeRecoveryConfig`

Recovery for a config file that exists but cannot be trusted.

A missing file is a real first launch and intentionally gets the fully-enabled defaults
above. A malformed/corrupt existing file is different: treating damage as consent would
widen filesystem/desktop/process access merely because parsing failed. Keep that path on
the historical narrow capability set and read-only mode until the user saves settings again.

## `conservativeRecoveryConfig > goal`

A config file that could not be trusted is not consent to have a second model typing

into the user's chat, whatever the unreadable file said — nor to have the app closing

browser tabs on its own.

## `enforceFeatureDependencies`

Repairs feature combinations that cannot work, without silently widening privacy settings.

Goal Mode reads the local session transcript to decide whether another user turn is needed;
`/goal/draft` explicitly refuses a chat with no recorded session. Enabling recording behind
the user's back would be a privacy surprise, so the only safe repair is to keep recording off
and turn Goal off with it. Keeping this at the config boundary covers renderer, extension and
hand-edited/older config writers alike.

## `adoptCurrentGoalPrompt`

Moves any exactly-as-shipped Goal prompt, from any past version, onto the current default.

The prompt is editable and persisted, so changing the source constant alone would leave an
existing untouched install on the old behaviour forever. Exact equality is the fence: any
user customization, even a one-character change, is preserved verbatim. The list is walked
rather than compared against one predecessor, so an install that skipped a release still
migrates instead of being stranded on a default two generations old.

## `mutationQueue`

Every UI mutation ultimately lands in the same tiny JSON file. Keep those

read-modify-write transactions strictly ordered so two fast checkbox/root changes

cannot race on config.json.tmp or overwrite each other's newer state.

## `loadConfig > seen`

Duplicate root names would make a virtual path ambiguous.

## `recalibrateTokens`

Applies any superseded pair in OLD_TOKEN_DEFAULTS → DEFAULT_SESSIONS, untouched pairs only.

## `OLD_AUTO_DEFAULTS`

What automatic compaction used to default to, for the same one-time move as above.

A config written before 1.7.5 spells the old answer out, so raising the default alone
would only ever reach a fresh install. A stored pair that is *exactly* the old default
was never a decision — it is what the app wrote for itself — so it moves. Anything the
user actually chose is left alone, including switching it off on purpose, which is why
`auto: true` with the old threshold is not touched: that is somebody's own setting.

## `SUPERSEDED_AUTO_DEFAULTS`

The 1.8 automatic default, moved up with the window.

This is the third time a stored number that was never chosen has had to follow a default,
and it is the one case where the file's own rule is uncomfortable. `adoptAutoCompaction`
above deliberately leaves `auto: true` at the old threshold alone, on the grounds that
switching it on was a decision — but that was written when `auto: false` was the shipped
default. Since 1.8 the app writes `auto: true` at 300k for itself, so the two populations
are no longer distinguishable in the file, and the larger of them never decided anything.

They move. A threshold that is any other number was typed by somebody and stays.

There is no matching migration downward: 400k is what this now defaults to, so a config
that already holds it, whether from 1.7 or from a person, simply keeps it.

## `effectiveCapabilities`

Read-only mode is enforced here as well as at the tool layer, so the effective
capability set can never disagree with what the UI shows.

## `effectiveCapabilities > capped`

Derived from WRITE_CAPABILITIES rather than listed again here, so adding a new

writing capability cannot accidentally leave it enabled in read-only mode.

## `persistConfig`

Only publish the new in-memory state after the durable write succeeded. A disk

error must not leave the UI believing settings were saved when they were not.

## `updateConfig`

Atomically updates settings from the latest committed state.

The callback itself runs inside the queue. This matters more than merely queuing the
final file write: a root change and a permission change that start at the same time
must each see the result of the one ahead of it instead of composing two stale full
Config objects and letting the later write silently erase the earlier change.

## `saveConfig`

Replaces the complete config. Prefer updateConfig for read-modify-write changes.
