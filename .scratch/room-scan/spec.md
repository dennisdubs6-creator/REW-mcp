# Spec: the room from a phone scan

Status: done
Source: "measuring is my biggest obstacle" (2026-11-30): giving the room, the monitors and the listening position by tape, every time.

## Problem

- The tools need the room's size and the speaker and microphone positions, typed, on every call.
- A box cannot describe a room with angled panels, and reflections come off the panels.

## What was considered

| Method | Gives | Verdict |
|---|---|---|
| Phone scan (mesh) + clicks | Every flat surface at any angle, the box, and the positions | Built |
| Impulse responses alone | Path lengths. One delay puts a surface somewhere on an ellipsoid; room shape needs four or more microphones at known spacing, echoes assigned to walls, and a convex room (Dokmanić et al., PNAS 2013, PMC3725052) | Not a measuring method here. It checks the scan: a delay no surface explains is reported as unmatched |
| A photo | No scale | Out, as in free-rew-first |
| Remembering the layout | Nothing new, but asked once | Built (`{ saved }`) |

## Decisions

- PLY, OBJ and GLB meshes, so any scanning app will do. No dependency added. USDZ and point clouds are refused with what to export instead.
- The speakers and the microphone are clicked on a page the server writes beside the scan: no detection that could be confidently wrong, nothing sent anywhere.
- Low-frequency models (modes, boundary nulls, experiments) keep the box: thin panels do not bound the bass. Reflections use the scanned surfaces.
- A window niche and a wall behind a panel look the same to a scan. The dominant wall is taken, the others are reported, `move_side` settles it.
- The 3d-room spec kept positions unstored because speakers move. A saved layout is used only when named, and refused once a `change` is logged after it unless the user says nothing moved.

## Evidence (2026-11-30)

iPad LiDAR meshes and Faro survey laser scans of the same rooms (ARKitScenes, not checked in):

| Visit 421380, distance | Survey laser | Scan 1 | Scan 2 | Scan 3 |
|---|---|---|---|---|
| Wall to wall | 2.80 m | 2.80 | 2.80 | 2.80 (after `move_side` -0.22, which the notes named) |
| Wall to wall, other way | 3.00 m | 2.98 (after `move_side` -1.08, which the notes named: that side opens into an alcove) | 2.97 | 2.97 |
| Floor to ceiling | 2.31 m | 2.32 | 2.30 | 2.30 |

- Within 3 cm of the laser, against the ±0.1 m the tools allow on a position.
- In this room the surface at the laser's distance was always found, but for two of six horizontal distances another wall was taken for the side first; both times the notes named the right one. The user has to look at the size it reports.
- Not tested: a scan of the user's own room, and the match of a real impulse response with a real scan of the same room.

## Out of scope

Detecting speakers, curved surfaces, absorption, RoomPlan's own formats, second reflections.
