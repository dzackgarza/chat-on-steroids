# Design notes: `interface/assistant-ui/src/ui/components/react/assistant-ui/utils/range.ts`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `clamp`

Range normalization for the numeric props the elements take.

Elements are driven by a caller's state, so a prop can arrive negative, past
the end of its collection, or NaN. Left raw, those reach the DOM: a negative
percentage is an invalid CSS width that the browser drops, leaving a bar at
its natural full width, and a negative slice length counts from the end of
the array instead of returning nothing.

Constrains a value to `min…max`. NaN is decided first and maps to `min`.
For any other value, an empty collection can invert the bounds and `max`
wins there: `clamp(3, 1, 0)` is `0`, which is what lets a floor of one item
still yield none.

## `take`

The first `count` items, for a `count` that may be out of range.

## `indexIn`

The position `index` names in `items`, for an `index` out of range.

## `at`

The item at `index`, for an `index` that may be out of range.

## `pct`

`value` as a share of `total`, as a percentage in `0…100`.

## `announced`

A `0…100` share as it should be announced. `pct` divides, so a share that
reads as a whole number on screen can still reach `aria-valuenow` carrying
float error, which a screen reader reads out in full.

## `progressOf`

A count of completed items out of `total`, in `0…total`.
