# Tool: rew_room_scan

The room from a phone scan, in place of a tape measure.

## What you need

- **A phone scanning app that exports a mesh** as PLY, OBJ or GLB in metres. A phone or tablet with LiDAR (iPhone Pro, iPad Pro) gives true size. Without LiDAR, also give one dimension you know (`known`).
- The file on the computer that runs this server (AirDrop, cloud folder, cable).
- `REW_NOTEBOOK_DIR` set, to save the result.

## Steps

1. Scan slowly: every wall, the floor, the ceiling, the speakers and the microphone on its stand. Close doors. Cover mirrors.
2. `import` with the file. It writes `<file>.place.html` next to it.
3. Open the page, click the middle of each speaker's front and the microphone, press **Copy for the chat**, paste.
4. `place` with the pasted `scan_id`, `up_axis` and `points`, and `save_as`. Check the size it reports.
5. From then on every tool takes `room_dimensions: { "saved": "<name>" }`.

When a speaker moves, log the change in `rew_notebook`; the layout is then refused until it is placed again, or the user says it still holds (`unmoved: true`).

| Input | For | |
|---|---|---|
| `file_path` | both | Absolute path of the scan, at most 300 MB |
| `up_axis` | both | `import`: `y` or `z`, when the page shows the room on its side. `place`: from the page |
| `scan_id`, `points` | place | From the page. Points clicked on another scan are refused |
| `known` | place | `{ dimension, metres }`: scales the whole scan to one known inside dimension |
| `move_side` | place | True metres outward (negative: inward) from where the scan puts a side of the box: to a wall hidden behind a panel, or to another wall the notes name |
| `save_as` | place | Room name in the notebook |

## What it gives

- `dimensions_m`, `positions_m`, and `sides`: whether each side of the box is a wall the scan found or only where the scan ends.
- `surfaces`: every flat surface of at least 0.3 m², at any angle, with its size and centre. A surface on a side of the box has its name; others are `upright_surface_N`, `level_surface_N` or `sloped_surface_N`. `partial`: less than 60% of its rectangle was seen (an opening or a gap), so it hides nothing behind it.
- `notes`: what to ask the user. A window niche and a wall behind a panel look alike to a scan, so other walls a side could be are listed.

Modes, boundary nulls and experiments use the box. `rew_analyze_impulse` and `rew_checkup` match reflections to the surfaces.

## How far to trust it

Against survey laser scans of one room, wall-to-wall distances and height from tablet LiDAR were within 3 cm. The clicks add a few centimetres; the tools already allow ±0.1 m on each position. A scan does not see behind panels or through mirrors, and an opening inside a surface counts as part of it. See [Analysis Rules](../analysis-rules.md#speaker-and-listener-positions).
