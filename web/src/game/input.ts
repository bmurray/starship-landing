// Shared input state: keyboard here, touch controls write into it from React.
export const input = {
  /** Screen-relative stick, -1..1 (x right, y up). */
  stickX: 0,
  stickY: 0,
  touchStick: false,
  burn: false,
  touchBurn: false,
  flipPressed: false,
  keys: new Set<string>(),
};

export function stick(): { x: number; y: number } {
  if (input.touchStick) return { x: input.stickX, y: input.stickY };
  const k = input.keys;
  const x = (k.has("ArrowRight") || k.has("KeyD") ? 1 : 0) - (k.has("ArrowLeft") || k.has("KeyA") ? 1 : 0);
  const y = (k.has("ArrowUp") || k.has("KeyW") ? 1 : 0) - (k.has("ArrowDown") || k.has("KeyS") ? 1 : 0);
  const l = Math.hypot(x, y) || 1;
  return { x: x / l, y: y / l };
}

export function burning(): boolean {
  return input.touchBurn || input.keys.has("Space") || input.keys.has("ShiftLeft") || input.keys.has("ShiftRight");
}

/** Returns true once per press of the flip control. */
export function takeFlip(): boolean {
  const f = input.flipPressed;
  input.flipPressed = false;
  return f;
}

export function attachKeyboard(): () => void {
  const down = (e: KeyboardEvent) => {
    if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
    if (e.code === "KeyF" && !input.keys.has("KeyF")) input.flipPressed = true;
    input.keys.add(e.code);
  };
  const up = (e: KeyboardEvent) => input.keys.delete(e.code);
  const blur = () => input.keys.clear();
  window.addEventListener("keydown", down);
  window.addEventListener("keyup", up);
  window.addEventListener("blur", blur);
  return () => {
    window.removeEventListener("keydown", down);
    window.removeEventListener("keyup", up);
    window.removeEventListener("blur", blur);
  };
}
