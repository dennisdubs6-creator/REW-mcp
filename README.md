<div align="center">

# REW MCP Server

**AI-powered room acoustics analysis for studio monitoring**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen?style=flat-square&logo=node.js)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-blue?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)

A [Model Context Protocol](https://modelcontextprotocol.io) server that connects Claude to [Room EQ Wizard](https://www.roomeqwizard.com), turning raw measurements into actionable acoustics guidance.

[Getting Started](#-getting-started) · [Tools](#-tools) · [Plugin](#-claude-code-plugin) · [Docs](#-documentation) · [Contributing](#-contributing)

</div>

---

## What is this?

REW MCP Server lets an LLM control Room EQ Wizard, analyze your measurements, and coach you through room treatment and speaker placement — step by step, one recommendation at a time.

**Instead of staring at graphs, you get answers:**

> *"There is an 11.6 dB null at 88 Hz. Its cause is not determined from this measurement alone: it could be a room mode, or speaker-boundary interference (a boundary about 0.97 m from the speaker would produce a null here). Don't boost it with EQ. Try changing the speaker's distance from nearby walls, or moving the listening position, then re-measure to see whether the null moves or gets shallower."*

<sub>Paraphrased from what `rew_analyze_room` reports for a measurement with a null near 88 Hz and no speaker positions. With room dimensions and speaker and listener positions it names the wall whose reflection predicts the null, but calls that wall the likely cause only when it can cut a null that deep and the match would rarely be chance, or the measurement's impulse response shows that wall's reflection; otherwise the wall is a possible cause. It never gives a target distance.</sub>

### Key capabilities

- **Guided calibration** — Mic gain staging, SPL calibration to 85 dB reference, measurement sessions for L/R/Sub, L/R or one speaker
- **One-call checkup** — Response, decay, reflections and left against right in one short ranked list
- **Plain language analysis** — Peaks, nulls, room modes, decay, reflections and L/R symmetry; peaks and nulls come with the possible causes the data supports and what to try, and values that cannot be computed are reported as not measured
- **Room geometry (optional)** — Give the room's dimensions with a unit, and optionally where the speakers and the listening position are; nulls are then checked against the boundary nulls those positions predict, room-mode matches use the modes both positions couple to, and early reflections are matched to the surfaces that predict their delay
- **GLM context** — For Genelec GLM users (when you say GLM is in use, or give a pre/post pair): what GLM corrected and what it cannot
- **Placement optimization** — One change at a time, measure after each, and a verdict per feature: improved, unchanged (under 1 dB, or twice the measured repeatability), worsened, or moved
- **Works with free REW** — You press Measure in REW; the server finds the sweep, asks which speaker played, and checks it. REW Pro is needed only for sweeps the assistant starts itself
- **Web app** — The same measurements in your browser: the response drawn, the room, the checkup's findings and the check of a change, on your computer only. See [web app](docs/web-app.md)
- **31 MCP tools** — Offline analysis plus control of REW's API: measurements, signal generator, SPL meter, RTA, EQ, and more

---

## Getting Started

### Which way in

| You have | Start with | What works |
|----------|------------|------------|
| Nothing yet | "Show me the demo room" (`rew_demo_room`) | Every analysis but sub integration, on a computed room |
| REW (free) and a measurement mic | "Help me measure my room" (`rew_api_capture`, then `rew_checkup`) | Everything. You press Measure in REW; the assistant finds the sweep |
| REW Pro | The same, or let the assistant start the sweeps (`rew_api_measurement_session`) | Everything |
| REW text exports | "Analyze this export" (`rew_ingest_measurement`) | Every analysis the export holds data for: decay and reflections need the impulse response |
| No MCP client, or you want to see it | `node dist/index.js web` (the [web app](#web-app)) | The demo room, exports and REW's measurements; the response, the checkup and the check of a change. Everything else needs the assistant |

### What it has been tried with

| | Tried | Not tried |
|---|-------|-----------|
| REW | 5.40 Beta 153 (API 0.9.9), reading 28 real measurements taken with REW 5.12-5.19 | Other API versions; sweeps started by the server on this version |
| Computer | macOS; the tests also run on Linux | Windows |
| Node.js | 20, 22 and 26 | |
| Client | MCP over stdio with the official SDK client, and the desktop bundle unpacked and run by its manifest | The bundle installed in Claude Desktop itself |
| Web app | Chromium (Chrome 152) on macOS: light and dark, wide and 390 px wide, on its own and beside the MCP server; REW's measurements loaded from a stand-in for its API | Safari, Firefox; loading from a real REW (the one tried held no measurement) |
| Devices in REW | Java driver | ASIO (choose devices in REW; the capture and every analysis do not depend on them) |

### Requirements

- **Node.js 20+**
- **[Room EQ Wizard](https://www.roomeqwizard.com)** running with API enabled (`-api` flag or Preferences), unless you only use the demo room or text exports
- **Measurement microphone** (calibrated preferred — UMIK-1, UMIK-2, etc.)
- **REW Pro** only if you want the assistant to start sweeps itself. Without it you press Measure in REW and `rew_api_capture` picks the sweep up; every analysis works the same

### Install

This fork is not published to npm: `npx rew-mcp` and `npm install rew-mcp` install the original project's 1.0.0, not this code. Clone and build it:

```bash
git clone https://github.com/dennisdubs6-creator/REW-mcp.git
cd REW-mcp
npm install        # also builds dist/ (the prepare script)
```

Then add it to your MCP client. `init` prints what to add, with the paths of your clone; `init --write` adds it to Claude Desktop for you and keeps a backup. `doctor` checks Node, REW and the microphone calibration, and changes nothing.

```bash
node dist/index.js init            # or: node dist/index.js init --write
node dist/index.js doctor
```

Or build a Claude Desktop bundle, which carries the server and its dependencies (opening it in Claude Desktop itself has not been tried yet):

```bash
npm run bundle     # writes bundle/rew-mcp-<version>.mcpb
```

Keep the server name `rew-mcp`: the Claude Code plugin's hook matches tool names `mcp__rew-mcp__…`. By hand, point the client at `dist/index.js` with its absolute path:

**Claude Code**

```bash
claude mcp add rew-mcp -- node /absolute/path/to/REW-mcp/dist/index.js
```

**Claude Desktop, Cursor, VS Code and other MCP clients**

Add a stdio server to the client's MCP configuration (for Claude Desktop, `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "rew-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/REW-mcp/dist/index.js"]
    }
  }
}
```

Environment variables, set in the server's environment (the `env` object of the entry above):

| Variable | Effect |
|----------|--------|
| `REW_MAX_LEVEL_DBFS` | Sets the cap on sweep and generator levels, in dBFS (default -12, never above 0) |
| `REW_NOTEBOOK_DIR` | Turns the room notebook on and says where it is kept: an absolute path. Without it the server writes nothing to disk, except the page `rew_room_scan` puts next to a scan |
| `REW_ALLOW_REMOTE_HOST=1` | Lets `rew_api_connect` reach a REW that is not on 127.0.0.1, localhost or ::1 |
| `REW_TUI_PORT` | The port of 127.0.0.1 the server sends its events on for the terminal dashboard (`rew-mcp-tui`); default 52380. Give `rew-mcp-tui` the same value, in its environment or as `--port` |
| `REW_WEB_PORT` | Turns the [web app](#web-app) on beside the MCP server, on this port of 127.0.0.1 (for example 52381). Without it the server serves no page. `rew-mcp web` uses it as its default port |

---

## Example Workflow

```
You:    "Help me calibrate my studio monitors"

Claude: Connects to REW → checks your mic levels → calibrates to 85 dB SPL
        → asks you to press Measure for Left, then Right (or sweeps itself
          with REW Pro) → checks the room → finds issues:

        1. 13.6 dB null at 87 Hz: possibly a room mode or speaker-boundary
           interference; don't boost it with EQ, try a different speaker
           distance or listening position and re-measure
        2. 11.4 dB peak at 46 Hz: an EQ cut no deeper than the peak, or a
           position change, then re-measure
        3. L/R symmetry: excellent (0.2 dB in the worst band)

        → suggests one change at a time
        → re-measures after each change
        → reports what happened to that feature: improved, unchanged,
          worsened, or moved to another frequency
```

---

## Web app

A page in your browser with what the server holds: the measurements, their response, the room, the checkup's findings and the check of a change. It runs the same tools the assistant does, on your computer only, and plays nothing.

![The web app with the demo room: two responses, the room plan and the checkup's findings](docs/images/web-app.png)

```bash
node dist/index.js web     # opens http://127.0.0.1:52381/ ; Ctrl+C stops it
```

Started this way it holds its own measurements and needs no MCP client: load the demo room, drop REW text exports on it, or connect to REW and load what you measured. To see what the assistant is working on instead, set `REW_WEB_PORT=52381` in the MCP server's environment and open `http://127.0.0.1:52381/`: the page and the assistant then share the same measurements. See [web app](docs/web-app.md) for what it shows and what it leaves to the assistant.

---

## Tools

### Offline Analysis

| Tool | What it does |
|------|-------------|
| `rew_checkup` | Start here: response, decay, reflections, left against right and sub in one short list, most severe first, with what could not be assessed |
| `rew_analyze_room` | Full-room analysis with prioritized, fixability-ranked recommendations |
| `rew_analyze_room_modes` | Detect peaks, nulls, and correlate with theoretical room modes |
| `rew_analyze_decay` | Decay time (T60 from a T30 or T20 fit, 20–500 Hz) from the impulse response, cut off at the measured noise floor; "not measurable" where the dynamic range is too short. Long decays are checked against response peaks when the measurement has a frequency response |
| `rew_analyze_impulse` | Early reflection detection; with positions, the room surfaces whose path predicts each reflection's delay |
| `rew_compare_measurements` | Before/after, placement, L/R symmetry, and with/without sub comparison |
| `rew_compare_to_target` | Grade response against flat, REW room curve, Harman, B&K house, or custom curves |
| `rew_interpret_with_glm_context` | For GLM users: what GLM can fix vs what requires physical changes |
| `rew_average_measurements` | Spatial averaging (RMS, dB, vector, RMS + phase, dB + phase); with `measurement_type: "repeats"`, also the measured repeatability that validation uses |
| `rew_demo_room` | A computed room (left and right, no sub) to try the tools on without REW or a microphone. Synthetic, and every result made from it says so |
| `rew_notebook` | Keeps a room's measurements (each with the layout it was taken in), changes, plans and verdicts on your disk across restarts. Off unless `REW_NOTEBOOK_DIR` is set |
| `rew_room_scan` | Your room from a phone scan instead of a tape measure: every flat surface and where it is, at any angle, with the speakers and microphone placed by three clicks. Saved, it is given once. See [room scan](docs/tools/room-scan.md) |
| `rew_optimize_room` | One-at-a-time placement optimization with validation; `validate_treatment` tells whether traps or panels shortened decay or weakened a reflection by more than the readings scatter; `propose_experiment` and `evaluate_experiment` test whether a null is a boundary's or stays, by one small speaker move with the predictions stated first |
| `rew_ingest_measurement` | Parse REW text exports for offline analysis |

### REW API Control

| Tool | What it does |
|------|-------------|
| `rew_api_connect` | Connect to REW's REST API |
| `rew_api_audio` | Configure input/output devices and sample rate |
| `rew_api_check_levels` | Verify mic gain (clipping/optimal/low zone feedback) |
| `rew_api_calibrate_spl` | Semi-automated SPL calibration to target level |
| `rew_api_measure` | Trigger sweeps, SPL readings, or configure measurement |
| `rew_api_measure_workflow` | Orchestrated setup + level check + calibration + measurement |
| `rew_api_capture` | Guided capture of a sweep you start in REW (free REW): finds the new measurement, you say which speaker played, nothing is guessed |
| `rew_api_measurement_session` | Stateful L/R/Sub, L/R or one-speaker sequence of sweeps it starts itself (REW Pro) |
| `rew_api_generator` | Signal generator: pink noise, sweeps, tones |
| `rew_api_spl_meter` | Live SPL metering (A/C/Z weighting, Slow/Fast) |
| `rew_api_rta` | Real-time analyzer control and capture |
| `rew_api_list_measurements` | List loaded measurements |
| `rew_api_get_measurement` | Fetch a measurement by UUID and store it for the analysis tools (which then accept that UUID) |
| `rew_api_import` | Import measurement files into REW |
| `rew_api_measurement_commands` | Execute per-measurement REW commands |
| `rew_api_measurement_eq` | Manage per-measurement EQ, filters, and targets |
| `rew_api_eq` | Global EQ defaults, house curves |
| `rew_api_groups` | Measurement group management |

The tools that play sound (`rew_api_measure`, `rew_api_generator`, `rew_api_calibrate_spl`, `rew_api_measure_workflow`, `rew_api_measurement_session`) never play above -12 dBFS. Only `REW_MAX_LEVEL_DBFS` in the server's environment changes that cap. Before playing, each one reads back the level set in REW and refuses if it is above the cap or cannot be checked. Every tool carries MCP annotations, so your client's permission prompt can tell a read from a sweep. See [SECURITY.md](SECURITY.md).

### Room dimensions and positions

`rew_analyze_room`, `rew_analyze_room_modes`, `rew_optimize_room` and `rew_analyze_impulse` take an optional `room_dimensions` with a required `unit` (`m` or `ft`). Inside it, `positions` is also optional: the listening position (the microphone) and each speaker's acoustic centre, measured from the floor at the front-left corner (front is the wall behind the main speakers; `length` runs front to rear).

```json
"room_dimensions": {
  "length": 5, "width": 4, "height": 2.5, "unit": "m",
  "positions": {
    "listener": { "from_left": 2.0, "from_front": 3.0, "from_floor": 1.2 },
    "speakers": {
      "L": { "from_left": 1.4, "from_front": 0.6, "from_floor": 1.2 },
      "R": { "from_left": 2.6, "from_front": 0.6, "from_floor": 1.2 }
    }
  }
}
```

You do not have to measure this: [`rew_room_scan`](docs/tools/room-scan.md) makes it from a phone scan, and a saved layout (scanned, or typed once into `rew_notebook` `save_layout`) is passed as `"room_dimensions": { "saved": "studio" }`.

Without dimensions the server does not know the room, so room modes and speaker-boundary interference are only ever possible causes. Without positions it does not know where the speakers or the listener are. With them, a null is compared with the boundary nulls each wall predicts for that speaker, mode matches use only the modes both positions couple to, and early reflections are matched to the surfaces whose path predicts their delay. A combined measurement, or a speaker with no position, is analysed without positions and the output says why. See [Analysis Rules](docs/analysis-rules.md#speaker-and-listener-positions).

Tools called with `chart: true` (`rew_analyze_room`, `rew_compare_measurements`, `rew_compare_to_target`, and `rew_optimize_room` `validate_adjustment`) also return an SVG chart of the response as a `chart://` resource.

### Prompts & Resources

<details>
<summary><strong>MCP Prompts</strong> — Pre-built workflow templates</summary>

| Prompt | Description |
|--------|-------------|
| `rew_calibration_full` | Complete end-to-end calibration workflow |
| `rew_gain_staging` | Standalone mic gain and level calibration |
| `rew_measurement_workflow` | Session-aware L/R/Sub measurement sequence |
| `rew_optimization_workflow` | Iterative placement optimization loop |

</details>

<details>
<summary><strong>MCP Resources</strong> — Dynamic session and measurement data</summary>

| URI Template | Description |
|--------------|-------------|
| `session://{session_id}` | Session state, step, and captured measurements |
| `measurement://{measurement_id}` | Stored frequency response data and metadata |
| `recommendations://{session_id}` | Not implemented: returns empty placeholders |
| `history://{session_id}` | Measurement history and summaries |
| `chart://{chart_id}` | SVG chart drawn by a tool called with `chart: true` |

</details>

---

## Claude Code Plugin

For [Claude Code](https://docs.anthropic.com/en/docs/claude-code) users, the included plugin adds guided workflows, domain knowledge, and quality automation on top of the MCP server.

```bash
# From your clone (see Install)
claude --plugin-dir /absolute/path/to/REW-mcp/plugin
```

Plugin commands are namespaced by the plugin's name, `rew-mcp-toolkit`.

### Commands

| Command | Description |
|---------|-------------|
| `/rew-mcp-toolkit:calibrate` | Full calibration workflow — levels, SPL, L/R/Sub, analysis, optimization |
| `/rew-mcp-toolkit:analyze` | Analyze measurements with prioritized recommendations |
| `/rew-mcp-toolkit:optimize` | Iterative placement optimization cycle |
| `/rew-mcp-toolkit:status` | Session state and next recommended step |

### Skills & Automation

| Component | What it provides |
|-----------|-----------------|
| **room-acoustics** skill | Room modes, SBIR, treatment, GLM knowledge, target curves |
| **rew-workflows** skill | Tool chaining patterns, workflow sequencing, best practices |
| **measurement-reviewer** agent | Proactive data quality review after measurements |
| **workflow-enforcement** hook | Soft-warns when tools are called out of recommended order |

See [`plugin/README.md`](plugin/README.md) for full details.

---

## Documentation

| Document | Description |
|----------|-------------|
| [Architecture](docs/architecture.md) | System design and data flow |
| [Web app](docs/web-app.md) | The page in your browser: how to start it, what it shows, who can reach it |
| [GLM Context](docs/glm-context.md) | How Genelec GLM works and its limitations |
| [Analysis Rules](docs/analysis-rules.md) | Detection algorithms and thresholds |
| [File Formats](docs/file-formats.md) | REW export format specifications |
| [Resources](docs/resources.md) | MCP resource URIs and payload shapes |
| [Examples](docs/examples.md) | End-to-end measurement and analysis workflows |

---

## Development

```bash
npm install          # Install dependencies
npm run build        # Build TypeScript
npm test             # Run tests
npm run test:coverage # With coverage report
npm run lint         # ESLint
npm run dev          # Watch mode
```

## Contributing

Contributions welcome. See [Contributing Guide](CONTRIBUTING.md) and [Code of Conduct](CODE_OF_CONDUCT.md).

```bash
git checkout -b feature/your-feature
npm test
git commit -m 'feat: add your feature'
git push origin feature/your-feature
# Open a Pull Request
```

## License

[MIT](LICENSE) © Kolton Jacobs

---

<div align="center">

**[Changelog](CHANGELOG.md)** · **[Report Bug](https://github.com/koltyj/rew-mcp/issues)** · **[Request Feature](https://github.com/koltyj/rew-mcp/issues)**

</div>
