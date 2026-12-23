# Technical debt of feature 001

| Source | Item |
|---|---|
| Analysis 1, D4 | The constitution (Verification) wants the count of requests of each check that makes load on ChatGPT. V23 to V31, V26b and V39 give no count: the checks do not exist yet, and no source shows their requests. T041 and T043 add each count from the request history of the service when they add the check. |
| Analysis 1 of run 14354d84, D1 | The same rule for V33 to V38. They give the count of accepted messages, and V34 the count of send requests, but not the count of `stream_status` reads. T048 (V33 to V37) and T049 (V38) add each count when they add the check. |
