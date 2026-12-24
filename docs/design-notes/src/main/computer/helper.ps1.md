# Design notes: `src/main/computer/helper.ps1`

These notes were comments in the script. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `(file)`

The Windows side of computer use, as one PowerShell script.

Everything that needs the Win32 API lives here rather than in a native module, so
the app still ships with nothing to compile and nothing to rebuild per Electron
version. Both programs give the script to `powershell.exe` in the variable
`CLF_HELPER` and start it with an encoded command; it reads one JSON request on stdin
and prints one JSON reply, so neither program builds a command line out of
model-supplied text.

Input is synthesised with SendInput, not the older mouse_event/SendKeys pair:
SendInput is what Windows itself treats as real input, it batches atomically, and
KEYEVENTF_UNICODE lets `type` send any character rather than only what a US
keyboard layout can reach.

## `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`

Without this the reply is written in the console codepage, and any window title
with a non-ASCII character comes back as mojibake.

## `[Console]::InputEncoding = [System.Text.Encoding]::UTF8`

And the same in the other direction, which was missing. Requests are written to this
process's stdin as UTF-8, but [Console]::In decodes them through the legacy OEM input
codepage, so every non-ASCII character in a request was corrupted before ConvertFrom-Json
ever saw it: an em dash (E2 80 94) arrived as three CP437 characters and was then typed
into the target window exactly as mangled. That hits every textual argument the helper
takes — type, set_value, UIA queries — not only keystrokes.

## `public static void Move(int x, int y)`

SendInput takes absolute coordinates normalised to 0..65535 across the whole
virtual desktop, not pixels, so every monitor layout works with one formula.

## `if (dy != 0) batch.Add(Mouse(MOUSEEVENTF_WHEEL, 0, 0, unchecked((uint)(-dy * 120))));`

Positive scroll_y means "scroll down" for the caller; the wheel API is the
other way round, hence the negation.

## `bool extended =`

Windows reads Home, End, the arrows, Insert and Delete without the extended flag as
keypad keys, so Shift with End selected no text.

## `public static void Type(string text)`

Types literal text, layout-independently.

## `if (batch.Count >= 200) { Send(batch.ToArray()); batch.Clear(); }`

SendInput caps out on very long batches; flush in chunks.

## `public static void Press(ushort[] vks)`

Presses keys together, holds the chord briefly, then releases in reverse.
Sending down+up for an entire chord as one zero-delay batch is accepted by
SendInput but some Windows apps miss system shortcuts such as ALT+F4. Keeping
the modifiers physically down for a few milliseconds makes the sequence match
a real keyboard much more closely without making ordinary shortcuts feel slow.

## `public static void WriteClipboard(string text)`

The helper reads its requests and answers no window message. A program that owns the
clipboard must answer them, or the next copy of any program waits and fails. The write
therefore runs on its own thread, and the end of that thread leaves no owner.

## `public static string Screen()`

Virtual desktop rect, then the primary monitor's size.

## `if ((GetWindowLong(h, -20) & 0x00000080) != 0) return true;`

WS_EX_TOOLWINDOW: palettes and other chrome the user never thinks of as
a window, which would otherwise bury the real ones.

## `public static bool Focus(long handle)`

Windows refuses SetForegroundWindow to a process that does not own the current
foreground window. Briefly attaching to that window's input thread is the
long-standing way to be allowed to do it.

## `static string SavePng(Bitmap shot, int maxW, string file)`

Grabs a screen region and saves it as a PNG no wider than maxW.

The scaling happens here rather than after the fact because a 4K PNG is slow to
write, slow to read back and slow to base64, and nothing downstream ever wants
one. Returns the size actually written.

## `public static string CaptureWindow(long handle, int maxW, string file)`

Captures a classic top-level window without changing the foreground.

## `function Vk([string]$name)`

Requests arrive as one JSON object per stdin line. The process stays alive, so the
expensive Add-Type/C# compilation above happens once instead of on every MCP call.
Model-supplied text is data parsed by ConvertFrom-Json and is never evaluated as
PowerShell source.

## `$timer = [Diagnostics.Stopwatch]::StartNew()`

Activation is asynchronous for some windows. Confirm the actual foreground state and
stop as soon as it lands instead of charging every call one fixed 120 ms sleep.

## `$null = $element.Current.IsEnabled`

Reading Current is the liveness check. The element object itself is the cached handle;
never rescan by RuntimeId, because Microsoft permits RuntimeId reuse over time.

## `Assert-Focused $id`

A semantic control without InvokePattern has to fall back to physical input. Make
that last resort explicit and safe: the referenced window, not an overlay at the
same desktop coordinates, must be foreground before the pointer goes down.

## `$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker`

ControlView avoids the enormous raw Chromium implementation tree. TreeWalker lets the
limit bound traversal work as well as output; FindAll(Descendants) materialised the full
tree before maxResults could stop it. CacheRequest fetches the projection properties in
bulk rather than paying one cross-process provider call for every Current field.

## `if ($null -ne $id -and $request.file)`

PrintWindow is background-first and leaves the foreground alone. Providers that reject
it fall back to truthful screen pixels, explicitly marked as potentially occluded.

## `Assert-Focused $id`

A background snapshot is safe to observe, but physical coordinates must land on that
exact window rather than on an overlay. Focus only here, on the mutating path.

## `$null = [Clf]::ForegroundId()`

Touch both Win32 and UIA without reading pixels or changing focus. Connector startup
can pay Add-Type and provider initialization before the first model-facing action.
