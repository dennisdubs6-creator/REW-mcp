import type { ToolDef } from "../runtime/registry.js";
import { statusTools } from "./status.js";
import { audioTools } from "./audio.js";
import { measureTools } from "./measure.js";
import { measurementTools } from "./measurements.js";
import { dataTools } from "./data.js";
import { groupTools } from "./groups.js";
import { processTools } from "./process.js";
import { alignmentTools } from "./alignment.js";
import { eqTools } from "./eq.js";
import { generatorSplTools } from "./generator-spl.js";
import { rewExtrasTools } from "./rew-extras.js";
import { analyzeTools } from "./analyze.js";
import { acousticsTools } from "./acoustics.js";

export const allTools: ToolDef[] = [
  ...statusTools,
  ...audioTools,
  ...measureTools,
  ...measurementTools,
  ...dataTools,
  ...groupTools,
  ...processTools,
  ...alignmentTools,
  ...eqTools,
  ...generatorSplTools,
  ...rewExtrasTools,
  ...analyzeTools,
  ...acousticsTools,
];
