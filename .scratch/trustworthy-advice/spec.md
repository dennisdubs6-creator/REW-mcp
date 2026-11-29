# Spec: Trustworthy advice from rew-mcp

Status: ready-for-agent
Source: whole-repo review of commit 329f773 (Standards + Spec axes), most findings confirmed by running the built code on synthetic measurements.

## Problem Statement

I measure my room with Room EQ Wizard and ask the assistant what to fix. The server gives me confident answers, but I can't trust them:

- After I move a speaker, it tells me the problem is "100% improved, ready for next issue" when the null only shifted by a few hertz, or when the level changed by 0.2 dB.
- When I ingest an impulse response in REW's standard export format, it silently reads zero samples and still tells me my decay is "well controlled, 0.3 s".
- It names a cause ("SBIR", "boundary gain", "room mode") with high confidence from the frequency alone, even when the evidence points elsewhere or nowhere.
- It reports things it never measured as "good" (sub phase alignment with no phase data, left/right symmetry with one speaker, sub integration with no sub).
- It tells me what Genelec GLM did even when I don't use GLM.
- Different tools give me opposite verdicts on the same measurement.
- Real problems (a broad 10 dB peak, a 15 dB null) are missed or reported at half their depth.
- Noisy low-frequency measurements produce decay times of 6–7 s at "high" confidence.
- If I type my room size in metres into a tool that expects feet, I get nonsense with "high" confidence.

The arithmetic underneath (mode frequencies, quarter-wave distances, decay on clean data, averaging) is right. What is wrong is everything that decides how much to believe it.

## Solution

Every piece of advice the server gives is backed by the data it was actually given, and says so:

- A change is only called an improvement when the same feature got measurably better, beyond measurement repeatability. A feature that moved is reported as moved.
- A measurement that could not be read is rejected at ingest, with a reason.
- A value that could not be computed is reported as "not measurable" or "not measured". It is never replaced by a plausible default.
- Peaks and nulls are reported at their true depth, and the same measurement produces the same issue list in every tool.
- A cause is stated at the confidence the evidence supports, with the alternatives listed when more than one cause fits.
- Decay times are computed only from the part of the response above the noise floor, and confidence reflects the available dynamic range.
- GLM statements appear only when the user has said GLM is in use.
- Room dimensions carry an explicit unit and implausible sizes are rejected.
- Every advice output carries the human-judgment flag and the confidence limitations the guardrails document already requires.
- The README, tool docs and plugin workflows describe only what the server can do, and the documented tool chain runs without ID errors.

## User Stories

Validating a change

1. As a studio owner, I want a null that moved to a different frequency reported as "moved", so that I don't stop working on a problem that still exists.
2. As a studio owner, I want a change smaller than measurement repeatability reported as "unchanged", so that I don't chase noise.
3. As a studio owner, I want a feature that drops just below the detection threshold compared by its actual level before and after, so that a 0.2 dB change is not called a 100% improvement.
4. As a studio owner, I want the progress check to say "not measured" for left/right symmetry and sub integration when those measurements are absent, so that I don't assume they passed.
5. As a studio owner, I want the "stop optimizing" signal to depend on all the criteria that were measured, so that one flattering number can't end the session.
6. As a GLM user, I want the pre/post comparison to use the same matching rules as validation, so that a moved peak is not credited to GLM as a correction.
7. As a GLM user, I want the GLM effectiveness score derived from the measurements, so that I'm not shown a fixed number.

Ingesting measurements

8. As a REW user, I want the impulse-response text export exactly as REW writes it to be parsed correctly, so that decay and reflection analysis run on my real data.
9. As a REW user, I want the sample rate read from the export header, so that a 44.1 or 96 kHz measurement isn't analysed as 48 kHz.
10. As a REW user, I want ingest to fail with a clear reason when no samples or no response points were parsed, so that I know to re-export.
11. As a REW user, I want to be told when my export has too few points per octave to find narrow features, so that I can re-export at higher resolution.

Detecting peaks and nulls

