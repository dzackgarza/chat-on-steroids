# Design notes: `src/main/rules-gate.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

A workstream's chat must read its repository's AGENTS.md before it may act.

Nothing else guarantees that a chat has seen the rules it is working under. A fresh chat is
told "read AGENTS.md", and whether it does is up to the model; replacement chats reached for
the TODO first and worked for hours against rules they had never opened. So the rules file
is a gate. Until every line of `<workspace>/AGENTS.md` has been returned to this conversation
by the `read` tool, any tool that can act (exec, patch, agents) is refused with the ranges
still unread. Reading tools stay open, since reading is how the gate is passed.

Coverage belongs to the conversation, not to the claim. A chat that re-attaches after a
restart or recovery has the file in its context already; a replacement chat does not.
Coverage is durable (`rules-coverage`): forcing every chat to re-read a 200 KB file after
each app restart was pure load on the account, and ChatGPT flagged it as unusual activity.

## `RULES_EXEMPT_TOOLS`

Tools that only read. They stay available so the rules can be read at all.

## `Coverage > path`

Real path of the rules file this coverage is for.

## `Coverage > read`

Disjoint, sorted, inclusive line intervals already returned to this conversation.

## `load`

Loads the durable coverage once per app lifetime.

## `readerKey`

The conversation that has (or has not) seen the rules, by the strongest evidence the call has.

Coverage is about what is in one conversation's context. A row with no bound conversation
used to fall back to the claim id, which rotates on every reclaim, so the scheduled
orchestrator was made to reread the whole file on every tick of one conversation: 432 full
rereads of a 3,700-line file by 2026-10-21. The connector session key is measured stable
across one chat's calls and distinct across concurrent chats (connector-session.ts), so it
names that conversation when nothing exact does; the claim is the last resort.

## `rulesVirtualPath`

The virtual path of the rules file for a workstream, or null when it has none.

## `noteRulesRead`

Records lines the `read` tool returned. Called for every text section it produces; only the
calling workstream's own rules file counts.

## `noteRulesRead > path`

readOne() hands over resolvePath()'s canonical real path; no further resolution is needed.

## `RulesFile`

What rules a workstream works under. Each variant is a case observed in the fleet.

e.g. the read-size probes: no repository at all

an approved root that carries no AGENTS.md

## `rulesGateRefusal`

Null when the calling workstream may act; otherwise the refusal text, naming what is unread.
`resolveWorkspace` is resolvePath() on an app-owned, approved workspace: its failure is a
broken contract and propagates.

The emergency recovery credential carries no claimed workstream; it is exempt by design.
