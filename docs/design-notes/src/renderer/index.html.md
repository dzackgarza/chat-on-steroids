# Design notes for `src/renderer/index.html`

## `svg sprite`

Icon sprite. Inline so there is no request and no font, and every glyph
        inherits currentColor. Stroke-based on a 24 grid; every <use> carries a
        viewBox or the browser shows the top-left corner of that grid.

## `g i-mark`

The product mark: the same folder-behind-a-message shape as the app and
            extension icons (scripts/make-icon.mjs), drawn in stroke for this grid.

## `div field`

Desktop is a second connector in ChatGPT, so on this method it needs a
                      second tunnel of its own. Hidden unless desktop permissions are on, so
                      nobody is asked to create a tunnel for a feature they never enabled.

## `div connectors`

One card per connector. The name and description are what ChatGPT matches
                      on when it decides whether to load a connector's tools at all, so both are
                      given as copyable text rather than described.

## `li step`

The extension is setup, not settings. It is what lets this app see which chat a
tool call came from, so the timeline, Compact & resume and sub-agents are all
dark without it — which made "buried in a settings pane behind a gear" exactly
the wrong place for the one-time instructions.

## `section card is-session`

`is-session` is load-bearing, not decoration. This card has four children
where every other card has three, and the stylesheet has to know which row
gets the flexible track. Getting that wrong is what put the view switcher in
the middle of an empty card and painted the timeline over the header.

## `h2`

Two rows on purpose. All five controls plus the session title used to share
one flex row, and at the window's own default size that pushed "Compact &
resume" — the primary action of this card — entirely off the right edge. The
title ellipsizes; the primary actions never shrink; the view switcher, which
is navigation rather than an action, gets its own slim row below.

## `h2`

A gear and nothing else. Compact & Resume is pressed in the ChatGPT tab, next
to the composer, because the chat is what writes the brief — a second button
here would be a second way to start the one thing that must happen once.
Settings is a property sheet for the whole feature, not a third view of this
session, so it hangs off the gear rather than sitting in the switcher.

## `div seg`

Only shown while a multi-agent run has agents in this session.

## `div view`

the brief the last compaction left behind

## `div view`

Settings, and only settings that change behaviour.

Three rows. Everything that used to be explained in six paragraphs here is
either a fact about where files go - which belongs in the docs, not in a
property sheet - or a threshold that now has exactly one number instead of
three overlapping ones. The pairing instructions moved into Setup, where
the rest of the once-only work already lives.

## `div setting`

One number, not three. "Suggest at", "urgent at" and "compact at" were
separate inputs measuring the same estimate, so the meter could turn red
somewhere the trigger would never fire. This is the threshold; the meter
is derived from it.

## `div setting`

The goal loop.

One block because these controls make one decision: a second model,
given this conversation, writing the next user message when ChatGPT stops.
The key comes first because nothing below it works without one - the
switch says so in its own hint rather than leaving somebody to find out
from a failure in the browser.

## `div setting`

The catalogue is several hundred models long and changes weekly, so it is
not fetched until somebody actually asks to change the one in use - and
then twenty at a time, newest release first.