12. As a studio owner, I want a broad 10 dB peak detected, so that the biggest tonal problems are not the ones that get missed.
13. As a studio owner, I want the reported depth of a null to match what I see on the REW graph, so that severity ratings mean something.
14. As a studio owner, I want detection to be stable when the response has ripple, so that one feature is reported once at the right frequency with a sensible Q.
15. As a studio owner, I want Q reported as "undetermined" when it can't be measured, so that I'm not given a made-up bandwidth.
16. As a studio owner, I want every tool to list the same issues with the same severity for the same measurement, so that the advice doesn't depend on which tool the assistant happened to call.

Naming causes

17. As a studio owner, I want a null labelled as SBIR only as a possibility unless there is evidence for it, so that I don't move speakers for a problem that is a room mode.
18. As a studio owner, I want to be told when a null coincides with a computed room mode, so that I know repositioning the speaker may not help.
19. As a studio owner, I want boundary and placement causes offered only in the low-frequency range where they apply, so that a 2 kHz peak isn't blamed on wall proximity.
20. As a studio owner, I want a room-mode match reported only when it is unlikely to be a chance match, so that "correlates with a mode" carries information.
21. As a studio owner, I want the room-mode distribution rating to distinguish a well-proportioned room from a poor one, so that the rating is not always "poor".
22. As a studio owner, I want a constant level offset between left and right diagnosed as a level trim, so that I'm not told to change toe-in.
23. As a studio owner, I want each recommendation's impact text to come from the analysis that produced it, so that an "unfixable" finding doesn't promise a 3–6 dB gain.
24. As a studio owner, I want the top-priority item to be an action, so that I'm not handed a description of the problem as the thing to do.

Decay and reflections

25. As a studio owner, I want decay time computed only above the noise floor, so that a noisy bass measurement doesn't read as a 7-second decay.
26. As a studio owner, I want decay confidence to reflect the dynamic range available, so that "high" means the fit used enough clean decay.
27. As a studio owner, I want "not measurable" when the decay can't be estimated at a frequency, so that I'm never shown a default 0.3 s.
28. As a studio owner, I want a subwoofer's own ringing not reported as a room reflection, so that I don't treat a wall for it.

Sub integration and target curves

29. As a sub owner, I want phase alignment reported as "cannot assess" when the measurement has no phase data, so that I'm not told alignment is excellent.
30. As a sub owner, I want the crossover found from where the sub and mains responses actually cross, so that a null in the mains isn't mistaken for the crossover.
31. As a sub owner, I want a delay recommendation flagged as ambiguous when it could be off by a whole cycle, so that I verify before trusting it.
32. As a studio owner, I want target-curve comparison aligned on a band average, so that one narrow notch doesn't put the whole response "above target".
33. As a studio owner, I want the worst deviations listed as distinct features, so that I don't get five readings of the same one.
34. As a studio owner, I want an empty evaluation range to return "cannot evaluate", so that it isn't graded "acceptable".

GLM

35. As a non-GLM user, I want no GLM statements in my analysis, so that the output describes my system.
36. As a GLM user, I want GLM behaviour described as the project's GLM documentation describes it, so that the code and docs agree on whether GLM boosts.
37. As a GLM user, I want any quoted manufacturer statement to be traceable to the project's references, so that I can check it.

Inputs and guardrails

38. As a user outside the US, I want room dimensions to carry an explicit unit, accepted the same way by every tool, so that metres are never read as feet.
39. As a user, I want physically implausible room dimensions rejected, so that a typo doesn't produce confident results.
40. As a user, I want every advice output to carry the human-judgment flag and its confidence limitations, so that the assistant relays the uncertainty to me.
41. As an assistant calling the tools, I want malformed analysis input rejected at the tool boundary, so that I get a validation error and not a crash or garbage.

Functionality and honesty of docs

