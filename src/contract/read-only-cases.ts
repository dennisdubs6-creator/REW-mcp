/**
 * One call per read-only tool action, used both by the contract test (against a
 * fake REW) and by scripts/record-rew-output-keys.mjs (against live REW).
 * The contract test fails if a read-only tool or any of its enum values is missing here.
 */

export type ToolCase = readonly [tool: string, args: Record<string, unknown>];

export function readOnlyCases(a: string, b: string): ToolCase[] {
  return [
    ["status", {}],
    ["get_diagnostics", {}],
    ["get_audio_config", {}],
    ["get_measure_config", {}],
    ["list_measurements", {}],
    ["get_measurement", { measurement: a }],
    ["get_frequency_response", { measurement: a, maxPoints: 10 }],
    ["get_impulse_response", { measurement: a }],
    ["measurement_data", { action: "distortion", measurement: a }],
    ["measurement_data", { action: "group_delay", measurement: a, maxPoints: 10 }],
    ["measurement_data", { action: "ir_windows", measurement: a }],
    ["get_eq_filters", { measurement: a }],
    ["get_predicted_response", { measurement: a }],
    ["list_equalisers", { manufacturer: "Generic" }],
    ["get_target_response", { measurement: a, maxPoints: 10 }],
    ["get_filters_impulse_response", { measurement: a }],
    ["analyze_response", { measurement: a }],
    ["compare_measurements", { measurementA: a, measurementB: b, maxPoints: 10 }],
    ["room_mode_analysis", { lengthM: 4.2, widthM: 3.4, heightM: 2.5, measurement: a, rt60Seconds: 0.3 }],
    ["analyze_decay", { measurement: a, octaveFraction: "1" }],
    ["analyze_decay", { measurement: a, octaveFraction: "3" }],
    ["analyze_impulse", { measurement: a }],
    ["compare_to_target", { measurement: a, target: "flat" }],
    ["compare_to_target", { measurement: a, target: "studio_monitor" }],
    ["compare_to_target", { measurement: a, target: "bk_house" }],
    ["compare_to_target", { measurement: a, target: "harman" }],
    [
      "compare_to_target",
      {
        measurement: a,
        target: "custom",
        customPoints: [
          { frequency_hz: 20, level_db: 3 },
          { frequency_hz: 20000, level_db: -3 },
        ],
      },
    ],
    [
      "analyze_room",
      {
        left: a,
        right: b,
        sub: a,
        mainsWithoutSub: b,
        roomDimensionsM: { length_m: 4.2, width_m: 3.4, height_m: 2.5 },
        rt60Seconds: 0.3,
        crossoverHz: 80,
      },
    ],
    ["interpret_glm", { preCalibration: a, postCalibration: b }],
  ];
}

/**
 * Read modes of tools that can also write (so they are not annotated read-only).
 * The contract test proves each of these calls sends only GETs, which is what
 * lets the recorder script run them against live REW.
 */
export function readModeCases(a: string): ToolCase[] {
  return [
    ["eq_state", { action: "get", measurement: a }],
    ["eq_match_target_settings", {}],
    ["eq_room_curve_settings", {}],
    ["house_curve", { action: "get" }],
  ];
}

/**
 * Tools that return REW's own JSON unchanged. Only these are recorded from live REW:
 * every other tool's output fields must come from running the current code against
 * the fake REW, so a field the server stops producing cannot stay valid through an
 * old live recording.
 */
export const REW_PASSTHROUGH_TOOLS: ReadonlySet<string> = new Set([
  "get_diagnostics",
  "get_audio_config",
  "get_measure_config",
  "get_measurement",
  "measurement_data",
  "get_eq_filters",
  "eq_match_target_settings",
  "eq_room_curve_settings",
  "eq_state",
]);
