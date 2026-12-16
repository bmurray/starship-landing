// Pooled point-sprite particles: one draw call per system.
import * as THREE from "three";

export type Emit = {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number;
  size0: number; size1: number;
  r: number; g: number; b: number;
  /** End colour; defaults to start colour. */
  r1?: number; g1?: number; b1?: number;
  alpha: number;
  /** Velocity damping per second. */
  drag?: number;
  /** Upward acceleration (smoke rises, sparks fall with negative). */
  lift?: number;
};

const vert = /* glsl */ `
attribute float aSize;
attribute vec4 aColor;
attribute float aRot;
varying vec4 vColor;
varying float vRot;
uniform float uScale;
void main() {
  vColor = aColor;
  vRot = aRot;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uScale / -mv.z, 0.0, 900.0);
  gl_Position = projectionMatrix * mv;
}`;

const frag = /* glsl */ `
uniform sampler2D uMap;
varying vec4 vColor;
varying float vRot;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float c = cos(vRot), s = sin(vRot);
  p = mat2(c, -s, s, c) * p + 0.5;
  vec4 t = texture2D(uMap, p);
  gl_FragColor = vec4(vColor.rgb * t.rgb, vColor.a * t.a);
  if (gl_FragColor.a < 0.003) discard;
}`;

export class Particles {
  readonly points: THREE.Points;
  private readonly max: number;
  private pos: Float32Array;
  private vel: Float32Array;
  private col: Float32Array;
  private col0: Float32Array;
  private col1: Float32Array;
  private size: Float32Array;
  private size01: Float32Array;
  private rot: Float32Array;
  private life: Float32Array;
  private age: Float32Array;
  private phys: Float32Array; // drag, lift, spin
  private alpha: Float32Array;
  private next = 0;
  private live = 0;
  private geo: THREE.BufferGeometry;
  readonly material: THREE.ShaderMaterial;

  constructor(max: number, map: THREE.Texture, additive: boolean) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.col0 = new Float32Array(max * 3);
    this.col1 = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.size01 = new Float32Array(max * 2);
    this.rot = new Float32Array(max);
    this.life = new Float32Array(max);
    this.age = new Float32Array(max).fill(1e9);
    this.phys = new Float32Array(max * 3);
    this.alpha = new Float32Array(max);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("aColor", new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("aSize", new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("aRot", new THREE.BufferAttribute(this.rot, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    this.material = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: map }, uScale: { value: 500 } },
      vertexShader: vert,
      fragmentShader: frag,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(this.geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 3 : 2;
  }

  setScale(viewportHeight: number, fovDeg: number): void {
    this.material.uniforms.uScale.value = viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
  }

  emit(e: Emit): void {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const i3 = i * 3;
    this.pos[i3] = e.x; this.pos[i3 + 1] = e.y; this.pos[i3 + 2] = e.z;
    this.vel[i3] = e.vx; this.vel[i3 + 1] = e.vy; this.vel[i3 + 2] = e.vz;
    this.col0[i3] = e.r; this.col0[i3 + 1] = e.g; this.col0[i3 + 2] = e.b;
    this.col1[i3] = e.r1 ?? e.r; this.col1[i3 + 1] = e.g1 ?? e.g; this.col1[i3 + 2] = e.b1 ?? e.b;
    this.size01[i * 2] = e.size0;
    this.size01[i * 2 + 1] = e.size1;
    this.life[i] = e.life;
    this.age[i] = 0;
    this.alpha[i] = e.alpha;
    this.phys[i3] = e.drag ?? 0;
    this.phys[i3 + 1] = e.lift ?? 0;
    this.phys[i3 + 2] = (Math.random() - 0.5) * 1.2;
    this.rot[i] = Math.random() * Math.PI * 2;
    this.live = Math.max(this.live, i + 1);
  }

  clear(): void {
    this.age.fill(1e9);
    this.col.fill(0);
    this.size.fill(0);
  }

  update(dt: number): void {
    const n = this.live;
    for (let i = 0; i < n; i++) {
      const life = this.life[i];
      let age = this.age[i];
      if (age >= life) {
        if (this.col[i * 4 + 3] !== 0) {
          this.col[i * 4 + 3] = 0;
          this.size[i] = 0;
        }
        continue;
      }
      age += dt;
      this.age[i] = age;
      const t = Math.min(1, age / life);
      const i3 = i * 3;
      const drag = Math.exp(-this.phys[i3] * dt);
      this.vel[i3] *= drag;
      this.vel[i3 + 1] = this.vel[i3 + 1] * drag + this.phys[i3 + 1] * dt;
      this.vel[i3 + 2] *= drag;
      this.pos[i3] += this.vel[i3] * dt;
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      if (this.pos[i3 + 1] < 0.3) {
        this.pos[i3 + 1] = 0.3;
        this.vel[i3 + 1] = Math.abs(this.vel[i3 + 1]) * 0.1;
      }
      this.rot[i] += this.phys[i3 + 2] * dt;
      const s0 = this.size01[i * 2], s1 = this.size01[i * 2 + 1];
      this.size[i] = s0 + (s1 - s0) * (1 - (1 - t) * (1 - t));
      const i4 = i * 4;
      this.col[i4] = this.col0[i3] + (this.col1[i3] - this.col0[i3]) * t;
      this.col[i4 + 1] = this.col0[i3 + 1] + (this.col1[i3 + 1] - this.col0[i3 + 1]) * t;
      this.col[i4 + 2] = this.col0[i3 + 2] + (this.col1[i3 + 2] - this.col0[i3 + 2]) * t;
      // fade in fast, out slow
      const fade = Math.min(1, t * 12) * (1 - t) * (1 - t * 0.3);
      this.col[i4 + 3] = this.alpha[i] * fade;
    }
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.aRot as THREE.BufferAttribute).needsUpdate = true;
    this.geo.setDrawRange(0, n);
  }
}