42. As an assistant following the plugin workflow, I want the measurement IDs returned by one tool to be accepted by the next, so that the documented chain runs.
43. As an assistant, I want a "measurement not found" error to point at a tool that lists valid IDs, so that I can recover.
44. As a plugin user, I want the analyze command to describe steps that work for API-fetched measurements, so that it doesn't call the text-ingest tool on them.
45. As a reader of the README, I want the headline example and the capability list to be things the server can output, so that I know what I'm installing.
46. As an assistant, I want optimisation inputs that have no effect removed or made to work, so that I don't pass room dimensions that are ignored.

## Implementation Decisions

Feature matching (validation and GLM comparison)

- One shared feature-matching module is used by adjustment validation, progress checks and the GLM pre/post comparison.
- A before-feature is matched to an after-feature of the same kind within a frequency window wide enough to cover what a placement change produces (about a third of an octave). A match at a different frequency with similar depth is the outcome "moved".
- When no after-feature is detected near a before-feature, the after-level is read from the after-measurement at the before-frequency against the same baseline. It is never assumed to be 0 dB.
- Outcomes are: improved, unchanged, worsened, moved. A change under 1 dB is "unchanged".
- "Ready for next issue" requires "improved". "Moved" produces advice to re-measure and reassess.
- The GLM effectiveness score is computed from matched features only; with nothing to score, it is reported as not available.

Ingest and parsing

- The impulse-response parser accepts both documented text formats, including the un-starred header with trailing `//` comments.
- Sample rate, peak index and start time are taken from the header when present. The 48 kHz assumption applies only when the header has none, and the output says so.
- Ingest fails when the parsed measurement has no usable data for its type.
- Points per octave is computed at ingest and carried on the measurement. Below 24 per octave, analysis outputs carry the documented "peaks may be missed" warning.

Detection and thresholds

- Peak/null deviation is measured against a baseline that excludes the feature itself (a wide smoothed baseline with the central region around the candidate removed).
- Extrema are found on a lightly smoothed response; the reported level is read from the unsmoothed data.
- Q is "undetermined" when the half-depth points aren't found inside the data.
- One module owns detection thresholds, severity bands, frequency ranges and the speed of sound. All tools read from it. No tool re-derives severity.
- Left/right deviation and band range each have one implementation. The quantity currently called "variance" is named for what it is (range).
- Recommendations receive structured issue data (frequency, depth, Q, kind). Numbers are not parsed back out of prose, and the default-frequency fallbacks are removed.

Cause attribution

- Each issue carries a list of candidate causes, each with an evidence grade. The grade is derived from inputs present, not hard-coded.
- Without boundary-distance evidence, SBIR is at most a "possible" cause. No new distance inputs are added in this spec.
- When room dimensions are given and a null or peak falls on an axial mode, the mode is listed as a candidate alongside SBIR and the advice says repositioning the speaker may not move it.
- Mode correlation uses axial modes, plus low-order tangential modes, within a tolerance tight enough that the chance of a random match in the analysed band stays low. Where mode density makes any match likely, the output says correlation is not informative.
- The mode-distribution rating is recalibrated so known-good room ratios rate better than known-bad ones.
- Boundary and placement causes are offered only below the room's transition frequency (default 300 Hz when dimensions are unknown).
- Left/right analysis separates a broadband level offset from frequency-dependent asymmetry and recommends a level trim for the former.
- The orchestrating analysis keeps each interpreter's own severity, action and expected impact. Category templates are a fallback only.

Missing data

- No analysis substitutes a default for a value it could not compute. Outputs use an explicit "not measurable" / "not measured" state with a reason.
- Sub integration requires phase data for any phase, polarity or delay statement.
- Progress criteria that were not measured are excluded from the overall verdict and listed as not measured.

Decay and reflections

- Schroeder integration is truncated at the estimated noise floor (Lundeby-style or equivalent). The reported noise floor is the measured one.
- Decay confidence comes from the usable dynamic range above the noise floor. T30 needs at least 35 dB, T20 at least 25 dB; otherwise the metric is not reported.
- Reflection detection on a band-limited (sub) measurement uses an envelope and a blanking period scaled to the measurement's bandwidth.
- The dead modal-ringing path is either wired to real peak correlation or removed.

