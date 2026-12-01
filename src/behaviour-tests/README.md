# Behaviour tests

Each file checks one thing the server promises, mostly by calling its tools the way a client does. Tests of one module on its own stay next to that module.

| Folder | What it checks |
|---|---|
| `measuring/` | Getting data in: captures, imports, room size, room scan, repeats |
| `analysis/` | Finding things in it: peaks and nulls, modes, decay, sub, target |
| `causes/` | Why they are there, and how sure that is |
| `advice/` | What to change, and whether a change helped |
| `honesty/` | Nothing is claimed that the data does not show |
| `rew-connection/` | Talking to REW safely |
| `server/` | Install, web app, notebook, charts, tool results |

Name a file after the behaviour, not the ticket. The ticket goes in the comment at the top of the file.
