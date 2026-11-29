# Brief for agents implementing a ticket

Repo: /Users/dubs/projects/rew-mac (rew-mcp, a TypeScript MCP server that analyses Room EQ Wizard measurements and gives room-acoustics advice). Use absolute paths or `cd /Users/dubs/projects/rew-mac` first.

## Read first
1. CLAUDE.md and the docs/agents/ files it points to
2. .scratch/trustworthy-advice/spec.md (whole spec, especially Implementation Decisions and Testing Decisions)
3. Your ticket file in .scratch/trustworthy-advice/issues/
4. CONTRIBUTING.md "Coding Standards"
5. src/test-support/ (fixture builder and MCP harness; read index.ts and the two test files for usage)

## How to work
- Test first. For each acceptance criterion write a failing test at the MCP tool seam using the fixtures, see it fail for the right reason, then make it pass. Assert on what the user is told (verdict, state, error), not on internal helpers.
- Put your tests in a NEW test file named after your ticket (e.g. src/ticket-03-ir-ingest.test.ts or co-located beside the module); do not append to shared test files, other agents may be editing concurrently.
- Existing tests that encode the old, wrong behaviour should be updated or deleted with the behaviour. Never weaken a test just to get green; never skip tests.
- Do only your ticket. Follow the spec's decisions; where the spec is silent, choose the simplest thing consistent with it and report the choice.
- Update docs (docs/*.md, docs/tools, plugin/) where your change alters a documented default or tool input/output.
- Do not git commit, create branches, stash, reset or checkout files. Do not edit other tickets or the spec.
- Other agents may be working in the same working tree at the same time, in the areas named in your prompt. Stay out of those areas. If a test outside your area fails, re-run once (it may be mid-edit); if it still fails and you did not cause it, report it and do not "fix" it.

## Fixture interface (import from src/test-support/index.js)
- buildFrequencyResponse({features, pointsPerOctave, startHz, endHz, levelDb, tiltDbPerOctave, ripple, noise, phase:'none'|'minimum'|{delayMs}, invertPolarity, highpass, lowpass, speakerId, condition}) -> {text, metadata, frequencies_hz, spl_db, phase_degrees, levelAt(hz), baselineAt(hz)}
- peakAt(hz, db, q), nullAt(hz, db, q): exact parametric curves
- buildImpulseResponse({t60Seconds, sampleRateHz, noiseFloorDb, tailLevelDb, preRollSeconds, reflections, modes, lowpass, seed, format:'one-column'|'two-column'}) -> {text, toText(fmt), samples, truth}
- buildRoomResponse({room:{length,width,height}, speaker, listener, include:'modes'|'reflections'|'both', t60Seconds, maxModeHz, surfaces, reflectionCoefficients, speedOfSoundMS, startHz, endHz, pointsPerOctave, levelDb, noise, includePhase, ...labels}) -> the buildFrequencyResponse shape plus truth {include, speedOfSoundMS, t60Seconds, dampingPerSecond, directPathM, modes:[{frequencyHz, type, indices:{length,width,height}, shapeAtSpeaker, shapeAtListener}], reflections:[{surface, included, reflectedPathM, pathDifferenceM, delayMs, amplitudeRatio, levelDb, firstNullHz, deepestNullDb}]}. Positions are {from_left, from_front, from_floor} in metres. Defaults 20-500 Hz, 96 PPO, T60 0.4 s, modes to 2·endHz, rigid surfaces; `both` multiplies the modal sum by the reflections' comb. baselineAt is the direct sound (levelDb).
- ROOM_LAYOUT_5x4x2_5, ROOM_LAYOUT_4_2x3_3x2_4, ROOM_LAYOUT_6x4_5x2_7, ROOM_LAYOUT_3_6x3x2_4, ROOM_LAYOUTS: the comparison-findings spec's layouts as {room, speaker, listener}; spread into buildRoomResponse. roomDimensionsArgument(layout, speakerId='L') -> the tools' room_dimensions input. roomImpulseSpec(truth) -> {t60Seconds, reflections} for buildImpulseResponse.
- buildBeforeAfter(shared, before, after), buildSpeakerSet({room, crossoverHz, left, right, sub|false}), combineSpecs(...)
- startRewServer() -> {call, callOk, ingest, ingestAll, client, close}; ingestArguments(fixture)

    const rew = await startRewServer();
    const fr = buildFrequencyResponse({ features: [nullAt(84, 15, 8)] });
    const id = await rew.ingest(fr);
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id });

The measurement store is module-level; startRewServer clears it on start. src/test-support is type-checked with `npx tsc -p src/test-support`.

## Finish
Run `npm run build`, `npm test`, `npm run lint` from the repo root. All tests pass, 0 lint errors, no new warnings in files you touched. Tick the acceptance boxes you met in your ticket file and set its status line to `**Status:** done`; if a box is not met, leave it unticked, leave the status, and say why.

Final report, under 200 words: what changed (modules, not a file dump); decisions you made where the spec was silent; test and lint counts; anything later tickets must know (new shared modules and their interface, changed tool outputs).

## Commits
The orchestrator commits each finished ticket on the `trustworthy-advice` branch. You still must not run git commit/add/stash/reset/checkout. End your final report with a line `FILES:` followed by the exact repo-relative paths of every file you created, modified or deleted (including your ticket file), one per line, and nothing after it. If you edited a file that already had another agent's uncommitted changes, mark it `(shared)`.
