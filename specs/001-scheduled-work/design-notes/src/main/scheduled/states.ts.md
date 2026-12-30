# Design notes: `src/main/scheduled/states.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The closed lists of scheduled work. specs/001-scheduled-work/data-model.md is their
definition. A value outside a list is a defect, never a default.

## `TRANSITIONS`

Each permitted change of status. `runs.ts` refuses a change that is not here. `unresolved`
can become `working`, because a connector claim proves that ChatGPT accepted the message.

## `waitReasonSchema`

Why a run cannot send now. Each value has a live observation; the date is in
docs/scheduled-work-states.md. `unknown_state` carries the raw facts of a state that has
no name yet. `temporary_chat_unavailable` means that the page or the request was not a
Personalized Temporary Chat; nothing was sent.

## `evidenceSourceSchema`

Where the evidence for a change came from. The rank is in the constitution, principle II.

## `powerSchema`

ChatGPT's power control: the five positions of its picker. A task names a position, because
the positions stay while model slugs change. The send request of the page is then checked
against what the position must give. Positions marked "seen" were read from the page's own
requests on 2026-11-25; an unseen row that is wrong stops a send and sends nothing.

## `requestMatchesPower`

Whether the model and effort of a send request are what a power position gives.

seen: gpt-6-pro, no effort

seen: gpt-6-2-thinking, max
