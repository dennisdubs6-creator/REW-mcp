# rew_api_connect

Connect to a running REW instance's REST API.

## Description

Establishes connection to REW's REST API for live measurement access.
REW must be launched with `-api` flag or have API enabled in preferences.

**Important**: The REW REST API requires **version 5.30 or later**.

## Prerequisites

- REW version 5.30+ running
- API enabled and started in Preferences → API
- Default port: 4735
- REW on this machine: `host` is `127.0.0.1`, `localhost` or `::1` unless the server runs with `REW_ALLOW_REMOTE_HOST=1` (see below)

## Enabling the REW API

1. Open REW
2. Go to **Preferences → API**
3. Check **Enable API** 
4. Click the **Start** button
5. Note the port number (default: 4735)

Alternatively, launch REW from terminal with the `-api` flag:
- **macOS**: `open -a REW.app --args -api`
- **Windows**: `"C:\Program Files\REW\roomeqwizard.exe" -api`

## Input Schema

```json
{
  "type": "object",
  "properties": {
    "port": {
      "type": "integer",
      "default": 4735,
      "minimum": 1025,
      "maximum": 65535,
      "description": "REW API port"
    },
    "timeout_ms": {
      "type": "integer",
      "default": 10000,
      "minimum": 1000,
      "maximum": 60000,
      "description": "Connection timeout in milliseconds"
    },
    "host": {
      "type": "string",
      "default": "127.0.0.1",
      "description": "Host address: 127.0.0.1 (default), localhost or ::1. Any other host needs REW_ALLOW_REMOTE_HOST=1 in the server environment"
    }
  }
}
```

### Host

`host` is `127.0.0.1`, `localhost` or `::1` (`[::1]` is also accepted). Any
other value is a `validation_error` whose message names
`REW_ALLOW_REMOTE_HOST=1`, and no request is sent. To reach REW on another
machine, start the MCP server with `REW_ALLOW_REMOTE_HOST=1` in its
environment; the variable is read each time the tool runs. Even then `host`
must be a plain hostname or IP address: a value with a path, `@`, port or
spaces is refused.

A redirect is never followed, whatever host it names: the request fails with a
message saying that the server answered with one.

### Timeout

`timeout_ms` is the deadline of every request the connection makes, up to the
end of the answer's body. The one exception is a sweep: with REW in blocking
mode the answer comes when the sweep has ended, so the deadline is the sweep's
length at REW's sample rate, times its repetitions, plus the start delay and
30 s, and never less than `timeout_ms`. A setting REW does not report is taken
at its longest (a 4M sweep at 44.1 kHz).

### Ids in REW paths

Every id the server puts into a REW URL path is checked first, in the API
client, whichever tool sends it:

| Path parameter | Accepted |
|---|---|
| measurement (`/measurements/{id}`) | a REW UUID (`8-4-4-4-12` hex, any case) or a positive integer index from 1, no sign or leading zero, at most 9 digits |
| group (`/groups/{id}`) | a REW UUID only, as REW documents |
| SPL meter (`/spl-meter/{id}`) | a positive integer |

Anything else, such as `../measurements`, is refused before a request is sent:
the `measurement_uuid` and `group_id` inputs of `rew_api_get_measurement`,
`rew_api_measurement_commands`, `rew_api_measurement_eq` and `rew_api_groups`
answer `validation_error`. Accepted ids are still passed through
`encodeURIComponent`.

## Output

On success:
- `status` - `"connected""
- `rew_version` - REW version string from `GET /version` (e.g. `"5.40 Beta 153"`); absent if REW does not answer it
- `measurements_available` - Number of measurements in REW. Both the keyed object REW 5.40 (API 0.9.9) returns from `GET /measurements` and the array older versions return are counted. Any other response fails the connection with a message saying what was received.
- `api_capabilities` - Pro features, blocking mode availability. REW's API does not report the licence, so `pro_features` is always `false`; a Pro-only command answers with a licence error instead.
- `diagnostics` - Connection diagnostics (see below)

A failed connection is an error result (`isError: true`):
`{ "status": "error", "error_type": "connection_error", "message": "<why it failed>", "suggestion", "details": { "diagnostics": {...} } }`.

A failed attempt leaves an earlier connection as it was, and the message says
so. When two attempts overlap, the newer call's connection is kept: an older
one that finishes after it is an error with `error_type: "superseded"` naming
the connection in use (or a success, when both went to the same URL).

### Diagnostics Object

The diagnostics object, in a success and in a failed connection's `details`:
- `server_responding` - Whether any server responded at the URL
- `openapi_available` - Whether the REW OpenAPI spec was found
- `api_version` - API version from OpenAPI spec (if available)
- `tested_url` - The URL that was tested

## Troubleshooting

### HTTP 404 Error

This means a server is responding but the REW API endpoint wasn't found. Common causes:

1. **REW version too old** - API requires v5.30+. Check Help → About REW.
2. **API not started** - Go to Preferences → API and click "Start"
3. **Wrong port** - Verify the port in Preferences → API matches your connection

### Connection Refused

REW is not responding at all. Common causes:

1. **REW not running** - Start REW first
2. **API not enabled** - Enable in Preferences → API
3. **Firewall blocking** - Check macOS System Settings → Privacy & Security → Firewall

### Verifying API is Running

You can verify the API is working by opening a browser to:
- `http://localhost:4735` - Should show Swagger UI
- `http://localhost:4735/doc.json` - Should return OpenAPI spec

## Related Tools

- `rew_api_list_measurements` - List available measurements
- `rew_api_get_measurement` - Fetch specific measurement

## Reference

REW API Documentation:
https://www.roomeqwizard.com/help/help_en-GB/html/api.html
