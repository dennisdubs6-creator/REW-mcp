# Tool: rew_notebook

A room's history, kept on the user's disk. Off unless `REW_NOTEBOOK_DIR` in the server's environment is an absolute path; until then no action reads or writes anything (`notebook_disabled`).

| Action | Input | What it does |
|--------|-------|--------------|
| `list_rooms` | | Rooms in the notebook |
| `open` | `room`, `max_entries` | What is known: measurements (each with its layout and the changes logged since), the latest entries, changes not measured yet, the open plan |
| `save_measurement` | `measurement_id`, `note`, `room_dimensions` | Saves it, with the room and positions it was taken in |
| `load_measurements` | `notebook_ids` (default: the latest of each speaker) | Loads them back into this server for the analysis tools |
| `save_layout` | `room_dimensions` with positions | The room as it is now, for `room_dimensions: { "saved": "<room>" }` in any tool. `rew_room_scan` saves one too |
| `log` | `entry` (`change`, `plan`, `note`), `text` | Adds a line |
| `record_verdict` | `validation` (arguments for `rew_optimize_room` `validate_adjustment`, `validate_treatment` or `evaluate_experiment`) | Runs the validation and keeps its own outcome and summary. A verdict cannot be typed in |

- **A layout belongs to one measurement.** It is returned with that measurement and never applied to another. A change logged later is listed in `changes_since`.
- **The saved layout is the room now.** It is used only when a call names it, and refused once a `change` is logged after it: save it again, or pass `unmoved: true` when the user says nothing moved.
- **Append-only.** `<room>/log.jsonl` has one entry per line; `<room>/measurements/<sha256>.json.gz` holds each measurement once. Nothing is rewritten or deleted; delete the folder to forget a room.
- **Damage.** A line that cannot be read, or was written by a newer version, is counted in `unreadable_lines` and left. A measurement whose content does not match its name is refused (`damaged_measurement`), and nothing from that call is loaded.
