// The game: scene, state machine, cinematic cameras, effects, quality scaling.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { Sound } from "./audio";
import { attachKeyboard, burning, input, stick, takeFlip } from "./input";
import { Particles, type Emit } from "./particles";
import * as P from "./physics";
import { loadBest, saveBest, store, type Phase } from "./store";
import { glowTexture, puffTexture } from "./textures";
import { makeBooster, makeShip, type Booster, type Ship } from "./vehicles";
import { ARM_Y, CATCH_POINT, PAD_POINT, TOWER_HEIGHT, buildWorld, type World } from "./world";

type State =
  | "title"
  | "boosterIntro"
  | "booster"
  | "catch"
  | "shipIntro"
  | "ship"
  | "landed"
  | "crash"
  | "result";

export type Telemetry = {
  label: string;
  alt: number;
  vs: number;
  hs: number;
  fuel: number;
  throttle: number;
  radarX: number;
  radarY: number;
  radarRange: number;
  targetRadius: number;
  vsLimit: number;
  err: number;
  prompt: string;
  promptKind: "" | "info" | "warn" | "go";
  slowmo: boolean;
};

const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);
const CAM_DIR = new THREE.Vector3(0.78, 0, 0.62).normalize();
const PHYS_DT = 1 / 120;

const damp = THREE.MathUtils.damp;
const smooth = THREE.MathUtils.smoothstep;

export class Game {
  readonly telemetry: Telemetry = {
    label: "", alt: 0, vs: 0, hs: 0, fuel: 1, throttle: 0, radarX: 0, radarY: 0, radarRange: 40,
    targetRadius: P.CATCH_RADIUS, vsLimit: P.CATCH_MAX_SPEED, err: 0, prompt: "", promptKind: "", slowmo: false,
  };
  readonly sound = new Sound();

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private world: World;
  private booster: Booster;
  private ship: Ship;
  private fire: Particles;
  private smoke: Particles;
  private flash: THREE.PointLight;
  private container: HTMLElement;
  private detachKeys: () => void;

  private state: State = "title";
  private stateT = 0; // game seconds in state
  private stateRT = 0; // real seconds in state
  private time = 0;
  private timeScale = 1;
  private timeScaleTarget = 1;
  private paused = false;
  private last = 0;
  private acc = 0;
  private raf = 0;

