// Procedural canvas textures: nothing is downloaded.
import * as THREE from "three";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  if (!g) throw new Error("2d canvas unavailable");
  return { c, g };
}

function tex(c: HTMLCanvasElement, color = true, repeat = false): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

function speckle(g: CanvasRenderingContext2D, w: number, h: number, n: number, r: () => number, col: string, a: number, size = 2) {
  g.fillStyle = col;
  for (let i = 0; i < n; i++) {
    g.globalAlpha = a * r();
    g.fillRect(r() * w, r() * h, size * r() + 0.5, size * r() + 0.5);
  }
  g.globalAlpha = 1;
}

/** Stainless steel hull with weld rings, stringers and optional soot near the base. */
export function steelTexture(rings: number, sootFrom: number, seed: number): THREE.CanvasTexture {
  const w = 512, h = 1024;
  const { c, g } = canvas(w, h);
  const r = rng(seed);
  const grad = g.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, "#c3c7cc");
  grad.addColorStop(0.5, "#d6d9dd");
  grad.addColorStop(1, "#c3c7cc");
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  // brushed streaks
  for (let i = 0; i < 400; i++) {
    g.fillStyle = r() > 0.5 ? "rgba(255,255,255,0.05)" : "rgba(60,60,70,0.05)";
    g.fillRect(r() * w, r() * h, 1, 40 + r() * 200);
  }
  // panel patches (slightly different tints, like real welded sheets)
  const rowH = h / rings;
  for (let row = 0; row < rings; row++) {
    for (let col = 0; col < 4; col++) {
      g.fillStyle = `rgba(${r() > 0.5 ? 255 : 40},${r() > 0.5 ? 240 : 50},${r() > 0.5 ? 230 : 60},${0.03 + r() * 0.04})`;
      g.fillRect((col / 4) * w + r() * 30, row * rowH, w / 4, rowH);
    }
  }
  // weld rings
  for (let i = 1; i < rings; i++) {
    const y = i * rowH;
    g.fillStyle = "rgba(70,70,78,0.55)";
    g.fillRect(0, y - 1.5, w, 3);
    g.fillStyle = "rgba(255,255,255,0.25)";
    g.fillRect(0, y + 1.5, w, 1);
  }
  // stringers
  g.fillStyle = "rgba(80,80,90,0.18)";
  for (let i = 0; i < 16; i++) g.fillRect((i / 16) * w, 0, 1.5, h);
  // soot from the bottom (v=0 is the bottom of the cylinder; canvas y grows down)
  if (sootFrom > 0) {
    const sy = h * (1 - sootFrom);
    const sg = g.createLinearGradient(0, sy, 0, h);
    sg.addColorStop(0, "rgba(40,30,25,0)");
    sg.addColorStop(0.5, "rgba(45,32,24,0.55)");
    sg.addColorStop(1, "rgba(20,15,12,0.95)");
    g.fillStyle = sg;
    g.fillRect(0, sy, w, h - sy);
    for (let i = 0; i < 160; i++) {
      const x = r() * w;
      const y0 = sy + r() * (h - sy);
      g.fillStyle = `rgba(30,22,18,${0.1 + r() * 0.25})`;
      g.fillRect(x, y0 - 120 * r(), 2 + r() * 6, 60 + r() * 200);
    }
    // heat tint
    const hg = g.createLinearGradient(0, sy - 80, 0, sy + 60);
    hg.addColorStop(0, "rgba(180,120,60,0)");
    hg.addColorStop(0.5, "rgba(170,110,70,0.15)");
    hg.addColorStop(1, "rgba(120,80,60,0)");
    g.fillStyle = hg;
    g.fillRect(0, sy - 80, w, 140);
  }
  speckle(g, w, h, 3000, r, "#222", 0.15);
  return tex(c);
}

