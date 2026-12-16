import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type PointerEvent as RPointerEvent } from "react";
import { Game } from "./game/Game";
import { input } from "./game/input";
import { store } from "./game/store";

function useUI() {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

export default function App() {
  const host = useRef<HTMLDivElement>(null);
  const game = useRef<Game | null>(null);
  const ui = useUI();

  useEffect(() => {
    if (!host.current) return;
    let g: Game | null = null;
    try {
      g = new Game(host.current);
      game.current = g;
      (window as unknown as { __game: Game }).__game = g;
    } catch (e) {
      console.error(e);
      store.set({ screen: "title" });
    }
    return () => {
      g?.dispose();
      game.current = null;
    };
  }, []);

  const start = useCallback(() => {
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
    game.current?.start("booster");
  }, []);
  const toggleMute = useCallback(() => game.current?.setMuted(!store.get().muted), []);

  return (
    <div className={`app ${ui.cinematic ? "cinematic" : ""}`}>
      <div className="stage" ref={host} />
      <div className="letterbox top" />
      <div className="letterbox bottom" />
      {ui.screen === "playing" && <Hud game={game} />}
      {ui.banner && (
        <div className="banner" key={ui.banner.key}>
          <div className="banner-title">{ui.banner.title}</div>
          <div className="banner-sub">{ui.banner.sub}</div>
        </div>
      )}
      {ui.screen === "playing" && ui.showControls && <Controls showFlip={ui.showFlip} />}
      {ui.screen === "title" && <Title onStart={start} best={ui.best} />}
      {ui.screen === "result" && ui.result && <ResultCard game={game} />}
      {ui.screen !== "loading" && (
        <div className="corner">
          <button className="icon-btn" onClick={toggleMute} aria-label={ui.muted ? "Unmute" : "Mute"}>
            {ui.muted ? <SpeakerOff /> : <SpeakerOn />}
          </button>
          {ui.screen === "playing" && (
            <button className="icon-btn" onClick={() => game.current?.toTitle()} aria-label="Menu">
              <MenuIcon />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Title({ onStart, best }: { onStart: () => void; best: number }) {
  const touch = useMemo(() => matchMedia("(pointer: coarse)").matches, []);
  return (
    <div className="title-screen">
      <div className="title-block">
        <div className="kicker">Starbase · golden hour</div>
        <h1>
          STARSHIP
          <span>CATCH &amp; LAND</span>
        </h1>
        <p className="lede">
          Bring Super Heavy back to the tower and catch it with the chopsticks. Then belly-flop the ship, flip, and land it on the pad.
        </p>
        <button className="primary" onClick={onStart}>
          Launch mission
        </button>
        <div className="howto">
          {touch ? (
            <>
              <span><b>Left thumb</b> steer</span>
              <span><b>BURN</b> hold to fire engines</span>
              <span><b>FLIP</b> starship flip</span>
            </>
          ) : (
            <>
              <span><b>WASD / arrows</b> steer</span>
              <span><b>Space</b> hold to burn</span>
              <span><b>F</b> flip</span>
            </>
          )}
        </div>
        {best > 0 && <div className="best">Best mission score · {best}</div>}
      </div>
      <div className="fine">Unofficial fan-made game. Sound on for the full effect.</div>
    </div>
  );
}

function ResultCard({ game }: { game: React.RefObject<Game | null> }) {
  const ui = useUI();
  const r = ui.result;
  if (!r) return null;
  const g = () => game.current;
  return (
    <div className="result-screen">
      <div className={`card ${r.success ? "ok" : "bad"}`}>
        <div className="card-kicker">{r.phase === "booster" ? "Stage 1 · Super Heavy" : "Stage 2 · Starship"}</div>
        <h2>{r.title}</h2>
        <p>{r.detail}</p>
        {r.stats.length > 0 && (
          <div className="stats">
            {r.stats.map((s) => (
              <div key={s.label}>
                <span>{s.label}</span>
                <b>{s.value}</b>
              </div>
            ))}
          </div>
        )}
        {r.success && (
          <div className="points">
            <span>+{r.points}</span>
            {r.phase === "ship" && <small>Mission total {r.total}{r.newBest ? " · NEW BEST" : ""}</small>}
          </div>
        )}
        <div className="actions">
          {r.success && r.phase === "booster" && (
            <button className="primary" onClick={() => g()?.continueToShip()}>Next: land Starship</button>
          )}
          {!r.success && (
            <button className="primary" onClick={() => g()?.start(r.phase)}>
              Retry {r.phase === "booster" ? "the catch" : "the landing"}
            </button>
          )}
          {!r.success && r.phase === "booster" && (
            <button className="secondary" onClick={() => g()?.continueToShip()}>Skip to Starship</button>
          )}
          {r.phase === "ship" && (
            <button className={r.success ? "primary" : "secondary"} onClick={() => g()?.start("booster")}>
              {r.success ? "Fly again" : "Restart mission"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Telemetry is written straight to the DOM every frame: no React re-renders. */
function Hud({ game }: { game: React.RefObject<Game | null> }) {
  const label = useRef<HTMLDivElement>(null);
  const alt = useRef<HTMLSpanElement>(null);
  const vs = useRef<HTMLSpanElement>(null);
  const vsBox = useRef<HTMLDivElement>(null);
  const fuel = useRef<HTMLDivElement>(null);
  const thr = useRef<HTMLDivElement>(null);
  const dot = useRef<SVGCircleElement>(null);
  const ring = useRef<SVGCircleElement>(null);
  const range = useRef<SVGTextElement>(null);
  const prompt = useRef<HTMLDivElement>(null);
  const radar = useRef<HTMLDivElement>(null);
  const slow = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    let lastPrompt = "";
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const t = game.current?.telemetry;
      if (!t) return;
      if (label.current) label.current.textContent = t.label;
      if (alt.current) alt.current.textContent = Math.max(0, t.alt).toFixed(0);
      if (vs.current) vs.current.textContent = Math.abs(t.vs).toFixed(1);
      if (vsBox.current) vsBox.current.dataset.state = -t.vs <= t.vsLimit ? "ok" : t.alt < 200 ? "bad" : "";
      if (fuel.current) {
        fuel.current.style.transform = `scaleX(${t.fuel})`;
        fuel.current.dataset.low = t.fuel < 0.25 ? "1" : "";
      }
      if (thr.current) thr.current.style.transform = `scaleY(${t.throttle})`;
      if (dot.current && ring.current && range.current) {
        const s = 46 / t.radarRange;
        const x = Math.max(-50, Math.min(50, t.radarX * s));
        const y = Math.max(-50, Math.min(50, -t.radarY * s));
        dot.current.setAttribute("cx", x.toFixed(1));
        dot.current.setAttribute("cy", y.toFixed(1));
        ring.current.setAttribute("r", Math.max(2.5, t.targetRadius * s).toFixed(1));
        range.current.textContent = `${t.err.toFixed(0)} m`;
        if (radar.current) radar.current.dataset.ok = t.err <= t.targetRadius ? "1" : "";
      }
      if (prompt.current && t.prompt + t.promptKind !== lastPrompt) {
        lastPrompt = t.prompt + t.promptKind;
        prompt.current.textContent = t.prompt;
        prompt.current.dataset.kind = t.promptKind;
      }
      if (slow.current) slow.current.style.opacity = t.slowmo ? "1" : "0";
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [game]);

  return (
    <div className="hud">
      <div className="hud-top">
        <div className="readouts">
          <div className="vehicle" ref={label} />
          <div className="readout">
            <span className="k">ALT</span>
            <span className="v" ref={alt}>0</span>
            <span className="u">m</span>
          </div>
          <div className="readout" ref={vsBox}>
            <span className="k">DESCENT</span>
            <span className="v" ref={vs}>0</span>
            <span className="u">m/s</span>
          </div>
          <div className="fuel">
            <span className="k">FUEL</span>
            <div className="bar"><div ref={fuel} /></div>
          </div>
        </div>
        <div className="radar" ref={radar}>
          <svg viewBox="-55 -55 110 110">
            <circle r="50" className="r-bg" />
            <circle r="25" className="r-grid" />
            <line x1="-50" x2="50" y1="0" y2="0" className="r-grid" />
            <line y1="-50" y2="50" x1="0" x2="0" className="r-grid" />
            <circle r="5" className="r-target" ref={ring} />
            <circle r="4" className="r-dot" ref={dot} />
            <text y="47" className="r-text" ref={range}>0 m</text>
          </svg>
        </div>
      </div>
      <div className="prompt" ref={prompt} />
      <div className="slowmo" ref={slow}>SLOW MOTION</div>
      <div className="throttle-gauge"><div ref={thr} /></div>
    </div>
  );
}

function Controls({ showFlip }: { showFlip: boolean }) {
  const zone = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLDivElement>(null);
  const origin = useRef<{ x: number; y: number; id: number } | null>(null);
  const R = 56;

  const move = useCallback((e: RPointerEvent) => {
    const o = origin.current;
    if (!o || o.id !== e.pointerId) return;
    let dx = e.clientX - o.x;
    let dy = e.clientY - o.y;
    const l = Math.hypot(dx, dy);
    if (l > R) {
      dx = (dx / l) * R;
      dy = (dy / l) * R;
    }
    input.stickX = dx / R;
    input.stickY = -dy / R;
    if (knob.current) knob.current.style.transform = `translate(${dx}px, ${dy}px)`;
  }, []);

  const down = useCallback((e: RPointerEvent) => {
    e.preventDefault();
    try {
      zone.current?.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic or already-released pointer */
    }
    origin.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    input.touchStick = true;
    if (base.current) {
      base.current.style.left = `${e.clientX}px`;
      base.current.style.top = `${e.clientY}px`;
      base.current.dataset.active = "1";
    }
  }, []);

  const up = useCallback((e: RPointerEvent) => {
    if (origin.current?.id !== e.pointerId) return;
    origin.current = null;
    input.touchStick = false;
    input.stickX = input.stickY = 0;
    if (knob.current) knob.current.style.transform = "";
    if (base.current) {
      base.current.style.left = "";
      base.current.style.top = "";
      base.current.dataset.active = "";
    }
  }, []);

  useEffect(() => () => {
    input.touchStick = false;
    input.touchBurn = false;
    input.stickX = input.stickY = 0;
  }, []);

  const burnDown = useCallback((e: RPointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic or already-released pointer */
    }
    input.touchBurn = true;
    navigator.vibrate?.(15);
  }, []);
  const burnUp = useCallback(() => {
    input.touchBurn = false;
  }, []);
  const flip = useCallback((e: RPointerEvent) => {
    e.preventDefault();
    input.flipPressed = true;
    navigator.vibrate?.(30);
  }, []);

  return (
    <div className="controls">
      <div className="stick-zone" ref={zone} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div className="stick-base" ref={base}>
          <div className="stick-knob" ref={knob} />
        </div>
        <div className="stick-hint">STEER</div>
      </div>
      <div className="buttons">
        {showFlip && (
          <button className="flip-btn" onPointerDown={flip}>FLIP</button>
        )}
        <button className="burn-btn" onPointerDown={burnDown} onPointerUp={burnUp} onPointerCancel={burnUp} onLostPointerCapture={burnUp} onContextMenu={(e) => e.preventDefault()}>
          BURN
        </button>
      </div>
    </div>
  );
}

const SpeakerOn = () => (
  <svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" /><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" /></svg>
);
const SpeakerOff = () => (
  <svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" /><path d="M16 9l6 6M22 9l-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
);
const MenuIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
);
