# Genelec GLM Calibration System

## What GLM Measures and Corrects

Genelec GLM (Genelec Loudspeaker Manager) is a room calibration system for Genelec SAM (Smart Active Monitoring) speakers. It uses a measurement microphone (typically the Genelec 8300A) to capture the in-room frequency response at the listening position, then applies digital correction filters within the speaker's DSP.

GLM addresses four domains:

- **Magnitude (frequency response)** -- Sets shelving and notch filters in each monitor's DSP to correct the in-room response. Whether it can boost depends on the GLM version and the monitor model:
  - **GLM 4.1 and later (AutoCal 2)** can boost. Three filters accept positive gain: Low Shelf 1+, High Shelf 1+ and Notch 1+. AutoCal 2 uses them, typically for a broad, low-Q dip between 100 and 300 Hz.
  - Positive Low Shelf 1+ and Notch 1+ gain works only on compatible SAM models (8320A, 8330A, 8340A, 8350A, 8331A, 8341A, 8351B, 8361A, 1032C, S360A, 8430A and later). It never works on subwoofers or on older models such as the 8351A, 8240A--8260A and 1237A/1238A.
  - Genelec does not publish the maximum boost, only that it is limited per model.
  - **Before 4.1**, High Shelf 1 could already take positive gain. No Genelec document says whether AutoCal 1 ever set a positive gain.
  - Genelec still advises against boosting narrow dips: they cost headroom, depend on the listening position, and cause ringing.
  
  So a post-GLM curve may be higher than the pre-GLM curve at some frequencies. Check both with `get_frequency_response` before calling a change a cut.
- **Phase alignment** -- Aligns phase between speakers in a multi-speaker system, particularly at subwoofer crossover frequencies. Ensures coherent summation at the crossover point.
- **Delay compensation** -- Compensates for differences in speaker-to-listener distance. Aligns the arrival time of all speakers so the acoustic image is centered at the listening position.
- **Level matching** -- Normalizes output levels across all speakers in the system. Accounts for distance differences and individual speaker sensitivity variations.

## GLM Limitations

### What GLM Cannot Fix

Understand these fundamental limitations before interpreting GLM results. The `interpret_glm` and `analyze_room` tools separate DSP-addressable peaks (`eq_correctable: true` / `peaks_tamed`) from physical cancellations (`eq_correctable: false` / `persistent_nulls_unfixable_by_dsp`) based on these physics:

**Room modes below the Schroeder frequency** -- GLM can reduce the peaks of room modes (cut the resonance), but the underlying standing wave pattern remains. The null points of room modes are completely beyond GLM's reach. At frequencies where the room naturally cancels the sound, no amount of electronic correction can produce output. Cutting a modal peak tames it, but the modal pattern (peaks AND nulls) persists.

**SBIR nulls** -- Quarter-wavelength cancellation from boundary reflections creates nulls that are acoustic in nature. The direct sound and reflected sound destructively interfere at the listening position. Even where GLM 4.1+ can boost, an EQ boost raises the direct and the reflected sound equally, so the cancellation stays as deep relative to the input. Filling it takes as much extra output as the null is deep, the loudspeaker may not have that headroom without heavy distortion, and the correction is position-sensitive, so it will probably fail at a neighbouring seat. Do not expect calibration to fill an SBIR null. Both `analyze_room` (`category: "sbir_null"`, `eq_correctable: false`) and `interpret_glm` (`persistent_nulls_unfixable_by_dsp`) flag these as physical-only fixes.

**Reflections** -- GLM operates on the steady-state frequency response. It cannot selectively remove individual reflections from the impulse response. Early reflections that cause comb filtering, imaging degradation, and coloration remain unchanged after GLM calibration. The reflection pattern is determined by room geometry and surface properties -- only physical treatment (absorption, diffusion) addresses reflections.

**Asymmetric placement** -- If left and right speakers have different relationships to room boundaries (different distances to side walls, rear wall, corners), each speaker excites different room modes and generates different SBIR patterns. GLM calibrates each speaker independently, so it can partially compensate for level differences, but the fundamental acoustic asymmetry remains. L/R imaging and bass response will differ between channels in ways GLM cannot fully resolve.

**Decay time (RT60)** -- GLM does not shorten reverberation time. A room with excessive decay at 80 Hz will still ring at 80 Hz after GLM calibration. The steady-state peak at 80 Hz may be reduced, but the temporal behavior (how long the room resonates) is unchanged. Only physical absorption addresses decay.