/** Ship hull: hexagonal black heat-shield tiles on the belly half (u 0.25..0.75). */
export function shipTexture(seed: number): THREE.CanvasTexture {
  const w = 1024, h = 1024;
  const { c, g } = canvas(w, h);
  const r = rng(seed);
  const steel = steelTexture(9, 0, seed + 1).image as HTMLCanvasElement;
  g.drawImage(steel, 0, 0, w, h);
  const x0 = w * 0.25, x1 = w * 0.75;
  g.fillStyle = "#3a3d42";
  g.fillRect(x0 - 2, 0, x1 - x0 + 4, h);
  const s = 9;
  const hw = Math.sqrt(3) * s;
  for (let row = 0; row * s * 1.5 < h + s; row++) {
    for (let col = 0; col * hw < x1 - x0 + hw; col++) {
      const cx = x0 + col * hw + (row % 2 ? hw / 2 : 0);
      const cy = row * s * 1.5;
      if (cx > x1 + 2) continue;
      const v = 14 + Math.floor(r() * 14);
      g.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
      g.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = Math.PI / 6 + (k * Math.PI) / 3;
        const px = cx + Math.cos(a) * (s - 1.2);
        const py = cy + Math.sin(a) * (s - 1.2);
        if (k === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.closePath();
      g.fill();
    }
  }
  // ragged edge where tiles meet steel
  g.fillStyle = "#1a1b1e";
  for (let y = 0; y < h; y += 6) {
    g.fillRect(x0 - 4 - r() * 6, y, 6, 6);
    g.fillRect(x1 - 2 + r() * 6, y, 6, 6);
  }
  // a few missing / white tiles for realism
  for (let i = 0; i < 25; i++) {
    g.fillStyle = r() > 0.5 ? "#bfc3c8" : "#6b6f75";
    g.fillRect(x0 + r() * (x1 - x0), r() * h, 7, 7);
  }
  return tex(c);
}

/** Lattice for the tower and arms: transparent with steel members. */
export function latticeTexture(): THREE.CanvasTexture {
  const s = 256;
  const { c, g } = canvas(s, s);
  g.clearRect(0, 0, s, s);
  const steel = "#7d848c";
  const dark = "#454b52";
  g.lineCap = "square";
  const line = (x0: number, y0: number, x1: number, y1: number, wdt: number, col: string) => {
    g.strokeStyle = col;
    g.lineWidth = wdt;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  };
  line(0, 0, s, s, 10, dark);
  line(s, 0, 0, s, 10, dark);
  line(0, 0, s, s, 6, steel);
  line(s, 0, 0, s, 6, steel);
  line(0, 4, s, 4, 14, dark);
  line(0, s - 4, s, s - 4, 14, dark);
  line(0, 4, s, 4, 8, steel);
  line(0, s - 4, s, s - 4, 8, steel);
  line(6, 0, 6, s, 18, dark);
  line(s - 6, 0, s - 6, s, 18, dark);
  line(6, 0, 6, s, 12, "#959ca4");
  line(s - 6, 0, s - 6, s, 12, "#959ca4");
  return tex(c, true, true);
}

export function gridFinTexture(): THREE.CanvasTexture {
  const s = 128;
  const { c, g } = canvas(s, s);
  g.fillStyle = "#3b3f45";
  g.fillRect(0, 0, s, s);
  const n = 10;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      g.clearRect(i * (s / n) + 2, j * (s / n) + 2, s / n - 4, s / n - 4);
    }
  }
  g.strokeStyle = "#2a2d31";
  g.lineWidth = 6;
  g.strokeRect(0, 0, s, s);
  return tex(c);
}

