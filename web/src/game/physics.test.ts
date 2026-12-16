import { describe, expect, test } from "bun:test";
import {
  BOOSTER,
  CATCH_MAX_SPEED,
  CATCH_RADIUS,
  G,
  burnUrgency,
  evaluateCatch,
  evaluateTouchdown,
  scoreLanding,
  stepFlight,
  stoppingDistance,
  type FlightState,
} from "./physics";

const state = (o: Partial<FlightState> = {}): FlightState => ({
  x: 0, y: 1000, z: 0, vx: 0, vy: 0, vz: 0, throttle: 0, fuel: 10, ...o,
});

describe("stepFlight", () => {
  test("free fall approaches terminal velocity", () => {
    const s = state();
    for (let i = 0; i < 120 * 60; i++) stepFlight(s, { ax: 0, az: 0, burn: false }, BOOSTER, 1 / 120);
    expect(s.vy).toBeCloseTo(-BOOSTER.terminal, 0);
  });

  test("burning spools throttle, burns fuel and decelerates", () => {
    const s = state({ vy: -100 });
    for (let i = 0; i < 120; i++) stepFlight(s, { ax: 0, az: 0, burn: true }, BOOSTER, 1 / 120);
    expect(s.throttle).toBe(1);
    expect(s.fuel).toBeLessThan(10);
    expect(s.vy).toBeGreaterThan(-90);
  });

  test("no thrust once fuel is gone", () => {
    const s = state({ fuel: 0.01, throttle: 1 });
    for (let i = 0; i < 10; i++) stepFlight(s, { ax: 0, az: 0, burn: true }, BOOSTER, 1 / 60);
    expect(s.fuel).toBe(0);
    expect(s.throttle).toBe(0);
  });

  test("lateral input moves the vehicle and damping bounds speed", () => {
    const s = state({ vy: -100 });
    for (let i = 0; i < 60 * 30; i++) stepFlight(s, { ax: 1, az: -1, burn: false }, BOOSTER, 1 / 60);
    expect(s.x).toBeGreaterThan(0);
    expect(s.z).toBeLessThan(0);
    expect(s.vx).toBeLessThanOrEqual((BOOSTER.aero + BOOSTER.gimbal) / BOOSTER.damp + 0.01);
  });

  test("forced throttle overrides input", () => {
    const s = state();
    stepFlight(s, { ax: 0, az: 0, burn: false }, BOOSTER, 1, 0.5);
    expect(s.throttle).toBe(0.5);
  });
});

describe("burn guidance", () => {
  test("stopping distance", () => {
    expect(stoppingDistance(10, 30)).toBe(0);
    expect(stoppingDistance(-100, 30)).toBeCloseTo(10000 / (2 * (30 - G)));
  });
  test("urgency", () => {
    expect(burnUrgency(0, -10, 30)).toBe(1);
    expect(burnUrgency(1e6, -10, 30)).toBeCloseTo(0, 3);
    expect(burnUrgency(1, -100, 30)).toBe(2);
  });
});

describe("evaluateCatch", () => {
  const arm = 100;
  test("nothing above the arms", () => {
    expect(evaluateCatch(120, 115, arm, 0, -5)).toBe("none");
  });
  test("caught when slow and centred", () => {
    expect(evaluateCatch(100.5, 99.8, arm, CATCH_RADIUS - 0.1, -CATCH_MAX_SPEED + 0.1)).toBe("caught");
  });
  test("too fast when centred", () => {
    expect(evaluateCatch(101, 99, arm, 1, -30)).toBe("tooFast");
  });
  test("hits arms when off centre but close", () => {
    expect(evaluateCatch(101, 99, arm, 8, -5)).toBe("hitArms");
  });
  test("misses entirely when far away", () => {
    expect(evaluateCatch(101, 99, arm, 40, -5)).toBe("none");
  });
  test("can still be caught while sinking in the band after crossing", () => {
    expect(evaluateCatch(98, 97.5, arm, 2, -3)).toBe("caught");
  });
  test("not caught below the band", () => {
    expect(evaluateCatch(90, 89, arm, 0, -3)).toBe("none");
  });
});

describe("evaluateTouchdown", () => {
  test("outcomes", () => {
    expect(evaluateTouchdown(false, 0, -1)).toBe("notUpright");
    expect(evaluateTouchdown(true, 0, -20)).toBe("tooFast");
    expect(evaluateTouchdown(true, 50, -2)).toBe("offPad");
    expect(evaluateTouchdown(true, 2, -2)).toBe("landed");
  });
});

describe("scoreLanding", () => {
  test("perfect", () => {
    const s = scoreLanding(0, 5, 0, 9, 10, 10);
    expect(s.points).toBe(1100);
    expect(s.rating).toBe("PERFECT");
  });
  test("edge of tolerance", () => {
    const s = scoreLanding(5, 5, -9, 9, 0, 10);
    expect(s.points).toBe(500);
    expect(s.rating).toBe("SOLID");
  });
  test("clamps out-of-range inputs", () => {
    expect(scoreLanding(-1, 5, 20, 9, 20, 10).points).toBe(900);
  });
});
