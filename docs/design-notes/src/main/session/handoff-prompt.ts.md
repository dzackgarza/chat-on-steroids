# Design notes: `src/main/session/handoff-prompt.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `HANDOFF_BRIEF_RULES`

What a handoff brief has to contain, in one place.

One caller, now. These rules used to be shared with an external writer — a second model
that was handed a packed recording of the session and asked for the same document — and
keeping the two prompts from drifting was the reason this file exists. That path is gone:
the brief is written by the ChatGPT conversation that *is* the recording, and the answer it
writes is the brief. What survives is the specification of the document itself, which is
worth having in one named place whatever ends up reading it.

The rules and headings.

## `nativeHandoffPrompt`

The instruction typed into the ChatGPT conversation being compacted.

The model is already the participant rather than a reader of a transcript, so there is no
recording to hand it and "the tool evidence" is its own call history.

The brief leaves as the answer, deliberately. A tool call is a thing the model can retry,
skip, or make three different versions of, and every one of those was a way for a
compaction to end with the wrong brief or none. An answer cannot be retried: the page
watches this exact generation, and whatever it finally wrote is what gets carried across.
So there is nothing here to call, and nothing to get right except the writing.