Sub integration and targets

- Crossover is estimated from the intersection of the sub and mains responses when both are present.
- Delay is estimated across the crossover region, not from one wrapped-phase value. If the cycle is ambiguous, the result says so and gives the alternatives.
- Target comparison aligns on the average level over a mid band. Worst deviations are de-duplicated to one entry per feature. An empty evaluation range is an error state.

GLM

- GLM interpretation runs only when the caller states GLM is in use or supplies a pre/post pair.
- GLM behaviour statements match the project's GLM context document. The uncited user-guide quotation is removed or added to the references.

Inputs and guardrails

- Room dimensions are a single shared input type with an explicit unit field, used by every tool that takes dimensions. Each dimension is bounded to a plausible room size. This is a breaking change to the tools that took bare numbers.
- The loosely typed GLM-interpretation input gets a real schema. The optimisation target category becomes an enumeration.
- Every advice-producing tool output includes `human_judgment_required: true` and a confidence-limitations list, as the guardrails document requires.
- Optimisation inputs that currently have no effect are removed, and the unreachable listening-position branch with them.

Docs and plugin

- The optimisation tools accept the measurement identifiers that the session status tool returns, and the not-found error names a tool that lists valid identifiers.
- Plugin workflow references and the analyze command are corrected to the working chain for API-fetched measurements.
- The README example is replaced with output the server produces, and the decay capability line matches what the tool emits.
- The analysis-rules document is updated where this spec changes a documented default (window width, reflection threshold, comparison thresholds).

## Testing Decisions

- A good test here feeds a measurement in at the tool boundary and asserts on what the user would be told: the verdict, the cause grade, the "not measured" state, the error. It does not assert on internal helper outputs or intermediate numbers.
- Single seam: the MCP tool seam, through the in-memory client used by the existing server integration test (ingest a text export, call the tool, read the result). All behaviour in this spec is observable there.
- Inputs are synthetic measurements with known ground truth, built by a small shared fixture builder: a response with a peak or null of given frequency, depth and Q; an impulse response with a given decay time and noise floor; a pair of before/after responses. This makes "true depth 15 dB, reported within 1 dB" assertable.
- Each "implemented but misleading" finding from the review becomes one failing test first, using the scenario that reproduced it (null moved 84→95 Hz, 0.2 dB threshold crossing, standard-format IR with 1.2 s decay, 0.3 s decay with −60 dB noise, sub with no phase, flat file with no GLM, metres as feet, narrow notch against a target, UUID from status passed to optimisation).
- Cross-tool consistency is one test: the same ingested measurement yields the same issue list and severities from each analysis tool.
- Prior art: the "Analysis Tools with Mocked Data" block in the server integration test for the seam, and the correctness-regressions test file for the scenario-per-failure style.
- Existing unit tests that encode the old behaviour (fixed fallbacks, old thresholds) are updated or deleted with the behaviour.

## Out of Scope

- New inputs for speaker-to-boundary distances and advice that names a wall or a target distance.
- Exposing EDT/T20/T30 per band through a tool, and T60 estimation from waterfall data.
- Splitting the oversized tool functions, moving inline types to dedicated files, and clearing the 41 lint warnings, except where a change above touches them.
- The live REW API tools (measurement, generator, SPL meter, RTA, EQ), the TUI and the websocket bridge.
- Changing the prioritisation weights beyond passing through each finding's own severity.
- Validation against real-room measurements; this spec uses synthetic ground truth only.

## Further Notes

- Suggested order, by harm to the user: feature matching; ingest/parser and removal of fabricated defaults; detection baseline and shared thresholds; cause attribution; decay noise floor; inputs and guardrail fields; sub/target fixes; docs and plugin.
- The shared-threshold decision will change which issues each tool reports. Expect existing snapshot-like assertions to move.
- The package metadata points at an upstream GitHub repository. This spec was not published there; it lives only in this file.