export function concreteTexture(seed: number): THREE.CanvasTexture {
  const s = 512;
  const { c, g } = canvas(s, s);
  const r = rng(seed);
  g.fillStyle = "#9c9a95";
  g.fillRect(0, 0, s, s);
  for (let i = 0; i < 60; i++) {
    g.fillStyle = `rgba(${r() > 0.5 ? 255 : 0},${r() > 0.5 ? 255 : 0},${r() > 0.5 ? 255 : 0},0.04)`;
    g.beginPath();
    g.arc(r() * s, r() * s, 20 + r() * 80, 0, Math.PI * 2);
    g.fill();
  }
  speckle(g, s, s, 6000, r, "#333", 0.25, 2);
  speckle(g, s, s, 2000, r, "#fff", 0.2, 2);
  g.fillStyle = "rgba(50,50,50,0.5)";
  g.fillRect(0, s / 2, s, 2);
  g.fillRect(s / 2, 0, 2, s);
  return tex(c, true, true);
}

export function sandTexture(seed: number): THREE.CanvasTexture {
  const s = 512;
  const { c, g } = canvas(s, s);
  const r = rng(seed);
  g.fillStyle = "#c7ae86";
  g.fillRect(0, 0, s, s);
  for (let i = 0; i < 120; i++) {
    g.fillStyle = `rgba(${130 + r() * 80},${110 + r() * 60},${80 + r() * 40},0.08)`;
    g.beginPath();
    g.ellipse(r() * s, r() * s, 30 + r() * 120, 10 + r() * 40, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  speckle(g, s, s, 9000, r, "#6b5a40", 0.18, 1.5);
  speckle(g, s, s, 3000, r, "#f0dfc0", 0.1, 1.5);
  return tex(c, true, true);
}

/** Tangent-space normal map from value noise, for the ocean ripples. */
export function waterNormalTexture(seed: number): THREE.CanvasTexture {
  const s = 256;
  const { c, g } = canvas(s, s);
  const r = rng(seed);
  const hgt = new Float32Array(s * s);
  // sum of random sine waves, tileable because frequencies are integers
  const waves = Array.from({ length: 24 }, () => ({
    fx: Math.round((r() - 0.5) * 16),
    fy: Math.round((r() - 0.5) * 16),
    ph: r() * Math.PI * 2,
    a: 0.3 + r(),
  }));
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      let v = 0;
      for (const wv of waves) v += wv.a * Math.sin(((wv.fx * x + wv.fy * y) / s) * Math.PI * 2 + wv.ph);
      hgt[y * s + x] = v;
    }
  }
  const img = g.createImageData(s, s);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const l = hgt[y * s + ((x - 1 + s) % s)];
      const rr = hgt[y * s + ((x + 1) % s)];
      const u = hgt[((y - 1 + s) % s) * s + x];
      const d = hgt[((y + 1) % s) * s + x];
      let nx = (l - rr) * 0.35, ny = (u - d) * 0.35;
      const nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      const i = (y * s + x) * 4;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz / len) * 0.5 * 255 + 127;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return tex(c, false, true);
}

/** Soft round sprite for glows and hot particles. */
export function glowTexture(): THREE.CanvasTexture {
  const s = 128;
  const { c, g } = canvas(s, s);
  const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.25, "rgba(255,255,255,0.6)");
  grad.addColorStop(0.6, "rgba(255,255,255,0.12)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, s, s);
  return tex(c);
}

/** Billowy puff for smoke, steam and clouds. */
export function puffTexture(seed: number, blobs = 14): THREE.CanvasTexture {
  const s = 256;
  const { c, g } = canvas(s, s);
  const r = rng(seed);
  for (let i = 0; i < blobs; i++) {
    const a = r() * Math.PI * 2;
    const d = r() * s * 0.22;
    const x = s / 2 + Math.cos(a) * d;
    const y = s / 2 + Math.sin(a) * d;
    const rad = s * (0.12 + r() * 0.18);
    const grad = g.createRadialGradient(x, y, 0, x, y, rad);
    const shade = 200 + Math.floor(r() * 55);
    grad.addColorStop(0, `rgba(${shade},${shade},${shade},0.55)`);
    grad.addColorStop(0.6, `rgba(${shade},${shade},${shade},0.25)`);
    grad.addColorStop(1, `rgba(${shade},${shade},${shade},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  }
  return tex(c);
}
