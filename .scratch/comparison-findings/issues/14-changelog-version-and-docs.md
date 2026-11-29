# 14: Changelog, version and docs describe this fork

**What to build:** The version, changelog, README and docs say what the code does today and how to install it.

See `.scratch/comparison-findings/spec.md`: "Problem Statement" group 4.

**Blocked by:** none

**Status:** done

**Where:**
- `package.json` (`:3`), `src/index.ts` (`:27`): the version.
- `CHANGELOG.md`, `README.md`.
- `docs/tools/api-measure-workflow.md`, `docs/guardrails.md`, `docs/architecture.md`, `docs/prompts.md`.
- `plugin/hooks/hooks.json`.

- [x] The version is 2.0.0 in `package.json` and in the server's declared version.
- [x] `CHANGELOG.md` has a 2.0.0 entry with a migration table, old input or output beside the new one, for every breaking change since 1.0.0. Build the list from the `feat!`, `fix!` and `refactor!` commits. Known ones:
  - `room_dimensions_m` became `room_dimensions` with a required `unit`, and `rew_analyze_room` and `rew_optimize_room` now require `unit`;
  - `rew_optimize_room` lost `session_id`, and `target_category` became an enum;
  - `rew_compare_to_target`: `alignment_frequency_hz` became `alignment_range_hz`;
  - `rew_interpret_with_glm_context` lost `analysis_results` and gained `pre_measurement_id`;
  - `*_variance_db` outputs became `*_range_db`;
  - validation outcomes are `improved`, `unchanged`, `worsened`, `moved` or `not_measurable`;
  - values that were defaults are now `not_measured` or null;
  - unknown input keys are rejected.
- [x] The 1.0.0 entry no longer lists dot-named tools or `rew.api_parse_text`, and no entry claims CI, npm publishing or a coverage figure that is not true of this repo.
- [x] The README's install section installs this repository (clone and build, or its git URL from `git remote get-url origin`). No command installs `rew-mcp` from npm. The npm and CI badges that show the original are gone.
- [x] The README describes the optional speaker and listener positions. The line saying the server "does not know where your speakers are" (`README.md:30`) is corrected.
- [x] `docs/tools/api-measure-workflow.md` no longer documents `output_channel` as applied, or the code applies it (`src/tools/api-measure-workflow.ts:50, 58`).
- [x] `docs/guardrails.md:96-97` uses the current field names.
- [x] `docs/architecture.md:51` gives Node 20 or later, matching `engines`.
- [x] `plugin/hooks/hooks.json` no longer treats GLM interpretation as a step for every user.
- [x] `quick_stats.variance_20_200hz_db` and its two siblings (`src/types/index.ts:98-100`) are renamed to say they hold a range, and the rename is in the migration table.
- [x] The full suite and lint pass.

## Comments

- The package name, `mcpName`, repository links and contact addresses are ticket 16, which waits on the user.
- `README.md:217-220` documents `/rew:calibrate` and three more `/rew:` commands, while the plugin is named `rew-mcp-toolkit`. Check which command names are right and fix the README if needed.
- Done 2026-11-29. Decisions:
  - `output_channel` (`measurement` and `sequence.measurements[]`) is documented as accepted but not applied, in the tool's schema descriptions and `docs/tools/api-measure-workflow.md`. Applying it would need REW's output-channel request bodies, which the spec lists as not verified.
  - The quick-stats keys are now `range_20_200hz_db`, `range_200_2000hz_db`, `range_2000_20000hz_db`. The history resource's `summary.variance_40_200hz` also holds a range; it is not renamed here.
  - Plugin commands are namespaced by the plugin's name, so they are `/rew-mcp-toolkit:calibrate`, `:analyze`, `:optimize` and `:status`, not `/rew:…`. README, plugin README and the command files now say so. If ticket 16 renames the plugin, these change with it.
  - `docs/architecture.md` already gave Node 20+, and `docs/prompts.md` already matched the code; neither needed a change.
  - The ticket's "`rew_interpret_with_glm_context` gained `pre_measurement_id`" is not quite right: 1.0.0 already accepted it. The migration row says it now requires `measurement_id`.
  - Breaking changes to position grading (cf 07, 08) changed inputs that 1.0.0 did not have. Their rows say so.
  - The 1.0.0 link at the bottom of CHANGELOG.md is ticket 16's and is unchanged. No link is given for 2.0.0, because no tag exists yet.
