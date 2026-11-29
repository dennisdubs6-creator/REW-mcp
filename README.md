<div align="center">

# REW MCP Server

**AI-powered room acoustics analysis for studio monitoring**

[![npm version](https://img.shields.io/npm/v/rew-mcp.svg?style=flat-square)](https://www.npmjs.com/package/rew-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen?style=flat-square&logo=node.js)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-blue?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![CI](https://img.shields.io/github/actions/workflow/status/koltyj/rew-mcp/ci.yml?style=flat-square&label=CI)](https://github.com/koltyj/rew-mcp/actions)
[![Tests](https://img.shields.io/badge/tests-vitest-brightgreen?style=flat-square)](https://github.com/koltyj/rew-mcp/actions)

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

- **Guided calibration** — Mic gain staging, SPL calibration to 85 dB reference, L/R/Sub measurement sessions
- **Plain language analysis** — Peaks, nulls, room modes, decay, reflections and L/R symmetry; peaks and nulls come with the possible causes the data supports and what to try, and values that cannot be computed are reported as not measured
- **GLM context** — For Genelec GLM users (when you say GLM is in use, or give a pre/post pair): what GLM corrected and what it cannot
- **Placement optimization** — One change at a time, measure after each, and a verdict per feature: improved, unchanged (under 1 dB, or twice the measured repeatability), worsened, or moved
- **27 MCP tools** — Offline analysis plus control of REW's API: measurements, signal generator, SPL meter, RTA, EQ, and more

---

## Getting Started

### Requirements

- **Node.js 20+**
- **[Room EQ Wizard](https://www.roomeqwizard.com)** running with API enabled (`-api` flag or Preferences)
- **Measurement microphone** (calibrated preferred — UMIK-1, UMIK-2, etc.)

### Install

<table>
<tr>
<td width="50%">

**Claude Desktop**

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "rew-mcp": {
      "command": "npx",
      "args": ["-y", "rew-mcp"]
    }
  }
}
```

</td>
<td width="50%">

**Claude Code**

```bash
claude mcp add rew-mcp -- npx -y rew-mcp
```

</td>
</tr>
<tr>
<td>

**Cursor**

[![Install in Cursor](https://img.shields.io/badge/Cursor-Install_MCP-black?style=flat-square&logo=cursor)](https://cursor.com/install-mcp?name=rew-mcp&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInJldy1tY3AiXX0%3D)

Or: Settings > Features > MCP Servers > `npx -y rew-mcp`

</td>
<td>

**VS Code**

[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_MCP-0098FF?style=flat-square&logo=visualstudiocode)](https://insiders.vscode.dev/redirect/mcp/install?name=rew-mcp&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22rew-mcp%22%5D%7D)

</td>
</tr>
</table>

**Or via Smithery:**

```bash
npx -y @smithery/cli install rew-mcp --client claude
```

---

## Example Workflow

```
You:    "Help me calibrate my studio monitors"

Claude: Connects to REW → checks your mic levels → calibrates to 85 dB SPL
        → measures Left, Right, Sub → analyzes the room → finds issues:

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

## Tools

### Offline Analysis

| Tool | What it does |
|------|-------------|
| `rew_analyze_room` | Full-room analysis with prioritized, fixability-ranked recommendations |
| `rew_analyze_room_modes` | Detect peaks, nulls, and correlate with theoretical room modes |
| `rew_analyze_decay` | Decay time (T60 from a T30 or T20 fit, 20–500 Hz) from the impulse response, cut off at the measured noise floor; "not measurable" where the dynamic range is too short. Long decays are checked against response peaks when the measurement has a frequency response |
| `rew_analyze_impulse` | Early reflection detection and path estimation |
| `rew_compare_measurements` | Before/after, placement, L/R symmetry, and with/without sub comparison |
| `rew_compare_to_target` | Grade response against flat, REW room curve, Harman, B&K house, or custom curves |
| `rew_interpret_with_glm_context` | For GLM users: what GLM can fix vs what requires physical changes |
| `rew_average_measurements` | Spatial averaging (RMS, dB, vector, RMS + phase, dB + phase) |
| `rew_optimize_room` | One-at-a-time placement optimization with validation |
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
| `rew_api_measurement_session` | Stateful L/R/Sub measurement sequence |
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

</details>

---

## Claude Code Plugin

For [Claude Code](https://docs.anthropic.com/en/docs/claude-code) users, the included plugin adds guided workflows, domain knowledge, and quality automation on top of the MCP server.

```bash
# From a cloned repo
claude --plugin-dir ./plugin

# Or from npm (installs both the MCP server and plugin)
npm install -g rew-mcp
claude --plugin-dir $(npm root -g)/rew-mcp/plugin
```

### Commands

| Command | Description |
|---------|-------------|
| `/rew:calibrate` | Full calibration workflow — levels, SPL, L/R/Sub, analysis, optimization |
| `/rew:analyze` | Analyze measurements with prioritized recommendations |
| `/rew:optimize` | Iterative placement optimization cycle |
| `/rew:status` | Session state and next recommended step |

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
