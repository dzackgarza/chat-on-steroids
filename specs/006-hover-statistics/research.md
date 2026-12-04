# Research: statistics on hover

## Tokenizer

**Decision**: the encoding `o200k_base`, counted with the npm library `gpt-tokenizer`
(MIT, version 4.1.2, <https://github.com/niieani/gpt-tokenizer>), with
`countTokens(text, { disallowedSpecial: new Set() })`.

**Evidence for the encoding** (read 2026-12-05):

- OpenAI's reference tokenizer `tiktoken` maps model names to encodings in
  `tiktoken/model.py` (revision `212b893`, 2026-08-17,
  <https://github.com/openai/tiktoken/blob/212b893ba940cba53476851103d2e5c1d0020c6e/tiktoken/model.py>):
  the prefix `gpt-5` and the names `o1`, `o3`, `o4-mini`, `gpt-4.1`, `gpt-4o` map to
  `o200k_base`; `gpt-oss-` maps to `o200k_harmony`; `gpt-4` and `gpt-3.5-turbo` map to
  `cl100k_base`.
- The account answers with the model slugs `gpt-5-2-thinking`, `gpt-5-5-thinking`,
  `gpt-5-6`, `gpt-5-6-pro`, `gpt-6`, `gpt-6-thinking`, `gpt-6-pro`, `gpt-4o` and others
  (`docs/chatgpt-backend-api.md`, message metadata, 2026-12-03). The prefix `gpt-5` of
  `tiktoken` covers the `gpt-5-*` slugs.
- `tiktoken` has no mapping for the GPT-6 family. Issue openai/tiktoken#608 (closed
  2026-10-17) reports that `encoding_name_for_model("gpt-6-astra")` raises `KeyError`;
  issue #629 (open) asks for the encodings of the newer models; pull request #616
  (open) maps the prefix `gpt-6` to `o200k_base` and states that this is "a practical
  compatibility basis, not an authoritative guarantee".
- An independent measurement (repository `williamliu-ai/token-count-compare`, commit
  `8d8a217`, 2026-09-26) counted 31 fixed inputs with the token-count answer of the
  provider for GPT-5.5, GPT-5.6 Sol/Terra/Luna and GPT-6 Astra/Sol/Luna: all seven
  models gave 44,794 tokens and agreed on each of the 31 inputs.
- Conclusion: `o200k_base` is the published encoding of the GPT-5 family, and the
  measured counts of the GPT-6 family equal those of the GPT-5 family. No published
  source names another encoding for a model of the account. The count is the count of
  `o200k_base`; when OpenAI publishes another encoding for a model that the account
  uses, this decision changes.

**Evidence for the library** (read 2026-12-05):

- `gpt-tokenizer` 4.1.2 (npm, last release 2026-11-10; repository revision `785c269`) is a
  TypeScript port of `tiktoken`. Its README states that the default import uses
  `o200k_base`, "the encoding used by modern OpenAI models including GPT-5, GPT-4.1,
  GPT-4o, and the o-series", that it supports all OpenAI encodings, and that the test
  cases of `data/TestPlans.txt` check its agreement with the Python `tiktoken`. It has
  `countTokens(text, encodeOptions)`.
- By default the library disallows all special tokens: a text that holds the text of a
  special token makes `encode` and `countTokens` throw. The option
  `disallowedSpecial: new Set()` makes such text ordinary text. Chat text can hold such
  strings, so the service passes the option (spec FR-003).
- Alternatives: `js-tiktoken` 1.0.21 and `tiktoken` 1.0.22 (WASM) of the repository
  `dqbd/tiktoken` (MIT) have their last release on 2025-08-09. `gpt-tokenizer` is pure
  TypeScript, has the more recent release and names the GPT-5 family. It is the choice.
- The command-line list of FR-015 of feature 003 counts tokens at four characters for
  each token. This feature does not change that command.

**Independent check**: T003 compares the count of the service with the count of the
Python `tiktoken` (`uvx --from tiktoken`), `get_encoding("o200k_base")`,
`encode(text, disallowed_special=())`, on one fixed text that holds Markdown, TeX, code,
non-Latin script and the string `<|endoftext|>`.

## Hover card

**Decision**: copy the hover card of the Open WebUI fork.

- `OW` `layout/Sidebar/ChatHoverPreview.svelte` (revision `f4cd6d25c`): a `LinkPreview`
  card of bits-ui, `side="right"`, `align="start"`, `sideOffset` 12, width 20 rem,
  class `hidden md:block`; a header line with the title and a turn count. Its turn
  count counts user and assistant messages; this feature counts user messages
  (the owner's definition).
- `OW` `layout/Sidebar/FolderHoverPreview.svelte`: the card of a folder: icon and name,
  then a line with the count of chats (`toLocaleString()`).
- `OW` `chat/Placeholder/FolderChatLink.svelte`: the `LinkPreview.Root`,
  `LinkPreview.Trigger` and card around a chat link.
- The reference card of a chat also shows a preview of the messages
  (`ChatPreview.svelte`, which reads the chat). This feature shows statistics only, so
  the card reads nothing.
