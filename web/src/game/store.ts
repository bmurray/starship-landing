// Tiny external store for the React UI (screens, banners, results).
// Per-frame telemetry is not here: the HUD reads Game.telemetry directly.
import { z } from "zod";

export type Screen = "loading" | "title" | "playing" | "result";
export type Phase = "booster" | "ship";

export type Result = {
  phase: Phase;
  success: boolean;
  title: string;
  detail: string;
  points: number;
  stats: { label: string; value: string }[];
  total: number;
  newBest: boolean;
};

export type UIState = {
  screen: Screen;
  phase: Phase;
  cinematic: boolean;
  banner: { title: string; sub: string; key: number } | null;
  showControls: boolean;
  showFlip: boolean;
  result: Result | null;
  muted: boolean;
  best: number;
};

const BestSchema = z.object({ best: z.number().int().nonnegative() });
const KEY = "starship-landing:v1";

export function loadBest(): number {
  try {
    const parsed = BestSchema.safeParse(JSON.parse(localStorage.getItem(KEY) ?? "null"));
    return parsed.success ? parsed.data.best : 0;
  } catch {
    return 0;
  }
}

export function saveBest(best: number): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(BestSchema.parse({ best })));
  } catch {
    /* private mode */
  }
}

let state: UIState = {
  screen: "loading",
  phase: "booster",
  cinematic: false,
  banner: null,
  showControls: false,
  showFlip: false,
  result: null,
  muted: false,
  best: 0,
};
const listeners = new Set<() => void>();

export const store = {
  get: (): UIState => state,
  set(patch: Partial<UIState>): void {
    let changed = false;
    for (const k of Object.keys(patch) as (keyof UIState)[]) {
      if (state[k] !== patch[k]) changed = true;
    }
    if (!changed) return;
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
