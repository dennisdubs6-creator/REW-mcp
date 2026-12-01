# Web app

A page in your browser, served by the server on your own computer: the measurements it holds, their response drawn, the room, the checkup's findings and the check of a change. It runs the same tools the assistant runs and adds no analysis of its own.

![The web app with the demo room: two responses, the room plan and the checkup's findings](images/web-app.png)

## Two ways to start it

| | Start | What it holds |
|---|---|---|
| On its own | `node dist/index.js web` (`rew-mcp web`) | Its own measurements, apart from any assistant. Nothing else needs to run |
| Beside the assistant | `REW_WEB_PORT=52381` in the MCP server's environment, then open `http://127.0.0.1:52381/` | The MCP server's measurements: what the assistant loads appears on the page within a few seconds, and what the page loads the assistant can use |

```bash
node dist/index.js web                 # opens http://127.0.0.1:52381/
node dist/index.js web --port 52400    # another port (0 picks a free one)
node dist/index.js web --no-open       # print the address, open nothing
```

Beside the assistant it is off unless `REW_WEB_PORT` names a port (1024 to 65535), in the `env` of the server's entry in your MCP client:

```json
{ "mcpServers": { "rew-mcp": { "command": "node", "args": ["/absolute/path/to/REW-mcp/dist/index.js"], "env": { "REW_WEB_PORT": "52381" } } } }
```

Everything is held in memory. Restart the server and the page says so and asks to be reloaded.

## What is on the page

- **Measurements**: every measurement the server holds, with the speaker it is labelled as. Tick the ones to draw.
- **Get measurements**
  - *From REW*: measure in REW as usual (free REW will do), connect, and load a measurement with the speaker you say played. A speaker is pre-selected only when the title clearly names one; nothing is loaded on a guess you did not see. REW is only read.
  - *From a REW text export*: choose or drop the files (`File → Export → Export measurement as text`; the impulse response export too, for decay and reflections).
  - *The demo room*: a computed left and right, as it is or treated, to try everything on. It is not a measurement, and every result made from it says so.
- **Room**: no room, a room typed once (kept in this browser, not on the server), the demo room, or a layout saved in the [room notebook](tools/notebook.md) (with `REW_NOTEBOOK_DIR` set). The plan shows the room from above, front wall at the top; a typed position can be dragged. A saved layout with a change logged after it is not used until you tick that nothing moved; the server refuses it otherwise, as it does for the assistant. The typed room is kept per address, so a page on another port starts empty.
- **Response**: the ticked measurements on a log frequency axis, 20 to 500 Hz (where the checkup looks for peaks and nulls) or the full range, with a readout under the pointer. Smoothing (1/12, 1/6, 1/3 octave) is for looking only: every finding comes from the measurement as it is.
- **Checkup**: [`rew_checkup`](tools/checkup.md) on the left and right you choose (or one speaker), with the sub and the room when given. The findings are listed most severe first, each with its graded candidate causes and what to try, and marked on the chart by rank. What could not be checked is listed, and what limits the result is one click away. Nothing is applied for you.
- **Check a change**, on a peak or a null: after changing one thing and measuring the same speaker again, [`rew_optimize_room` `validate_adjustment`](../README.md#tools) says whether that feature improved, stayed, got worse or moved, and the two responses are drawn alone.

Every finding, cause, grade, verdict, refusal and limitation on the page is the server's own text.

## What it does not do

- It plays nothing and starts no sweep: the tools that play sound, change REW or write to disk are not reachable from the page. They stay with the assistant, whose client asks before running them.
- No guided capture: the page lists what REW holds instead, and you say which speaker each is.
- No decay, waterfall or impulse charts, target curves, averaging, GLM interpretation, experiments or treatment validation. Ask the assistant: with `REW_WEB_PORT` it works on the same measurements.
- It writes nothing to the room notebook, and removes no measurement.

## Who can reach it

Only a browser on the same computer, and only through the page itself. See [SECURITY.md](../SECURITY.md#the-web-app).

## For contributors

The server side is `src/web/` (`server.ts`, `api.ts`, `display-curve.ts`, `page.ts`, `styles.ts`); the page is `src/web/client/`, TypeScript compiled by `npm run build` into browser modules in `dist/web/client/` with no bundler and no dependency. `client/wire.ts` holds the types both sides share.

| Request | Answer |
|---|---|
| `GET /` | The page, with its token |
| `GET /assets/styles.css`, `GET /assets/<name>.js` | The stylesheet and the page's modules |
| `GET /api/state` | Server name and version, whether REW is connected, the measurements (without data) |
| `GET /api/measurements/<id>/curve?smoothing=none\|1/12\|1/6\|1/3` | The curve to draw, 10 Hz to 24 kHz, at most 2400 points (thinned per column, keeping each column's lowest and highest point) |
| `GET /api/layouts` | The layouts saved in the room notebook |
| `POST /api/tools/<name>` | A tool call: `rew_demo_room`, `rew_ingest_measurement`, `rew_api_connect`, `rew_api_list_measurements`, `rew_api_get_measurement`, `rew_checkup`, and `rew_optimize_room` with `action: "validate_adjustment"` |

Every `/api/` answer is `{ "status": "success", "data": … }` or `{ "status": "error", "error_type", "message", "suggestion"? }`. A tool's own error is its answer (HTTP 200), in the same words the assistant gets.