**Diffuse-field response** -- GLM optimizes for a single listening position (or a small zone around it). Moving away from the calibrated position, the correction becomes less valid and may worsen the response. This is inherent to any single-point room correction system.

## GLM Calibration Workflow

### AutoCal

The standard GLM workflow:

1. **Connect all SAM speakers** to the GLM network via the GLM adapter or Ethernet. Verify all speakers are detected in GLM software.
2. **Position the measurement microphone** at the primary listening position, at ear height. Use a stand, not a hand-held position. The microphone should face the ceiling (omnidirectional capsule pointing up) per Genelec's specification.
3. **Run AutoCal** -- GLM sequentially measures each speaker, capturing the room+speaker response at the listening position. It then computes and uploads correction filters to each speaker's DSP.
4. **Verify** -- Play reference material and evaluate. Use REW measurements (via `run_sweep`) to capture the post-GLM response independently for objective verification.

### Manual Adjustment

After AutoCal, manual adjustments may be necessary:

- **Bass roll-off** -- If the room has severe low-frequency problems, consider engaging the bass roll-off switch on the speaker to supplement GLM's correction. This is particularly useful when GLM's cut filters reach their maximum depth and the peak is still not fully controlled.
- **Desktop mode / wall compensation** -- Enable the appropriate acoustic setting on the speaker if it is placed on a desk or near a wall. These settings apply broad shelving cuts that complement GLM's parametric corrections.
- **Subwoofer level** -- After AutoCal, verify subwoofer integration with `analyze_room` passing `sub` (and `mainsWithoutSub` + `crossoverHz` when available), or run `align_measurements` + `create_aligned_sum` to check delay and polarity directly. Adjust subwoofer level if the crossover region shows excess or deficiency.
- **Target level** -- GLM's target response is approximately flat with a slight room curve. Adjust the system reference level to match the desired monitoring SPL.

### Verification with REW

After GLM calibration, verify the result with REW:

1. Capture fresh post-GLM measurements at the listening position via `run_sweep` (REW Pro) or manually in REW, then find their UUIDs with `list_measurements`. (Only use `ingest_measurement` when analyzing offline `.txt` exports without REW running.)
2. Run `analyze_room` directly on the live measurement UUIDs (`left`, `right`, `sub`, `measurement`) for a full diagnosis of the post-GLM state.
3. If pre-GLM measurements exist, run `interpret_glm(preCalibration=..., postCalibration=...)` and `compare_measurements` to separate peaks GLM successfully tamed from persistent physical nulls that DSP cannot fix.
4. Run `compare_to_target` with `target: "studio_monitor"` (or `"bk_house"` / `"harman"`) to evaluate how well the calibrated system matches the target response.

## Interpreting GLM Before/After

### What `interpret_glm` Reports

The `interpret_glm` tool compares pre- and post-calibration curves (live REW curves are requested at 1/12-octave smoothing). It detects peaks and nulls at 3 dB or more from the ±1-octave median baseline, then applies stricter thresholds per group:

- **`peaks_tamed`** -- Pre-calibration peaks of 4 dB or more that shrank by at least 2 dB, matched within 1/12 octave, reporting `pre_deviation_db`, `post_deviation_db`, and `reduction_db`. If no post-calibration peak of 3 dB or more remains at that frequency, `post_deviation_db` is reported as 0, so `reduction_db` can overstate the cut by up to 3 dB.
- **`remaining_peaks`** -- Post-calibration peaks of 4 dB or more, whether or not they existed before. Peaks between 3 and 4 dB are never listed, here or in `peaks_tamed`.
- **`persistent_nulls_unfixable_by_dsp`** -- Post-calibration nulls of 4.5 dB or more that also appear before calibration within 1/10 octave (with `pre_deviation_db`, `post_deviation_db`, `q_factor`, `likely_mechanism`, and `physical_fix`).
- **`new_nulls_after_dsp`** -- Post-calibration nulls of 4.5 dB or more with no pre-calibration null within 1/10 octave. They carry no pre value. First confirm both measurements used the same mic position; if they did, check whether a calibration filter (crossover or notch) created the null.

### What "Physics Limitation" Means

Issues reported under `persistent_nulls_unfixable_by_dsp` (and `eq_correctable: false` in `analyze_room`):

