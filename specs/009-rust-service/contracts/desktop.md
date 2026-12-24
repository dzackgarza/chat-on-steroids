# Desktop tools

The service on Windows serves `observe` and `computer` at `/mcp/desktop/SECRET`, apart from Core. On Linux and macOS this address does not exist. The content below is the behaviour of the TypeScript app at [253e7822](https://github.com/dzackgarza/chat-on-steroids/tree/253e7822b242a8d1931c15ca4bd8666c4ca49a97): `src/main/mcp/tools-desktop.ts` (arguments and replies), `src/main/computer/index.ts` (frames, references, checks) and `src/main/computer/helper.ts` (the PowerShell helper). Two things differ. The helper also does the clipboard actions. It sends the navigation keys as extended keys in both programs, because Shift with End selected no text without that flag. [Windows-MCP](https://github.com/CursorTouch/Windows-MCP) has the same kind of tools with other names and arguments. It does not have these frames and permissions, so it cannot replace them without a change for the callers.

A claimed workstream comes from Core. Each call passes its `workstream_id`. An unknown field, a value outside its bounds and the combinations named below are refused before any action.

## Permissions

| Permission | Publishes | Allows |
| --- | --- | --- |
| `screen` | `observe` | `observe`, and `verify` and result pictures of `computer` |
| `control` | `computer` | Each action except `wait` and the clipboard actions |
| `clipboardRead` | `computer` | `read_clipboard` |
| `clipboardWrite` | `computer` | `write_clipboard` |

The service checks every permission of a batch before its first action. A missing permission gives `TOOL_DISABLED` and no action runs. A tool stays in the list after its permission goes off, until the connector disconnects, and refuses.

## observe

`observe` reads. It never takes the focus.

| Argument | Value | Default |
| --- | --- | --- |
| `what` | `active`, `windows`, `window` or `ui` | `active`; `window` with `wait_for` |
| `window` | Window id, 1 to 4294967295, for `window` and `ui` | The window in front |
| `match` | At most 300 characters: title or program for `windows`, name or automation id for `ui` | No filter |
| `wait_for` | 1 to 300 characters: wait for a window with this text in its title | None |
| `timeout_ms` | 0 to 60000, with `wait_for` | 10000 |
| `screenshot` | Whether to include a picture, for `active` and `window` | True |
| `max_width` | 320 to 2560 pixels, when a picture is made | 1280 |
| `max_elements` | 1 to 100 windows or controls | 60; 30 for `ui` with `match` |

`observe` refuses `timeout_ms` without `wait_for`, `window` with `wait_for` or outside `window` and `ui`, `match` outside `windows` and `ui`, `screenshot: true` with `windows` or `ui`, and `max_width` when no picture is made.

For `windows` the reply gives the size of the desktop and, for each window, its id, program, position, size, state and title. For the other modes it gives the window, its bounds, a snapshot id, the controls with their references, and a PNG picture with its frame id. `active` with `screenshot: false` gives only the window and its bounds, `ui` gives no picture, and `ui` with `match` gives the window id, the snapshot id and the controls. With no window in front, `active` and `ui` without `match` give the picture of the primary monitor, and `active` with `screenshot: false` gives only the size of the desktop. If Windows gives no background picture of a window, the reply says that the pixels come from the visible screen.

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

`x` and `y` are integers from -100000 to 100000 in pixels of the frame `frameId`. The point must lie in the frame. `frameId` is at least 1.

`verify` waits for a state after the actions: `until` is `foreground` (needs `window`), `window_exists` or `window_closed` (need `match`), or `ui_appears` or `ui_disappears` (need `match`, take `window` and `role`). `match` has 1 to 300 characters and `role` 1 to 100. An argument that the chosen state does not take is refused. `timeout_ms` is 0 to 10000, default 2000. `capture` is `on_change`, `always` or `never`; without it `verify` makes no picture.

`captureAfter`, or a `verify.capture` other than `never`, returns a picture. At most one of `captureWindow`, `captureFull` and `captureCrop` selects its subject, and `captureMaxWidth` its width, 320 to 2560, default 1280 or the width of the crop. These four are refused when no picture is asked for. `captureCrop` has `x` and `y` from 0 to 100000 and `width` and `height` from 1 to 100000 in pixels of the frame `frameId`. With no subject the picture is the primary monitor, or the window in front when the owner limits pictures to one window.

The reply names the completed actions, the pointer position, each clipboard text that was read, at most 16000 characters each and 64000 in total, and the verified state.

## Refusals

| Code | Cause |
| --- | --- |
| `FRAME_REQUIRED` | A pixel action has no `frameId`. A crop without `frameId` is a refused argument, and a pixel action before the first picture is refused with the text "Take a screenshot first" |
| `STALE_FRAME` | The frame is not one of the last 16, or its window moved or changed size before the start of the run of the action. The pixel action sends no input |
| `OUT_OF_FRAME` | A point lies outside the frame |
| `UNKNOWN_UI_REF`, `STALE_REF` | The reference was not issued, or an earlier helper process issued it |
| `PARTIAL_BATCH` | An action failed. The text gives the number of completed actions, which can be 0, the index of the failed one and its cause |
| `POSTCONDITION_FAILED` | The actions ran and `verify` did not see its state |
| `WAIT_TIMEOUT` | No window matched `wait_for` in time |
| `VERIFY_TIMEOUT` | The cause in `POSTCONDITION_FAILED` when the time ended |
| `WINDOW_NOT_FOUND`, `FOCUS_FAILED`, `CAPTURE_FAILED`, `STALE_UI_SNAPSHOT`, `STALE_UI_REF`, `UI_ELEMENT_GONE`, `UI_ELEMENT_DISABLED`, `UI_ELEMENT_OFFSCREEN`, `UI_VALUE_UNSUPPORTED`, `UI_VALUE_READONLY`, `UIA_FAILED`, `BAD_KEY`, `BAD_ACTION`, `BAD_REQUEST`, `HELPER_ERROR` | The helper refused; `HELPER_ERROR` is a failure without its own code. The service returns the code and text unchanged |

The references, the retained frame and its points are checked for the whole batch before its first action. The helper checks the place and size of the window again at the start of each run of desktop actions. A `wait` or clipboard action ends a run, so earlier actions of the batch can already be complete. The helper also reads and writes the clipboard for the service, so a batch with only clipboard actions needs it too. One batch, with its verification and its picture, runs without another desktop call between its steps.

## Example

1. `observe` with `what: "window"` and a window id returns frame 7 and the reference of a text field.
2. `computer` with `set_value` on that reference writes the text. `click` at a point of frame 7 presses a button.
3. The owner moves the window. The next `click` with frame 7 is refused with `PARTIAL_BATCH`, 0 completed actions and the cause `STALE_FRAME`. A new `observe` gives frame 8.
