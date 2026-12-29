---
title: Find finished work
---

To find what happened to a ticket, ask a local main or tower to search for its number, or run `sb past MP-721`.
Each result identifies a session or an old daily note.
Teammates cannot use this search in a remote turn.

For a narrower search, call `find_past` with `{"query":"MP-721 checkout","days":14,"kinds":["wrap"]}`.
This looks for wrap summaries from the last two weeks.
You can also search completed todos (`todo`), imported answers (`answer`) and daily notes (`daily`).
Use `project` for an exact project name and `limit` to change the default of five results.
The whole reply fits in 2 KB.

The server records completed todos and wrap summaries automatically.
To include older work and submitted answers, run `sb past fill --dry-run` to count the entries still available in main sessions.
Run `sb past fill` with the server running to save them.
If you stop it, repeat the command to continue.
The import never changes your sessions or daily notes.
