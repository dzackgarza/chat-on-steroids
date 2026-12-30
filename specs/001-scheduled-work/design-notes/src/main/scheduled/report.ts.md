# Design notes: `src/main/scheduled/report.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The report of scheduled work in plain language, and the truth audit: a comparison of the
run records with ChatGPT's own records.

## `reasonSentence`

One sentence for each reason, in the words of the specification.

## `temporarySentence`

One sentence for each interrupted state of a temporary run. It says if acceptance is
known, and why recovery stopped.

## `AuditRow > chatgpt`

What ChatGPT's records say about the message of this run.

## `AuditRow > agrees`

null: the comparison could not be made.

## `AUDIT_CANDIDATES`

Candidates of one run that the audit reads in full. More than this is reported, not read.

## `AUDIT_MESSAGE_CHECKS`

The newest runs that the audit checks by the identifier of their message.

## `CREATION_TOLERANCE_MS`

A new conversation is made at the time ChatGPT's server accepted the first message.

## `audit`

Compares each run of the period with ChatGPT's records. Reads only; it sends nothing.

## `audit > facts`

One call names up to ten conversations: whether ChatGPT has each, and when it was made.

## `audit > made`

The record says that ChatGPT got no message. Look for a conversation that has it.
