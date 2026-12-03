# Design notes: `scripts/tests/test_chat_list.py`

These notes were comments in the source file. Each heading names the code that the notes are about.
The notes are in the sequence of the code.

## `WINDOW`

minutes

## `test_a_turn_running_now_is_busy_even_though_the_sidebar_time_is_old`

The sidebar list froze at 12:54 while the turn ran; the batch update_time follows it.

## `test_a_stale_streaming_flag_is_not_invented_into_a_page_error_or_a_busy_turn`

An old IS_STREAMING flag is not a live stream and does not prove that a page displayed an error. The real error is available only from a live tab. Not an active chat in a ten-minute window.

## `test_a_chat_whose_metadata_read_failed_stays_listed_with_its_status`

A 429 once emptied the whole list because rows with no time were treated as inactive.

## `test_a_tab_showing_the_delivery_timeout_banner_is_listed_as_an_alert_with_its_text`

Captured 2026-11-22: tab marked `complete`, server said COMPLETE, last update hours old, page showed <aside role="alert">Message delivery timed out. Please try again.</aside>.
