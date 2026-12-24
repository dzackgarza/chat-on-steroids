# Desktop tools

The service on Windows serves `observe` and `computer` at `/mcp/desktop/SECRET`, apart from Core. On Linux and macOS this address does not exist. The content below is the behaviour of the TypeScript app at [253e7822](https://github.com/dzackgarza/chat-on-steroids/tree/253e7822b242a8d1931c15ca4bd8666c4ca49a97): `src/main/mcp/tools-desktop.ts` (arguments and replies), `src/main/computer/index.ts` (frames, references, checks) and `src/main/computer/helper.ts` (the PowerShell helper). [Windows-MCP](https://github.com/CursorTouch/Windows-MCP) has the same kind of tools with other names and arguments. It does not have these frames and permissions, so it cannot replace them without a change for the callers.

A claimed workstream comes from Core. Each call passes its `workstream_id`. An unknown field, a value outside its bounds or an argument that the chosen mode does not use is refused before any action.

## Permissions

| Permission | Publishes | Allows |
| --- | --- | --- |
| `screen` | `observe` | `observe`, and `verify` and result pictures of `computer` |
| `control` | `computer` | Each action except `wait` and the clipboard actions |
| `clipboardRead` | `computer` | `read_clipboard` |
| `clipboardWrite` | `computer` | `write_clipboard` |

The service checks every permission of a batch before its first action. A missing permission gives `TOOL_DISABLED` and no action runs. A tool stays in the list after its permission goes off, until the service restarts, and refuses.

## observe

`observe` reads. It never takes the focus.

| Argument | Value | Default |
| --- | --- | --- |
| `what` | `active`, `windows`, `window` or `ui` | `active`; `window` with `wait_for` |
| `window` | Window id, 1 to 4294967295, for `window` and `ui` | The window in front |
| `match` | At most 300 characters: title or program for `windows`, name or role for `ui` | No filter |
| `wait_for` | 1 to 300 characters: wait for a window with this text in its title | None |
| `timeout_ms` | 0 to 60000, with `wait_for` | 10000 |
| `screenshot` | Whether to include a picture, for `active` and `window` | True |
| `max_width` | 320 to 2560 pixels, when a picture is made | 1280 |
| `max_elements` | 1 to 100 windows or controls | 60 |

The reply gives the window, its bounds, a snapshot id, the controls with their references, and a PNG picture with its frame id. With no window in front it gives the picture of the primary monitor. If Windows gives no background picture of a window, the reply says that the pixels come from the visible screen.

## computer

`actions` holds 1 to 20 actions, run in order.

| Action | Arguments |
| --- | --- |
| `click_ref` | `ref`, 1 to 64 characters |
| `set_value` | `ref`; `text`, at most 20000 characters |
| `click`, `double_click` | `x`, `y`; `button`: `left`, `right` or `middle`, default `left` |
| `move` | `x`, `y` |
| `drag` | `path` of 2 to 64 points; `button` |
| `scroll` | `x`, `y`; `scroll_x`, `scroll_y` from -10000 to 10000, default 0 |
| `type` | `text`, at most 4000 characters |
| `keypress` | `keys`, 1 to 6 names of at most 20 characters, pressed together |
| `focus` | `window` |
| `wait` | `ms`, 0 to 10000, default 2000 |
| `read_clipboard` | None |
| `write_clipboard` | `text`, at most 100000 characters |

`x` and `y` are integers from -100000 to 100000 in pixels of the frame `frameId`. The point must lie in the frame.

`verify` waits for a state after the actions: `until` is `foreground` (needs `window`), `window_exists` or `window_closed` (need `match`), or `ui_appears` or `ui_disappears` (need `match`, take `window` and `role`). `timeout_ms` is 0 to 10000, default 2000. `capture` is `on_change`, `always` or `never`.

`captureAfter`, or a `verify.capture` other than `never`, returns a picture. One of `captureWindow`, `captureFull` and `captureCrop` selects its subject, and `captureMaxWidth` its width, 320 to 2560. `captureCrop` has `x`, `y`, `width` and `height` in pixels of the frame `frameId`. With no subject the picture is the primary monitor, or the window in front when the owner limits pictures to one window.

The reply names the completed actions, the pointer position, each clipboard text that was read, at most 16000 characters each and 64000 in total, and the verified state.

## Refusals

| Code | Cause |
| --- | --- |
| `FRAME_REQUIRED` | A pixel action or a crop has no `frameId` |
| `STALE_FRAME` | The frame is not one of the last 16, or its window moved or changed size. The pixel action sends no input |
| `OUT_OF_FRAME` | A point lies outside the frame |
| `UNKNOWN_UI_REF`, `STALE_REF` | The reference was not issued, or an earlier helper process issued it |
| `PARTIAL_BATCH` | An action failed after others ran. The text gives the number of completed actions and the index of the failed one |
| `POSTCONDITION_FAILED` | The actions ran and `verify` did not see its state |
| `WAIT_TIMEOUT` | No window matched `wait_for` in time |

References and frames are checked for the whole batch before its first action. One batch, with its verification and its picture, runs without another desktop call between its steps.

## Example

1. `observe` with `what: "window"` and a window id returns frame 7 and the reference of a text field.
2. `computer` with `set_value` on that reference writes the text. `click` at a point of frame 7 presses a button.
3. The owner moves the window. The next `click` with frame 7 is refused with `STALE_FRAME`. A new `observe` gives frame 8.
