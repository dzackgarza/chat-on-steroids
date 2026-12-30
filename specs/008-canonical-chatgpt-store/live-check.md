# Live check of the installed units (draft, T008)

The code and the offline cases of T003 are on `main` (`just test-chat-recovery`). This draft adds the live check of the installed units. It needs the laptop, because the hourly timer and the service unit are installed there.

1. Install `systemd/chat-on-steroids-sync.service` and `.timer` through the owning deployment. FR-014 also requires `Restart=on-failure` on the unit of the service.
2. Let the hourly runs empty the queue. Close the interface.
3. `just live-scheduled-sync before`. Give the unit as `unit=NAME` when it is not `chat-on-steroids.service`.
4. On ChatGPT.com create one chat and archive another one. At once: `just live-scheduled-sync after CREATED_ID ARCHIVED_ID`. This runs `just _accept-scheduled-sync` on the retained record.
5. The commit gate reads the same record. A hash protects it.

Checked: `_accept-scheduled-sync` accepts a constructed correct record and refuses a changed record, a second body read of the new chat, and a service unit with no restart. The live part is not run. The failed upstream reads, the ended session and the recovery of T004 are not in this recipe; the retained runs of T007 and `just live-chat-sync` hold them.
