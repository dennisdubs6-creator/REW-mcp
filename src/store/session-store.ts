/**
 * Stateful store for iterative room placement optimization sessions.
 */

import type { RoomDimensionsM } from "../analysis/types.js";

export interface OptimizationStepRecord {
  step: number;
  timestamp: string;
  issue_category: string;
  frequency_hz?: number;
  action: string;
  before_measurement: string;
  after_measurement?: string;
  outcome?: "improved" | "unchanged" | "regressed" | "not_measurable";
  delta_db?: number | null;
  notes?: string;
}

export interface OptimizationSession {
  id: string;
  created_at: string;
  updated_at: string;
  room_dimensions_m?: RoomDimensionsM;
  target_type: string;
  baseline_measurements: {
    left?: string;
    right?: string;
    sub?: string;
    combined?: string;
  };
  current_measurements: {
    left?: string;
    right?: string;
    sub?: string;
    combined?: string;
  };
  active_recommendation?: {
    id: string;
    category: string;
    frequency_hz?: number;
    action: string;
    expected_effect: string;
    how_to_verify: string;
  };
  history: OptimizationStepRecord[];
}

export class SessionStore {
  private readonly sessions = new Map<string, OptimizationSession>();
  private counter = 0;

  create(params: {
    room_dimensions_m?: RoomDimensionsM;
    target_type?: string;
    baseline_measurements: OptimizationSession["baseline_measurements"];
  }): OptimizationSession {
    const id = `opt_${++this.counter}`;
    const now = new Date().toISOString();
    const session: OptimizationSession = {
      id,
      created_at: now,
      updated_at: now,
      room_dimensions_m: params.room_dimensions_m,
      target_type: params.target_type ?? "flat",
      baseline_measurements: { ...params.baseline_measurements },
      current_measurements: { ...params.baseline_measurements },
      history: [],
    };
    this.sessions.set(id, session);
    return session;
  }

  get(id: string): OptimizationSession | undefined {
    return this.sessions.get(id);
  }

  getLatest(): OptimizationSession | undefined {
    const all = [...this.sessions.values()];
    return all.length > 0 ? all[all.length - 1] : undefined;
  }

  list(): OptimizationSession[] {
    return [...this.sessions.values()];
  }

  clear(): void {
    this.sessions.clear();
  }
}