- **Deep nulls (>10 dB)** -- These are acoustic cancellations. A deep null still present after calibration was not filled by DSP, and boosting it with EQ costs headroom and fails at neighbouring seats. The recommended action is repositioning (move the speaker or the listening position to shift the null frequency away from critical content).
- **SBIR nulls** -- Identified by narrow Q factor and frequency consistent with a quarter-wavelength boundary distance. Moving the speaker relative to the boundary is the only real solution. See the treatment guide for placement strategies.
- **Persistent room modes** -- The peak may be reduced, but the null side of the mode pattern remains. Bass trapping reduces mode energy overall; repositioning changes which modes are excited at the listening position.

### Overcorrection Checks (manual)

No tool detects overcorrection. Run these two checks by hand after `interpret_glm`:

- **Whole-band bass cut** -- Run `compare_measurements(measurementA=<pre>, measurementB=<post>)` and read the `sub-bass` (20--60 Hz) and `bass` (60--250 Hz) entries in `band_comparisons`. If `mean_shape_diff_db` is more than about +3 dB (A louder) but `peaks_tamed` lists no peak in that band, the calibration lowered the whole band rather than a resonance. Report it and ask the user how the bass sounds; do not call it an error from the curve alone.
- **Null that only looks deeper** -- Peak and null depths are measured against the ±1-octave median of the same curve. When calibration cuts a nearby peak, that median drops, so a `persistent_nulls_unfixable_by_dsp` entry can show a larger `post_deviation_db` than `pre_deviation_db` without the null itself changing. If a `peaks_tamed` entry lies within one octave, compare the absolute level at the null frequency in both curves (`get_frequency_response`) before reporting that the null got worse.

## When to Re-Run GLM

Re-run GLM calibration after:

- Any physical change: moving speakers, moving the listening position, adding or removing furniture, adding or removing acoustic treatment, changing speaker angle
- Replacing a speaker or subwoofer
- Changing crossover settings (subwoofer crossover frequency, bass management configuration)
- Switching between speaker configurations (e.g., stereo to surround)

Do **not** re-run GLM:
- Before making physical changes (measure first, change, then recalibrate)
- To "fix" a problem identified in measurements without first addressing the physical cause
- Repeatedly without changing anything, hoping for a better result -- Genelec documents no run-to-run tolerance. Small level and time-of-flight differences between runs come from microphone placement; for a symmetric stereo pair Genelec suggests zeroing very small corrections. To check that a calibration is still valid, rerun AutoCal on a copy of the setup file and compare the two (GLM 3, 4 and 5 manuals). GLM 4/5 Cloud AutoCal 2 always runs Genelec's newest algorithm, so a rerun is not guaranteed to use the same algorithm as the original calibration.

## Common GLM Mistakes

**Running on an uncalibrated microphone** -- The Genelec 8300A measurement mic is factory-calibrated. Using a different microphone without a calibration file introduces systematic error. If using a third-party mic (e.g., UMIK-1), load its calibration file. Note that GLM expects an omnidirectional measurement mic; directional microphones produce incorrect results.

**Wrong listening position** -- The microphone must be at the exact listening position, at ear height. Measuring at a different position calibrates for the wrong point. Even 15 cm difference changes the SBIR pattern and mode excitation significantly.

**Sub phase not verified** -- GLM aligns delay and level but may not fully optimize subwoofer phase. After AutoCal, verify sub integration with `analyze_room` (passing `sub` and `mainsWithoutSub`) or test both polarities with `align_measurements` + `create_aligned_sum`. If a crossover dip persists, adjust sub phase/polarity or delay, then verify with a combined re-measurement.

**Measuring with noise present** -- Background noise (HVAC, computer fans, external sources) contaminates the measurement. GLM's stimulus-to-noise ratio may be insufficient to accurately characterize the room response. Reduce background noise to at least 10 dB below the measurement level. Check with `read_spl` to verify ambient noise levels before calibrating.

**Expecting GLM to fix everything** -- GLM is a calibration tool, not a replacement for acoustic treatment and proper speaker placement. If the room has severe modal problems, deep SBIR nulls, or strong early reflections, address those physically first. GLM refines the response after the physical setup is optimized. Treat the room, position the speakers, verify with REW, then run GLM, then verify again.

**Not saving the GLM profile** -- After a successful calibration, save the GLM profile. If speaker firmware is updated or settings are reset, the calibration is lost. Keep backups of GLM profiles alongside the REW measurement files that verified them.