  // flight
  private fs: P.FlightState = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, throttle: 0, fuel: 0 };
  private fuelMax = P.BOOSTER_FUEL;
  private cmd = new THREE.Vector2();
  private lean = new THREE.Vector2();
  private flipT = -1; // <0 not started
  private flipDone = false;
  private catchHold = { arm: 0, clanked: false, settleV: 0, settle: 0, drop: 0, dropV: 0 };
  private wind = new THREE.Vector2();
  private warned = false;
  private boomed = false;
  private lastThrottle = 0;
  private crashPos = new THREE.Vector3();
  private crashReason = "";
  private boosterScore = 0;
  private shipScore = 0;
  private result: { err: number; vy: number; fuel: number; points: number; rating: string } | null = null;

  // camera
  private camPos = new THREE.Vector3(200, 80, 250);
  private camLook = new THREE.Vector3(0, 60, 0);
  private camWantPos = new THREE.Vector3();
  private camWantLook = new THREE.Vector3();
  private camK = 3;
  private anchor = new THREE.Vector3();
  private prevAnchor = new THREE.Vector3();
  private wasFlying = false;
  private zoom = 1;
  private zoomTarget = 1;
  private shake = 0;
  private baseFov = 50;
  private distMul = 1;
  private lookDrop = 0.27;
  private right = new THREE.Vector3(1, 0, 0);
  private fwd = new THREE.Vector3(0, 0, -1);

  // quality
  private lowEnd: boolean;
  private dpr: number;
  private frameAvg = 16;
  private qualityT = 0;
  private qualityAge = 0;
  private slowWindows = 0;
  private bloomOn = true;
  autopilot = false;

  constructor(container: HTMLElement) {
    this.container = container;
    this.lowEnd = matchMedia("(pointer: coarse)").matches;
    this.dpr = Math.min(window.devicePixelRatio || 1, this.lowEnd ? 1.75 : 2);
    this.autopilot = new URLSearchParams(location.search).has("autopilot");

    const r = new THREE.WebGLRenderer({ antialias: !this.lowEnd, powerPreference: "high-performance", stencil: false });
    r.setPixelRatio(this.dpr);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.5;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(r.domElement);
    this.renderer = r;

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.8, 40000);
    this.world = buildWorld(this.scene, r, this.lowEnd);

    const glow = glowTexture();
    this.booster = makeBooster(glow);
    this.ship = makeShip(glow);
    this.scene.add(this.booster.group, this.ship.group);
    this.fire = new Particles(this.lowEnd ? 900 : 1500, glow, true);
    this.smoke = new Particles(this.lowEnd ? 700 : 1200, puffTexture(77), false);
    this.scene.add(this.smoke.points, this.fire.points);
    this.flash = new THREE.PointLight(0xffb070, 0, 900, 1.2);
    this.scene.add(this.flash);

    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.5, 1.6);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.detachKeys = attachKeyboard();
    this.resize();
    window.addEventListener("resize", this.resize);
    window.visualViewport?.addEventListener("resize", this.resize);
    document.addEventListener("visibilitychange", this.onVisibility);

    this.enterTitle();
    this.precompile();
    store.set({ screen: "title", best: loadBest() });
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.detachKeys();
    window.removeEventListener("resize", this.resize);
    window.visualViewport?.removeEventListener("resize", this.resize);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // ---------------------------------------------------------------- public API

  start(phase: Phase = "booster"): void {
    this.sound.unlock();
    this.sound.click();
    if (phase === "booster") {
      this.boosterScore = 0;
      this.shipScore = 0;
      this.enterBoosterIntro();
    } else {
      this.shipScore = 0;
      this.enterShipIntro();
    }
  }

  continueToShip(): void {
    this.sound.click();
    this.enterShipIntro();
  }

  toTitle(): void {
    this.sound.click();
    this.enterTitle();
  }

  setMuted(m: boolean): void {
    this.sound.setMuted(m);
    store.set({ muted: m });
  }

  /** Compile every effect shader now so the first burn doesn't stutter. */
  private precompile(): void {
    const hidden: THREE.Object3D[] = [];
    this.scene.traverse((o) => {
      if (!o.visible) {
        hidden.push(o);
        o.visible = true;
      }
    });
    this.renderer.compile(this.scene, this.camera);
    for (const o of hidden) o.visible = false;
  }

  // ---------------------------------------------------------------- states

  private setState(s: State): void {
    this.state = s;
    this.stateT = 0;
    this.stateRT = 0;
  }

  private enterTitle(): void {
    this.setState("title");
    this.timeScaleTarget = 1;
    this.fire.clear();
    this.smoke.clear();
    // booster resting in the arms, ship on its pad: the hero shot
    this.booster.group.visible = true;
    this.booster.group.position.set(CATCH_POINT.x, ARM_Y - P.BOOSTER_HARDPOINT, CATCH_POINT.z);
    this.booster.group.rotation.set(0, 0, 0);
    this.ship.group.visible = true;
    this.ship.group.position.set(PAD_POINT.x, 1 + P.SHIP_HALF + 1.8, PAD_POINT.z);
    this.ship.group.rotation.set(0, 0.6, 0);
    this.ship.plasmaMat.uniforms.uI.value = 0;
    this.setThrottleVisual(this.booster, 0, 0);
    this.setThrottleVisual(this.ship, 0, 0);
    this.world.setArms(1);
    this.world.setArmDrop(0);
    this.world.setGuide(false, "catch");
    this.camK = 1.2;
    store.set({ screen: "title", cinematic: false, banner: null, showControls: false, showFlip: false, result: null });
  }

  private enterBoosterIntro(): void {
    this.setState("boosterIntro");
    this.fire.clear();
    this.smoke.clear();
    this.timeScaleTarget = 1;
    this.world.setArms(0);
    this.world.setArmDrop(0);
    this.ship.group.visible = true;
    this.ship.group.position.set(PAD_POINT.x, -200, PAD_POINT.z); // offstage until its turn
    this.booster.group.visible = true;
    const side = Math.random() < 0.5 ? -1 : 1;
    this.fs = {
      x: CATCH_POINT.x + side * (40 + Math.random() * 25),
      y: 2300,
      z: CATCH_POINT.z - 20 - Math.random() * 30,
      vx: -side * 4, vy: -210, vz: 3, throttle: 0, fuel: P.BOOSTER_FUEL,
    };
    this.fuelMax = P.BOOSTER_FUEL;
    this.boomed = false;
    this.warned = false;
    this.lean.set(0, 0);
    this.catchHold = { arm: 0, clanked: false, settleV: 0, settle: 0, drop: 0, dropV: 0 };
    this.camPos.set(this.fs.x + Math.cos(2.2) * 95, this.fs.y - 55, this.fs.z + Math.sin(2.2) * 95);
    this.camLook.set(this.fs.x, this.fs.y + 6, this.fs.z);
    this.prevAnchor.set(this.fs.x, this.fs.y, this.fs.z);
    this.wasFlying = true;
    this.zoom = this.zoomTarget = 0.75;
    this.camK = 4;
    store.set({
      screen: "playing", phase: "booster", cinematic: true, showControls: false, showFlip: false, result: null,
      banner: { title: "SUPER HEAVY", sub: "Return to launch site · catch it with the tower", key: Date.now() },
    });
    this.sound.whoosh();
  }

  private enterBooster(): void {
    this.setState("booster");
    this.world.setGuide(true, "catch");
    this.zoomTarget = 1;
    this.camK = 2.2;
    store.set({ cinematic: false, showControls: true, banner: null });
  }

  private enterCatch(): void {
    this.setState("catch");
    const err = this.horizErr(CATCH_POINT);
    const sc = P.scoreLanding(err, P.CATCH_RADIUS, this.fs.vy, P.CATCH_MAX_SPEED, this.fs.fuel, this.fuelMax);
    this.result = { err, vy: this.fs.vy, fuel: this.fs.fuel, points: sc.points, rating: sc.rating };
    this.boosterScore = sc.points;
    this.timeScaleTarget = 0.12;
    this.timeScale = 0.35;
    this.world.setGuide(false, "catch");
    this.zoomTarget = 0.8;
    this.camK = 9;
    store.set({ cinematic: true, showControls: false, banner: { title: `${sc.rating} CATCH`, sub: "Mechazilla has the booster", key: Date.now() } });
  }

  private enterShipIntro(): void {
    this.setState("shipIntro");
    this.fire.clear();
    this.smoke.clear();
    this.timeScaleTarget = 1;
    this.timeScale = 1;
    // keep the caught booster in the arms
    this.booster.group.visible = true;
    this.booster.group.position.set(CATCH_POINT.x, ARM_Y - P.BOOSTER_HARDPOINT, CATCH_POINT.z);
    this.booster.group.rotation.set(0, 0, 0);
    this.setThrottleVisual(this.booster, 0, 0);
    this.world.setArms(1);
    this.world.setArmDrop(0);
    this.ship.group.visible = true;
    this.fs = {
      x: PAD_POINT.x + 70 + Math.random() * 30,
      y: 1450,
      z: PAD_POINT.z - 60 - Math.random() * 30,
      vx: -6, vy: -P.SHIP_BELLY.terminal, vz: 4, throttle: 0, fuel: P.SHIP_FUEL,
    };
    this.fuelMax = P.SHIP_FUEL;
    this.flipT = -1;
    this.flipDone = false;
    this.warned = false;
    this.lean.set(0, 0);
    this.camPos.set(this.fs.x + Math.cos(0.4) * 115 * this.distMul, this.fs.y - 30, this.fs.z + Math.sin(0.4) * 115 * this.distMul);
    this.camLook.set(this.fs.x, this.fs.y, this.fs.z);
    this.prevAnchor.set(this.fs.x, this.fs.y, this.fs.z);
    this.wasFlying = true;
    this.zoom = this.zoomTarget = 0.8;
    this.camK = 4;
    store.set({
      screen: "playing", phase: "ship", cinematic: true, showControls: false, showFlip: false, result: null,
      banner: { title: "STARSHIP", sub: "Belly-flop · flip · land on the pad", key: Date.now() },
    });
    this.sound.whoosh();
  }

  private enterShip(): void {
    this.setState("ship");
    this.world.setGuide(true, "pad");
    this.zoomTarget = 1;
    this.camK = 2.2;
    store.set({ cinematic: false, showControls: true, showFlip: true, banner: null });
  }

  private enterLanded(err: number): void {
    this.setState("landed");
    const sc = P.scoreLanding(err, P.PAD_RADIUS, this.fs.vy, P.LAND_MAX_SPEED, this.fs.fuel, this.fuelMax);
    this.result = { err, vy: this.fs.vy, fuel: this.fs.fuel, points: sc.points, rating: sc.rating };
    this.shipScore = sc.points;
    this.fs.vy = 0;
    this.fs.vx = this.fs.vz = 0;
    this.timeScale = 0.3;
    this.timeScaleTarget = 0.3;
    this.world.setGuide(false, "pad");
    this.sound.touchdown();
    this.shake = 0.6;
    this.camK = 6;
    // touchdown dust ring
    for (let i = 0; i < 90; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 25 + Math.random() * 35;
      this.smoke.emit({
        x: this.fs.x + Math.cos(a) * 6, y: 2, z: this.fs.z + Math.sin(a) * 6,
        vx: Math.cos(a) * sp, vy: 2 + Math.random() * 6, vz: Math.sin(a) * sp,
        life: 4 + Math.random() * 3, size0: 10, size1: 55, r: 0.85, g: 0.75, b: 0.62, alpha: 0.55, drag: 1.1, lift: 1.5,
      });
    }
    store.set({ cinematic: true, showControls: false, showFlip: false, banner: { title: `${sc.rating} LANDING`, sub: "Starship is home", key: Date.now() } });
  }

  private enterCrash(reason: string): void {
    const vehicle = this.state === "booster" || this.state === "catch" ? this.booster : this.ship;
    this.setState("crash");
    this.crashReason = reason;
    this.crashPos.copy(vehicle.group.position);
    this.crashPos.y = Math.max(this.crashPos.y - 10, 4);
    vehicle.group.visible = false;
    this.setThrottleVisual(vehicle, 0, 0);
    this.timeScale = 0.25;
    this.timeScaleTarget = 0.25;
    this.shake = 1.4;
    this.sound.explosion();
    this.flash.position.copy(this.crashPos);
    this.flash.intensity = 4e5;
    this.world.setGuide(false, "pad");
    const c = this.crashPos;
    for (let i = 0; i < 220; i++) {
      const d = tmpV.randomDirection();
      const sp = 20 + Math.random() * 70;
      this.fire.emit({
        x: c.x + d.x * 4, y: c.y + d.y * 8, z: c.z + d.z * 4,
        vx: d.x * sp, vy: Math.abs(d.y) * sp * 0.8 + 10, vz: d.z * sp,
        life: 0.8 + Math.random() * 1.6, size0: 14, size1: 40,
        r: 1, g: 0.75, b: 0.35, r1: 0.6, g1: 0.12, b1: 0.02, alpha: 1, drag: 1.8, lift: 6,
      });
    }
    for (let i = 0; i < 80; i++) {
      const d = tmpV.randomDirection();
      const sp = 60 + Math.random() * 80;
      this.fire.emit({
        x: c.x, y: c.y, z: c.z, vx: d.x * sp, vy: Math.abs(d.y) * sp + 20, vz: d.z * sp,
        life: 1.5 + Math.random(), size0: 2.5, size1: 1, r: 1, g: 0.85, b: 0.5, alpha: 1, drag: 0.6, lift: -30,
      });
    }
    for (let i = 0; i < 120; i++) {
      const d = tmpV.randomDirection();
      const sp = 10 + Math.random() * 35;
      this.smoke.emit({
        x: c.x + d.x * 6, y: c.y + Math.abs(d.y) * 10, z: c.z + d.z * 6,
        vx: d.x * sp, vy: Math.abs(d.y) * sp * 0.6 + 6, vz: d.z * sp,
        life: 6 + Math.random() * 5, size0: 20, size1: 90, r: 0.18, g: 0.15, b: 0.13, r1: 0.35, g1: 0.32, b1: 0.3,
        alpha: 0.75, drag: 0.9, lift: 4,
      });
    }
    store.set({ cinematic: true, showControls: false, showFlip: false, banner: { title: "RAPID UNSCHEDULED DISASSEMBLY", sub: reason, key: Date.now() } });
  }

  private showResult(success: boolean): void {
    const phase: Phase = this.state === "crash" ? (store.get().phase) : this.state === "catch" ? "booster" : "ship";
    this.setState("result");
    this.timeScaleTarget = 1;
    const r = this.result;
    const total = this.boosterScore + this.shipScore;
    let newBest = false;
    if (success && phase === "ship") {
      const best = loadBest();
      if (total > best) {
        saveBest(total);
        newBest = true;
        store.set({ best: total });
      }
    }
    const stats = success && r
      ? [
          { label: phase === "booster" ? "Off centre" : "Off pad centre", value: `${r.err.toFixed(1)} m` },
          { label: "Touchdown speed", value: `${Math.abs(r.vy).toFixed(1)} m/s` },
          { label: "Fuel left", value: `${Math.round((r.fuel / this.fuelMax) * 100)}%` },
        ]
      : [];
    if (success) this.sound.triumph();
    else this.sound.failure();
    store.set({
      screen: "result",
      cinematic: false,
      banner: null,
      result: {
        phase,
        success,
        title: success ? (phase === "booster" ? `${r?.rating} CATCH` : `${r?.rating} LANDING`) : "MISSION LOST",
        detail: success
          ? phase === "booster"
            ? "The tower caught Super Heavy. Now bring the ship home."
            : "Both stages recovered. Full and rapid reuse."
          : this.crashReason,
        points: success ? (r?.points ?? 0) : 0,
        stats,
        total,
        newBest,
      },
    });
  }

  // ---------------------------------------------------------------- loop

  private frame = (now: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    let rdt = (now - this.last) / 1000;
    this.last = now;
    if (this.paused) return;
    rdt = Math.min(rdt, 0.1);
    this.adaptQuality(rdt);
    rdt = Math.min(rdt, 0.05);

    this.timeScale = damp(this.timeScale, this.timeScaleTarget, 3, rdt);
    const dt = rdt * this.timeScale;
    this.time += dt;
    this.stateT += dt;
    this.stateRT += rdt;

    this.acc += dt;
    let steps = 0;
    while (this.acc >= PHYS_DT && steps < 12) {
      this.physics(PHYS_DT);
      this.acc -= PHYS_DT;
      steps++;
    }
    if (steps === 12) this.acc = 0;

    this.updateState(dt, rdt);
    this.updateVisuals(dt, rdt);
    this.updateCamera(rdt);
    this.fire.update(dt);
    this.smoke.update(dt);
    this.world.update(this.time, dt, this.activePos(), this.camPos);

    const throttle = this.activeVehicleVisible() ? this.fs.throttle : 0;
    const prox = THREE.MathUtils.clamp(1 - this.camPos.distanceTo(this.activePos()) / 900, 0, 1);
    const music = this.state === "catch" || this.state === "landed" || this.state === "result" ? 1 : this.state === "title" ? 0.4 : 0.2;
    this.sound.update(rdt, throttle, Math.abs(this.fs.vy) * (this.isFlying() ? 1 : 0), this.timeScale, music, prox);

    if (this.bloomOn) this.composer.render(rdt);
    else this.renderer.render(this.scene, this.camera);
  };

  private isFlying(): boolean {
    return this.state === "booster" || this.state === "ship" || this.state === "boosterIntro" || this.state === "shipIntro";
  }

  private activeVehicleVisible(): boolean {
    return this.state !== "title" && this.state !== "crash" && this.state !== "result";
  }

  private activePos(): THREE.Vector3 {
    return tmpV2.set(this.fs.x, this.fs.y, this.fs.z);
  }

  private horizErr(target: THREE.Vector3): number {
    return Math.hypot(this.fs.x - target.x, this.fs.z - target.z);
  }

  /** Stick (screen space) → world lateral command, using the camera's heading. */
  private worldCommand(): { ax: number; az: number } {
    if (this.autopilot) return this.autoSteer();
    const s = stick();
    return {
      ax: this.right.x * s.x + this.fwd.x * s.y,
      az: this.right.z * s.x + this.fwd.z * s.y,
    };
  }

  private autoSteer(): { ax: number; az: number } {
    const t = this.state === "ship" || this.state === "shipIntro" ? PAD_POINT : CATCH_POINT;
    const ax = THREE.MathUtils.clamp((t.x - this.fs.x) * 0.3 - this.fs.vx * 0.9, -1, 1);
    const az = THREE.MathUtils.clamp((t.z - this.fs.z) * 0.3 - this.fs.vz * 0.9, -1, 1);
    return { ax, az };
  }

  private autoBurn(heightLeft: number, thrust: number): boolean {
    const u = P.burnUrgency(heightLeft, this.fs.vy, thrust);
    return u > 0.92 || (heightLeft < 25 && this.fs.vy < -4);
  }

  private physics(dt: number): void {
    const s = this.state;
    if (s === "boosterIntro" || s === "booster") {
      const control = s === "booster";
      const c = control ? this.worldCommand() : { ax: 0, az: 0 };
      this.cmd.set(c.ax, c.az);
      const hardPrev = this.fs.y + P.BOOSTER_HARDPOINT;
      const burn = control && (this.autopilot ? this.autoBurn(hardPrev - ARM_Y, P.BOOSTER.thrust) : burning());
      P.stepFlight(this.fs, { ax: c.ax, az: c.az, burn }, P.BOOSTER, dt);
      this.fs.vx += this.wind.x * dt;
      this.fs.vz += this.wind.y * dt;
      if (!control) return;
      const hard = this.fs.y + P.BOOSTER_HARDPOINT;
      const err = this.horizErr(CATCH_POINT);
      const out = P.evaluateCatch(hardPrev, hard, ARM_Y, err, this.fs.vy);
      if (out === "caught") return this.enterCatch();
      if (out === "tooFast") return this.enterCrash(`Hit the chopsticks at ${Math.abs(this.fs.vy).toFixed(0)} m/s. Burn earlier to slow below ${P.CATCH_MAX_SPEED} m/s.`);
      if (out === "hitArms") return this.enterCrash(`Clipped the arms ${err.toFixed(1)} m off centre. Line up inside the ring.`);
      // tower
      const dx = Math.max(Math.abs(this.fs.x) - 5, 0);
      const dz = Math.max(Math.abs(this.fs.z) - 5, 0);
      if (Math.hypot(dx, dz) < 4.6 && this.fs.y - P.BOOSTER_HALF < TOWER_HEIGHT) return this.enterCrash("Flew into the tower.");
      // ground / launch mount
      const olm = Math.hypot(this.fs.x - CATCH_POINT.x, this.fs.z - CATCH_POINT.z) < 13 ? 22 : 0;
      if (this.fs.y - P.BOOSTER_HALF - 4 <= olm) return this.enterCrash(err < 14 ? "Dropped past the arms onto the launch mount." : "Missed the tower and hit the ground.");
    } else if (s === "shipIntro" || s === "ship") {
      const control = s === "ship";
      const c = control ? this.worldCommand() : { ax: 0, az: 0 };
      this.cmd.set(c.ax, c.az);
      let params = P.SHIP_BELLY;
      let forced: number | undefined;
      if (this.flipT >= 0 && !this.flipDone) {
        const k = Math.min(1, this.flipT / P.FLIP_SECONDS);
        params = { ...P.SHIP_UPRIGHT, terminal: THREE.MathUtils.lerp(P.SHIP_BELLY.terminal, P.SHIP_UPRIGHT.terminal, k), thrustAxis: Math.sin((k * Math.PI) / 2) };
        forced = this.fs.fuel > 0 ? 0.9 : 0;
      } else if (this.flipDone) {
        params = P.SHIP_UPRIGHT;
      }
      const base = this.fs.y - (this.flipDone ? P.SHIP_HALF : 5);
      const burn = control && this.flipDone && (this.autopilot ? this.autoBurn(base - 1, P.SHIP_UPRIGHT.thrust) : burning());
      P.stepFlight(this.fs, { ax: c.ax, az: c.az, burn }, params, dt, forced);
      this.fs.vx += this.wind.x * dt * 0.6;
      this.fs.vz += this.wind.y * dt * 0.6;
      if (!control) return;
      const err = this.horizErr(PAD_POINT);
      const onPad = err < 22;
      const groundY = onPad ? 1 : 0;
      if (!this.flipDone) {
        if (this.fs.y - 5 <= groundY + 2) return this.enterCrash(this.flipT >= 0 ? "The flip started too late." : "Never flipped. Tap FLIP at about 500 m.");
      } else if (this.fs.y - P.SHIP_HALF - 2 <= groundY) {
        const out = P.evaluateTouchdown(true, err, this.fs.vy);
        if (out === "landed") return this.enterLanded(err);
        if (out === "tooFast") return this.enterCrash(`Touched down at ${Math.abs(this.fs.vy).toFixed(0)} m/s. Hold BURN longer to get under ${P.LAND_MAX_SPEED} m/s.`);
        return this.enterCrash(`Landed ${err.toFixed(0)} m from the pad centre. Steer into the ring.`);
      }
      // the tower is in the way for some approaches
      const dx = Math.max(Math.abs(this.fs.x) - 5, 0);
      const dz = Math.max(Math.abs(this.fs.z) - 5, 0);
      if (Math.hypot(dx, dz) < 6 && this.fs.y - 20 < TOWER_HEIGHT) return this.enterCrash("Flew into the tower.");
    }
  }

  private updateState(dt: number, rdt: number): void {
    const t = this.telemetry;
    t.prompt = "";
    t.promptKind = "";
    t.slowmo = this.timeScale < 0.8;
    // slowly varying gusts
    this.wind.set(Math.sin(this.time * 0.31) * 0.7 + Math.sin(this.time * 0.97) * 0.3, Math.cos(this.time * 0.23) * 0.6);

    switch (this.state) {
      case "title":
        break;
      case "boosterIntro": {
        if (!this.boomed && this.stateT > 1.1) {
          this.boomed = true;
          this.sound.sonicBoom();
          this.shake = 1.1;
          this.zoom *= 0.92;
          // vapour flash around the booster
          for (let i = 0; i < 60; i++) {
            const d = tmpV.randomDirection();
            this.smoke.emit({
              x: this.fs.x + d.x * 8, y: this.fs.y + 20 + d.y * 20, z: this.fs.z + d.z * 8,
              vx: d.x * 30 + this.fs.vx, vy: this.fs.vy * 0.6, vz: d.z * 30 + this.fs.vz,
              life: 1.4, size0: 10, size1: 40, r: 1, g: 0.95, b: 0.9, alpha: 0.6, drag: 2,
            });
          }
        }
        if (this.stateT > 4.6) this.enterBooster();
        break;
      }
      case "booster": {
        const f = this.fs;
        const hard = f.y + P.BOOSTER_HARDPOINT;
        const h = hard - ARM_Y;
        this.fillTelemetry("SUPER HEAVY", h, CATCH_POINT, P.CATCH_RADIUS, P.CATCH_MAX_SPEED);
        const u = P.burnUrgency(h, f.vy, f.fuel > 0 ? P.BOOSTER.thrust : P.G + 0.01);
        if (f.fuel <= 0) this.prompt("OUT OF FUEL", "warn");
        else if (f.throttle < 0.3 && u > 0.78 && f.vy < -P.CATCH_MAX_SPEED) {
          this.prompt("HOLD BURN", "warn");
          if (!this.warned) {
            this.warned = true;
            this.sound.warn();
          }
        } else if (h < 60 && t.err > P.CATCH_RADIUS) this.prompt("LINE UP WITH THE RING", "info");
        else if (h < 40 && f.vy < -P.CATCH_MAX_SPEED) this.prompt("SLOW DOWN", "warn");
        else if (h < 40) this.prompt("EASE IN…", "go");
        else if (this.stateT < 4) this.prompt("STEER TO THE TOWER", "info");
        if (this.fs.throttle > 0.2 && this.lastThrottle <= 0.2) this.sound.ignition();
        break;
      }
      case "catch": {
        const ch = this.catchHold;
        const f = this.fs;
        // glide into the arms
        f.x = damp(f.x, CATCH_POINT.x, 6, dt);
        f.z = damp(f.z, CATCH_POINT.z, 6, dt);
        f.throttle = Math.max(0, f.throttle - dt * 2);
        ch.arm = Math.min(1, ch.arm + dt / 0.45);
        this.world.setArms(ch.arm);
        const rest = ARM_Y - P.BOOSTER_HARDPOINT;
        if (ch.arm >= 1 && !ch.clanked) {
          ch.clanked = true;
          this.sound.clank();
          this.shake = 0.5;
          ch.dropV = Math.min(-f.vy, 9) * 0.6;
          this.emitSparks();
        }
        if (!ch.clanked) {
          f.y += f.vy * dt;
          f.y = Math.max(f.y, rest);
        } else {
          // spring settle (booster + carriage)
          const k = 60, c = 7;
          const a = -k * ch.drop - c * ch.dropV;
          ch.dropV += a * dt;
          ch.drop += ch.dropV * dt;
          f.y = rest - ch.drop * 0.6;
          this.world.setArmDrop(ch.drop * 0.6);
          f.vy = 0;
          if (Math.random() < dt * 25) this.emitSteam();
        }
        if (this.stateRT > 2.6) this.timeScaleTarget = 1;
        if (this.stateRT > 6.2) this.showResult(true);
        break;
      }
      case "shipIntro": {
        const k = Math.min(1, this.stateT / 4.2);
        this.ship.plasmaMat.uniforms.uI.value = 1 - k;
        if (this.stateT > 4.6) this.enterShip();
        break;
      }
      case "ship": {
        const f = this.fs;
        const h = f.y - (this.flipDone ? P.SHIP_HALF : 5) - 1;
        this.fillTelemetry("STARSHIP", h, PAD_POINT, P.PAD_RADIUS, P.LAND_MAX_SPEED);
        this.ship.plasmaMat.uniforms.uI.value = 0;
        if (this.flipT < 0) {
          if (takeFlip() || (this.autopilot && h < 520)) this.startFlip();
          else if (h < 300) this.prompt("FLIP NOW!", "warn");
          else if (h < 700) this.prompt("FLIP", "go");
          else this.prompt("STEER OVER THE PAD", "info");
          if (h < 700 && !this.warned) {
            this.warned = true;
            this.sound.warn();
          }
        } else if (!this.flipDone) {
          this.flipT += dt;
          this.prompt("FLIPPING…", "info");
          if (this.flipT >= P.FLIP_SECONDS) {
            this.flipDone = true;
            this.timeScaleTarget = 1;
            store.set({ showFlip: false });
          }
        } else {
          takeFlip();
          const u = P.burnUrgency(h, f.vy, f.fuel > 0 ? P.SHIP_UPRIGHT.thrust : P.G + 0.01);
          if (f.fuel <= 0) this.prompt("OUT OF FUEL", "warn");
          else if (f.throttle < 0.3 && u > 0.75 && f.vy < -P.LAND_MAX_SPEED) this.prompt("HOLD BURN", "warn");
          else if (t.err > P.PAD_RADIUS && h < 150) this.prompt("STEER INTO THE RING", "info");
          else if (h < 40 && f.vy < -P.LAND_MAX_SPEED) this.prompt("SLOW DOWN", "warn");
          else if (h < 40) this.prompt("EASE IN…", "go");
        }
        if (this.fs.throttle > 0.2 && this.lastThrottle <= 0.2) this.sound.ignition();
        break;
      }
      case "landed": {
        this.fs.throttle = Math.max(0, this.fs.throttle - dt * 1.5);
        if (Math.random() < dt * 12) this.emitSteam();
        if (this.stateRT > 1.6) this.timeScaleTarget = 1;
        if (this.stateRT > 5.5) this.showResult(true);
        break;
      }
      case "crash": {
        this.flash.intensity *= Math.exp(-rdt * 5);
        if (this.stateRT > 1.5) this.timeScaleTarget = 1;
        if (this.stateRT < 2 && Math.random() < dt * 40) {
          const c = this.crashPos;
          this.smoke.emit({
            x: c.x + (Math.random() - 0.5) * 20, y: c.y + Math.random() * 10, z: c.z + (Math.random() - 0.5) * 20,
            vx: (Math.random() - 0.5) * 10, vy: 8 + Math.random() * 8, vz: (Math.random() - 0.5) * 10,
            life: 8, size0: 30, size1: 110, r: 0.15, g: 0.13, b: 0.12, r1: 0.4, g1: 0.37, b1: 0.35, alpha: 0.6, drag: 0.4, lift: 3,
          });
        }
        if (this.stateRT > 4.5) {
          this.flash.intensity = 0;
          this.showResult(false);
        }
        break;
      }
      case "result":
        break;
    }
    this.lastThrottle = this.fs.throttle;
  }

  private startFlip(): void {
    this.flipT = 0;
    this.timeScaleTarget = 0.55;
    this.shake = 0.35;
    this.sound.ignition();
    this.zoomTarget = 0.9;
  }

  private prompt(text: string, kind: Telemetry["promptKind"]): void {
    this.telemetry.prompt = text;
    this.telemetry.promptKind = kind;
  }

  private fillTelemetry(label: string, h: number, target: THREE.Vector3, radius: number, vsLimit: number): void {
    const t = this.telemetry;
    const f = this.fs;
    t.label = label;
    t.alt = h;
    t.vs = f.vy;
    t.hs = Math.hypot(f.vx, f.vz);
    t.fuel = f.fuel / this.fuelMax;
    t.throttle = f.throttle;
    const rx = f.x - target.x, rz = f.z - target.z;
    t.err = Math.hypot(rx, rz);
    t.radarX = rx * this.right.x + rz * this.right.z;
    t.radarY = rx * this.fwd.x + rz * this.fwd.z;
    t.radarRange = t.err > 60 ? 160 : t.err > 20 ? 60 : 24;
    t.targetRadius = radius;
    t.vsLimit = vsLimit;
  }

  // ---------------------------------------------------------------- visuals

  private setThrottleVisual(v: Booster | Ship, throttle: number, time: number): void {
    v.plume.set(throttle, 1, time);
    v.light.intensity = throttle * 9000;
    v.glow.visible = throttle > 0.02;
    v.glow.material.opacity = Math.min(1, throttle * 1.3);
    v.bellMat.emissiveIntensity = Math.max(v.bellMat.emissiveIntensity * 0.995, throttle * 0.9);
  }

  private updateVisuals(dt: number, rdt: number): void {
    const f = this.fs;
    const s = this.state;
    // lean toward the lateral command
    this.lean.x = damp(this.lean.x, this.cmd.x, 3, dt);
    this.lean.y = damp(this.lean.y, this.cmd.y, 3, dt);

    if (s === "boosterIntro" || s === "booster" || s === "catch") {
      const b = this.booster;
      b.group.position.set(f.x, f.y, f.z);
      const lean = s === "catch" ? 0 : 0.07;
      b.group.rotation.set(this.lean.y * lean, 0, -this.lean.x * lean);
      b.fins.forEach((fin, i) => {
        fin.rotation.x = (i % 2 ? this.lean.x : this.lean.y) * 0.4 * (i < 2 ? 1 : -1);
      });
      this.setThrottleVisual(b, f.throttle, this.time);
      if (s !== "catch" || !this.catchHold.clanked) this.emitExhaust(b.group, P.BOOSTER_HALF + 4, f.throttle, dt, 1);
      if (s === "boosterIntro" && Math.random() < dt * 30) {
        // condensation streaming off the grid fins
        this.smoke.emit({
          x: f.x + (Math.random() - 0.5) * 12, y: f.y + 28 + Math.random() * 6, z: f.z + (Math.random() - 0.5) * 12,
          vx: f.vx, vy: f.vy * 0.85, vz: f.vz, life: 0.7, size0: 3, size1: 10, r: 1, g: 0.96, b: 0.92, alpha: 0.3, drag: 3,
        });
      }
    }
    if (s === "shipIntro" || s === "ship" || s === "landed") {
      const sh = this.ship;
      sh.group.position.set(f.x, f.y, f.z);
      let pitch = -Math.PI / 2;
      if (this.flipDone || s === "landed") pitch = 0;
      else if (this.flipT >= 0) {
        const k = Math.min(1, this.flipT / P.FLIP_SECONDS);
        // ease with a small overshoot, like the real flip
        const e = 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2);
        pitch = -Math.PI / 2 * (1 - e);
      }
      const yaw = (3 * Math.PI) / 4;
      const upright = pitch > -0.3;
      tmpQ.setFromEuler(new THREE.Euler(pitch + (upright ? this.lean.y * 0.06 : 0), yaw, upright ? -this.lean.x * 0.06 : 0, "YXZ"));
      sh.group.quaternion.copy(tmpQ);
      // flaps: in belly-flop they steer; when upright they fold
      const belly = 1 - smooth(pitch, -1.2, -0.2);
      const fl = THREE.MathUtils.clamp(this.lean.x, -1, 1);
      const fz = THREE.MathUtils.clamp(this.lean.y, -1, 1);
      const fold = (1 - belly) * 0.9;
      sh.aftFlaps[0].rotation.y = (-0.15 + fl * 0.25 + fz * 0.2) * belly - fold;
      sh.aftFlaps[1].rotation.y = (0.15 + fl * 0.25 - fz * 0.2) * belly + fold;
      sh.fwdFlaps[0].rotation.y = (-0.2 - fl * 0.3 - fz * 0.25) * belly - fold;
      sh.fwdFlaps[1].rotation.y = (0.2 - fl * 0.3 + fz * 0.25) * belly + fold;
      sh.plasmaMat.uniforms.uTime.value = this.time;
      sh.plasma.visible = sh.plasmaMat.uniforms.uI.value > 0.01;
      this.setThrottleVisual(sh, f.throttle, this.time);
      this.emitExhaust(sh.group, P.SHIP_HALF + 2, f.throttle, dt, 0.7);
      if (s === "shipIntro" && Math.random() < dt * 40) {
        // plasma sparks peeling off
        sh.group.getWorldPosition(tmpV);
        this.fire.emit({
          x: tmpV.x + (Math.random() - 0.5) * 30, y: tmpV.y - 4, z: tmpV.z + (Math.random() - 0.5) * 30,
          vx: f.vx, vy: f.vy * 0.7 + 20, vz: f.vz, life: 0.7, size0: 3, size1: 6,
          r: 1, g: 0.5, b: 0.25, alpha: 0.8 * this.ship.plasmaMat.uniforms.uI.value, drag: 1,
        });
      }
    }
    // shake decays in real time so slow-mo doesn't freeze it
    this.shake = Math.max(0, this.shake - rdt * 1.2);
    // engine shake when burning near the camera
    if (this.isFlying()) this.shake = Math.max(this.shake, f.throttle * 0.12);
  }

  private emitExhaust(group: THREE.Object3D, nozzleOffset: number, throttle: number, dt: number, scale: number): void {
    if (throttle < 0.03) return;
    const dir = tmpV.set(0, -1, 0).applyQuaternion(group.quaternion);
    const nx = group.position.x + dir.x * nozzleOffset;
    const ny = group.position.y + dir.y * nozzleOffset;
    const nz = group.position.z + dir.z * nozzleOffset;
    const f = this.fs;
    const rate = 70 * throttle * scale;
    let n = rate * dt + Math.random();
    while (n-- >= 1) {
      const sp = 90 + Math.random() * 60;
      this.fire.emit({
        x: nx + (Math.random() - 0.5) * 4 * scale, y: ny, z: nz + (Math.random() - 0.5) * 4 * scale,
        vx: f.vx + dir.x * sp + (Math.random() - 0.5) * 10, vy: f.vy + dir.y * sp, vz: f.vz + dir.z * sp + (Math.random() - 0.5) * 10,
        life: 0.35 + Math.random() * 0.25, size0: 9 * scale, size1: 22 * scale,
        r: 1, g: 0.62, b: 0.32, r1: 0.5, g1: 0.12, b1: 0.04, alpha: 0.55, drag: 2.5,
      });
    }
    // smoke trail
    let m = 22 * throttle * dt + Math.random();
    while (m-- >= 1) {
      const sp = 45 + Math.random() * 30;
      this.smoke.emit({
        x: nx + dir.x * 40 * scale, y: ny + dir.y * 40 * scale, z: nz + dir.z * 40 * scale,
        vx: f.vx * 0.3 + dir.x * sp + (Math.random() - 0.5) * 12, vy: f.vy * 0.3 + dir.y * sp, vz: f.vz * 0.3 + dir.z * sp + (Math.random() - 0.5) * 12,
        life: 3 + Math.random() * 2, size0: 14 * scale, size1: 50 * scale,
        r: 0.62, g: 0.52, b: 0.46, r1: 0.72, g1: 0.66, b1: 0.62, alpha: 0.28, drag: 1.2, lift: 2,
      });
    }
    // ground interaction: dust and steam blasting outward
    const groundH = ny - 0;
    if (groundH < 150 && dir.y < -0.5) {
      const k = (1 - groundH / 150) * throttle;
      let g = 70 * k * dt + Math.random() * k;
      while (g-- >= 1) {
        const a = Math.random() * Math.PI * 2;
        const sp = 30 + Math.random() * 50 * k;
        const e: Emit = {
          x: nx + Math.cos(a) * 4, y: 1.5, z: nz + Math.sin(a) * 4,
          vx: Math.cos(a) * sp, vy: 3 + Math.random() * 8, vz: Math.sin(a) * sp,
          life: 3 + Math.random() * 3, size0: 10, size1: 60, r: 0.82, g: 0.72, b: 0.58, alpha: 0.5 * Math.min(1, k * 1.5), drag: 1.1, lift: 2.5,
        };
        this.smoke.emit(e);
      }
    }
  }

  private emitSparks(): void {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 70; i++) {
        const sp = 15 + Math.random() * 30;
        this.fire.emit({
          x: CATCH_POINT.x + side * 5, y: ARM_Y + 0.5, z: CATCH_POINT.z + (Math.random() - 0.5) * 3,
          vx: side * sp * Math.random() + (Math.random() - 0.5) * 10, vy: Math.random() * 25, vz: (Math.random() - 0.5) * 25,
          life: 0.8 + Math.random() * 0.9, size0: 1.6, size1: 0.6, r: 1, g: 0.85, b: 0.45, alpha: 1, drag: 0.8, lift: -25,
        });
      }
    }
  }

  private emitSteam(): void {
    const top = this.state === "landed";
    const x = this.fs.x + (Math.random() - 0.5) * 8;
    const y = top ? this.fs.y + 10 + Math.random() * 10 : this.fs.y - 25 + Math.random() * 40;
    const z = this.fs.z + (Math.random() - 0.5) * 8;
    this.smoke.emit({
      x, y, z, vx: (Math.random() - 0.5) * 8, vy: 4 + Math.random() * 4, vz: (Math.random() - 0.5) * 8,
      life: 3, size0: 6, size1: 30, r: 0.95, g: 0.95, b: 0.97, alpha: 0.4, drag: 0.8, lift: 3,
    });
  }

  // ---------------------------------------------------------------- camera

  private updateCamera(rdt: number): void {
    const f = this.fs;
    const B = tmpV.set(f.x, f.y, f.z);
    const want = this.camWantPos;
    const look = this.camWantLook;
    const st = this.state;
    const t = this.stateRT;

    if (st === "title" || st === "result") {
      const a = this.time * 0.045 + 0.6;
      const r = 230 * this.distMul;
      want.set(Math.cos(a) * r - 40, 55 + Math.sin(this.time * 0.07) * 20, Math.sin(a) * r + 60);
      look.set(-50, 55, 40);
      this.zoomTarget = 1;
      this.camK = 0.8;
    } else if (st === "boosterIntro") {
      // close orbit below the falling booster, sky behind it; then ease out to the chase
      const a = 2.2 + this.stateT * 0.18;
      want.set(B.x + Math.cos(a) * 95, B.y - 55, B.z + Math.sin(a) * 95);
      look.copy(B);
      look.y += 6;
      const k = smooth(this.stateT, 3.0, 4.6);
      const dist = (85 + 1600 * 0.06) * this.distMul;
      tmpV2.copy(B).addScaledVector(CAM_DIR, dist);
      tmpV2.y += dist * 0.18;
      want.lerp(tmpV2, k);
      look.lerp(tmpV2.copy(B).setY(B.y - dist * 0.35), k);
      this.zoomTarget = THREE.MathUtils.lerp(0.75, 1, k);
    } else if (st === "booster") {
      const h = Math.max(0, f.y + P.BOOSTER_HARDPOINT - ARM_Y);
      const dist = (85 + Math.min(h, 1600) * 0.06) * this.distMul;
      want.copy(B).addScaledVector(CAM_DIR, dist);
      want.y += dist * 0.18;
      look.copy(B);
      look.y -= dist * this.lookDrop;
      // near the tower: frame booster and arms together
      const near = (1 - smooth(h, 50, 260));
      tmpV2.copy(CATCH_POINT).addScaledVector(CAM_DIR, 105 * this.distMul);
      tmpV2.y = CATCH_POINT.y + 20;
      want.lerp(tmpV2, near * 0.85);
      look.lerp(tmpV2.set((B.x + CATCH_POINT.x) / 2, (B.y + CATCH_POINT.y) / 2 + 14, (B.z + CATCH_POINT.z) / 2), near);
    } else if (st === "catch") {
      // close shot on the arms, then pull out to the hero frame
      const out = smooth(t, 2.4, 6);
      tmpV2.set(62, -14, 34).multiplyScalar(this.distMul);
      want.copy(CATCH_POINT).add(tmpV2);
      look.copy(CATCH_POINT);
      look.y += 2;
      const far = tmpV2.copy(CATCH_POINT).addScaledVector(CAM_DIR, 150 * this.distMul);
      far.y = 70;
      want.lerp(far, out);
      look.lerp(tmpV2.set(CATCH_POINT.x, 70, CATCH_POINT.z), out);
      this.zoomTarget = THREE.MathUtils.lerp(0.8, 1, out);
      this.camK = t < 0.2 ? 30 : 2;
    } else if (st === "shipIntro") {
      const a = 0.4 + this.stateT * 0.14;
      const r = 115 * this.distMul;
      want.set(B.x + Math.cos(a) * r, B.y - 30 + this.stateT * 6, B.z + Math.sin(a) * r);
      look.copy(B);
      const k = smooth(this.stateT, 3, 4.6);
      tmpV2.copy(B).addScaledVector(CAM_DIR, 125 * this.distMul);
      tmpV2.y += 20;
      want.lerp(tmpV2, k);
      this.zoomTarget = 0.8 + 0.2 * k;
    } else if (st === "ship") {
      const h = Math.max(0, f.y - P.SHIP_HALF);
      const dist = (70 + Math.min(h, 1600) * 0.04) * this.distMul;
      const flipping = this.flipT >= 0 && !this.flipDone;
      want.copy(B).addScaledVector(CAM_DIR, dist);
      want.y += dist * (flipping ? -0.05 : 0.15);
      look.copy(B);
      look.y -= dist * (flipping ? 0.05 : this.lookDrop * 0.92);
      const near = (1 - smooth(h, 40, 220));
      tmpV2.copy(PAD_POINT).addScaledVector(CAM_DIR, 110 * this.distMul);
      tmpV2.y = 30;
      want.lerp(tmpV2, near * 0.8);
      look.lerp(tmpV2.set((B.x + PAD_POINT.x) / 2, Math.max(15, (B.y + PAD_POINT.y) / 2), (B.z + PAD_POINT.z) / 2), near);
      this.camK = flipping ? 3.5 : 2.2;
    } else if (st === "landed") {
      const a = 0.9 + t * 0.08;
      want.set(PAD_POINT.x + Math.cos(a) * 80 * this.distMul, 8 + t * 4, PAD_POINT.z + Math.sin(a) * 80 * this.distMul);
      look.set(f.x, f.y - 5, f.z);
      this.zoomTarget = 0.85;
    } else if (st === "crash") {
      const dir = tmpV2.copy(this.camPos).sub(this.crashPos).setY(0).normalize();
      want.copy(this.crashPos).addScaledVector(dir, 170 * this.distMul);
      want.y = this.crashPos.y + 50;
      look.copy(this.crashPos);
      look.y += 20 + t * 6;
      this.camK = 1.5;
      this.zoomTarget = 1;
    }

    // Damp relative to the moving vehicle while flying, so a fast fall
    // doesn't leave the camera behind; relative to the world otherwise.
    const k = this.camK;
    const anchor = this.isFlying() ? this.anchor.set(f.x, f.y, f.z) : this.anchor.set(0, 0, 0);
    if (!this.prevAnchor.equals(anchor)) {
      // the anchor moved: carry the camera with it
      const d = tmpV2.copy(anchor).sub(this.prevAnchor);
      if (this.isFlying() && this.wasFlying) {
        this.camPos.add(d);
        this.camLook.add(d);
      }
      this.prevAnchor.copy(anchor);
    }
    this.wasFlying = this.isFlying();
    this.camPos.x = damp(this.camPos.x, want.x, k, rdt);
    this.camPos.y = damp(this.camPos.y, want.y, k, rdt);
    this.camPos.z = damp(this.camPos.z, want.z, k, rdt);
    this.camPos.y = Math.max(this.camPos.y, 2.5);
    this.camLook.x = damp(this.camLook.x, look.x, k * 1.6, rdt);
    this.camLook.y = damp(this.camLook.y, look.y, k * 1.6, rdt);
    this.camLook.z = damp(this.camLook.z, look.z, k * 1.6, rdt);
    this.zoom = damp(this.zoom, this.zoomTarget, 2.5, rdt);

    const c = this.camera;
    c.position.copy(this.camPos);
    c.lookAt(this.camLook);
    if (this.shake > 0) {
      const s = this.shake * this.shake;
      const tt = performance.now() / 1000;
      c.position.x += (Math.sin(tt * 47) + Math.sin(tt * 83)) * s * 0.8;
      c.position.y += (Math.sin(tt * 53) + Math.sin(tt * 97)) * s * 0.8;
      c.rotateZ(Math.sin(tt * 31) * s * 0.012);
    }
    const fov = this.baseFov * this.zoom;
    if (Math.abs(c.fov - fov) > 0.01) {
      c.fov = fov;
      c.updateProjectionMatrix();
      this.updateParticleScale();
    }
    // camera-relative steering axes (horizontal)
    c.getWorldDirection(this.fwd);
    this.fwd.y = 0;
    if (this.fwd.lengthSq() < 1e-6) this.fwd.set(0, 0, -1);
    this.fwd.normalize();
    this.right.crossVectors(this.fwd, UP).normalize();
  }

  // ---------------------------------------------------------------- sizing & quality

  private resize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const aspect = w / h;
    // keep a sensible horizontal field of view in portrait
    const hfov = 62;
    const vfovFromH = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(hfov) / 2) / aspect));
    this.baseFov = THREE.MathUtils.clamp(vfovFromH, 42, 72);
    this.distMul = aspect < 1 ? 1 + (1 - aspect) * 0.6 : 1.45;
    this.lookDrop = aspect < 1 ? 0.27 : 0.02;
    this.camera.aspect = aspect;
    this.camera.fov = this.baseFov * this.zoom;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.composer.setPixelRatio(this.dpr);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w * 0.5, h * 0.5);
    this.updateParticleScale();
  };

  private updateParticleScale(): void {
    const h = this.renderer.domElement.height;
    this.fire.setScale(h, this.camera.fov);
    this.smoke.setScale(h, this.camera.fov);
  }

  private adaptQuality(rdt: number): void {
    this.frameAvg = this.frameAvg * 0.95 + rdt * 1000 * 0.05;
    this.qualityT += rdt;
    this.qualityAge += rdt;
    if (this.qualityT < 2.5 || this.qualityAge < 5) return; // ignore shader-compile stalls at start
    this.qualityT = 0;
    this.slowWindows = this.frameAvg > 24 ? this.slowWindows + 1 : 0;
    if (this.slowWindows >= 2) {
      this.slowWindows = 0;
      if (this.dpr > 1) {
        this.dpr = Math.max(1, this.dpr - 0.25);
      } else if (this.bloomOn) {
        this.bloomOn = false;
      } else if (this.renderer.shadowMap.enabled) {
        this.renderer.shadowMap.enabled = false;
        this.world.sunLight.castShadow = false;
      } else if (this.dpr > 0.75) {
        this.dpr = 0.75;
      } else return;
      this.renderer.setPixelRatio(this.dpr);
      this.resize();
    }
  }

  private onVisibility = (): void => {
    if (document.hidden) {
      this.paused = true;
      this.sound.suspend();
      input.keys.clear();
    } else {
      this.paused = false;
      this.last = performance.now();
      this.sound.resume();
    }
  };
}
