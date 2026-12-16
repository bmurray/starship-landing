// Flight model and scoring. Pure functions, no three.js, so they are unit tested.
// Units: metres, seconds. y is up. Positions are the vehicle's centre of mass.

export const G = 9.81;

export type FlightState = {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** 0..1, spools toward the commanded value. */
  throttle: number;
  /** Seconds of full-throttle burn left. */
  fuel: number;
};

export type FlightInput = {
  /** World-space lateral command, each -1..1. */
  ax: number;
  az: number;
  burn: boolean;
};

export type FlightParams = {
  /** Upward acceleration at full throttle (m/s²). */
  thrust: number;
  /** Vertical terminal velocity (m/s, positive). */
  terminal: number;
  /** Lateral authority from fins/flaps at speed (m/s²). */
  aero: number;
  /** Lateral authority from engine gimbal at full throttle (m/s²). */
  gimbal: number;
  /** Linear lateral damping (1/s). */
  damp: number;
  /** Throttle change per second. */
  spool: number;
  /** Fraction of thrust that acts vertically (1 when upright). */
  thrustAxis?: number;
};

export const BOOSTER: FlightParams = {
  thrust: 30,
  terminal: 150,
  aero: 3.5,
  gimbal: 5,
  damp: 0.35,
  spool: 3.5,
};
export const BOOSTER_FUEL = 15;
/** Height of the catch hardpoints above the booster's centre. */
export const BOOSTER_HARDPOINT = 25.5;
export const BOOSTER_HALF = 35.5;

export const SHIP_BELLY: FlightParams = {
  thrust: 27,
  terminal: 62,
  aero: 4.5,
  gimbal: 0,
  damp: 0.3,
  spool: 3,
};
export const SHIP_UPRIGHT: FlightParams = {
  thrust: 27,
  terminal: 130,
  aero: 1.5,
  gimbal: 4.5,
  damp: 0.4,
  spool: 3,
};
export const SHIP_FUEL = 12;
export const SHIP_HALF = 25;
export const FLIP_SECONDS = 2.4;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** One integration step (semi-implicit Euler). Mutates and returns s. */
export function stepFlight(
  s: FlightState,
  input: FlightInput,
  p: FlightParams,
  dt: number,
  forcedThrottle?: number,
): FlightState {
  const target = forcedThrottle ?? (input.burn && s.fuel > 0 ? 1 : 0);
  const d = clamp(target - s.throttle, -p.spool * dt, p.spool * dt);
  s.throttle = clamp(s.throttle + d, 0, 1);
  if (s.fuel <= 0) s.throttle = 0;
  s.fuel = Math.max(0, s.fuel - s.throttle * dt);

  const speed = Math.abs(s.vy);
  const lat = p.aero * Math.min(1, speed / 80) + p.gimbal * s.throttle;
  const ax = clamp(input.ax, -1, 1) * lat - s.vx * p.damp;
  const az = clamp(input.az, -1, 1) * lat - s.vz * p.damp;
  const axis = p.thrustAxis ?? 1;
  const drag = (-G * s.vy * Math.abs(s.vy)) / (p.terminal * p.terminal);
  const ay = -G + p.thrust * s.throttle * axis + drag;

  s.vx += ax * dt;
  s.vy += ay * dt;
  s.vz += az * dt;
  s.x += s.vx * dt;
  s.y += s.vy * dt;
  s.z += s.vz * dt;
  return s;
}

/** Distance needed to stop from vertical speed vy at full thrust. */
export function stoppingDistance(vy: number, thrust: number): number {
  if (vy >= 0) return 0;
  const net = thrust - G;
  return (vy * vy) / (2 * net);
}

/** 0 = relaxed, 1 = must burn now (stopping distance equals height left). */
export function burnUrgency(heightLeft: number, vy: number, thrust: number): number {
  if (heightLeft <= 0) return 1;
  return clamp(stoppingDistance(vy, thrust) / heightLeft, 0, 2);
}

// ---- booster catch ----

export const CATCH_RADIUS = 5.5;
export const CATCH_MAX_SPEED = 9;
/** Hardpoints may meet the arms this far below the arm top. */
export const CATCH_BAND = 4;

export type CatchOutcome = "none" | "caught" | "tooFast" | "hitArms";

/**
 * Called each step with the hardpoint height before and after the step.
 * The catch happens when the hardpoints first descend to the arm height.
 * `err` is the horizontal distance from the catch point; `armReach` is how far
 * from the catch point the arms (and tower) can still be struck.
 */
export function evaluateCatch(
  prevHard: number,
  hard: number,
  armY: number,
  err: number,
  vy: number,
  armReach = 14,
): CatchOutcome {
  const crossed = prevHard > armY && hard <= armY;
  const inBand = hard <= armY && hard >= armY - CATCH_BAND;
  if (!crossed && !(inBand && prevHard > hard)) return "none";
  if (err <= CATCH_RADIUS) {
    if (vy >= -CATCH_MAX_SPEED) return "caught";
    return crossed ? "tooFast" : "none";
  }
  if (crossed && err < armReach) return "hitArms";
  return "none";
}

// ---- ship touchdown ----

export const PAD_RADIUS = 14;
export const LAND_MAX_SPEED = 7;

export type TouchdownOutcome = "landed" | "tooFast" | "offPad" | "notUpright";

export function evaluateTouchdown(upright: boolean, err: number, vy: number): TouchdownOutcome {
  if (!upright) return "notUpright";
  if (vy < -LAND_MAX_SPEED) return "tooFast";
  if (err > PAD_RADIUS) return "offPad";
  return "landed";
}

// ---- scoring ----

export type Score = { points: number; rating: string };

export function scoreLanding(err: number, radius: number, vy: number, maxSpeed: number, fuelLeft: number, fuelMax: number): Score {
  const precision = 1 - clamp(err / radius, 0, 1);
  const softness = 1 - clamp(Math.abs(vy) / maxSpeed, 0, 1);
  const fuel = clamp(fuelLeft / fuelMax, 0, 1);
  const points = Math.round(500 + precision * 300 + softness * 200 + fuel * 100);
  const rating = points >= 950 ? "PERFECT" : points >= 800 ? "EXCELLENT" : points >= 680 ? "CLEAN" : "SOLID";
  return { points, rating };
}
