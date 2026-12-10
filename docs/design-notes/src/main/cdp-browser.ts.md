# Design notes: `src/main/cdp-browser.ts`

Each heading names the code that the notes are about. The notes are in the sequence of the code.

## `configureCdpSleepWake`

The sleep/wake tab driver, over the CDP HTTP endpoint of the browser hooks above. Unlike the
opener it throws on failure on purpose: sleep-wake.ts treats a failed close/open as the loud
abort of that sleep or wake, never as something to paper over. /json/new is PUT-only on
current Chrome, and /json/close/<id> is the HTTP form of Target.closeTarget. Each page it
opens is reported to the bridge (`noteConversationPage`) with its conversation, so that the
tab reaper can tell when the page did not show that conversation.
