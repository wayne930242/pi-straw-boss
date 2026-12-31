---
paths:
  - "herdr-plugin/**"
  - "herdr-reaper/**"
  - "src/host/herdr/**"
---

# Herdr

- A sub workspace is ours only when `herdr worktree open` said `already_open: false`. Close a primary workspace that Herdr opened for us only when `herdr pane list` shows nothing but its recorded root pane, with no agent: other sessions' workers land there too, and `workspace close` does not refuse for them.
- On Windows the API is the named pipe `\\.\pipe\<socket path>`; `herdr.sock` is only a marker file. `pane process-info` names just the shell of a pane without an agent, so it cannot prove a pane idle there.
- The server's PATH holds only the system folders. Agent names match `^[a-z][a-z0-9_-]{0,31}$` and are unique per server. Retry `agent start` only on `agent_pane_busy`.
- Send a slash command as `send-text`, one second, `send-keys enter`. `send-keys` refuses home, end, pageup and pagedown; two Escapes need two calls about 60 ms apart.
- A workspace whose last pane ends sends `pane.exited` only. A plugin hook cannot stop a close, and a `[[startup]]` process outlives `plugin disable`.
