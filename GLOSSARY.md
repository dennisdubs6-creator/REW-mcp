# REW MCP

An MCP server that lets an AI client drive Room EQ Wizard (REW) and analyse room measurements. Use these terms exactly in code, docs and reviews.

## Language

### Measurements

**REW measurement**:
A measurement that lives inside the REW application, identified by the UUID REW assigns it.
_Avoid_: Remote measurement, API measurement

**Stored measurement**:
A parsed copy of measurement data held by the server for analysis, identified by a measurement ID the server assigns.
_Avoid_: Local measurement, ingested measurement, cached measurement

**Speaker**:
The loudspeaker a measurement was taken of, such as left, right or sub.
_Avoid_: Channel

**Ingest**:
To parse measurement data into a stored measurement.
_Avoid_: Import, load

**Import**:
To push measurement data into REW, creating a REW measurement.
_Avoid_: Ingest, upload

### Server

**Tool descriptor**:
One MCP tool as data: its name, title, description, input schema and handler.
_Avoid_: Tool definition, tool registration

**Tool runner**:
The single path through which every tool descriptor is run, so that input checking and failure reporting are the same for all tools.

**Active connection**:
The one connection to REW that the server is currently using.
_Avoid_: Current client, REW session
