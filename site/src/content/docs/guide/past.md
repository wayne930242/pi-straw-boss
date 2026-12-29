---
title: Find finished work
---

To find what happened to a ticket, ask a local main or tower to search for its number, or run `sb past MP-721`.
Each result identifies the session or file. Dates are local. `MEMORY.md` entries have no date, so a `days` filter leaves them out. A `[weak]` result matches only part of the query.
Teammates cannot use this search in a remote turn.

For a narrower search, call `find_past` with `{"query":"MP-721 checkout","days":14,"kinds":["wrap"]}`.
This looks for wrap summaries from the last two weeks.
You can also search completed todos (`todo`), imported answers (`answer`), daily notes (`daily`) and global or project `MEMORY.md` files (`memory`).
Use `project` for the name of the main checkout and `limit` to change the default of five results. A project search still includes daily notes.
The whole reply fits in 2 KB.

The server records completed todos and wrap summaries automatically.
To include older work and submitted answers, run `sb past fill --dry-run` to count the entries still available in main sessions.
Run `sb past fill` with the server running to save them.
If you stop it, repeat the command to continue.
The import never changes your sessions or notes.

If you move the notes, set `SB_PAST_MEMORY_DIRS` to the archive folder. For several folders use `:` on macOS or Linux and `;` on Windows.
Each folder can contain `MEMORY.md`, `daily/YYYY-MM-DD.md` and `projects/<checkout>/MEMORY.md`. The original locations remain searchable.
