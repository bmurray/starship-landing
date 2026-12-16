// Super Heavy and Starship meshes, built from primitives, plus engine plumes.
import * as THREE from "three";
import * as T from "./textures";

const plumeVert = /* glsl */ `
varying vec2 vUv;
varying float vFres;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec3 n = normalize(normalMatrix * normal);
  vFres = abs(dot(n, normalize(-mv.xyz)));
  gl_Position = projectionMatrix * mv;
}`;

const plumeFrag = /* glsl */ `
uniform float uTime;
uniform float uThrottle;
uniform vec3 uCore;
uniform vec3 uOuter;
uniform float uDiamonds;
varying vec2 vUv;
varying float vFres;
void main() {
  float s = 1.0 - vUv.y;               // 0 at nozzle, 1 at tail
  float body = pow(1.0 - s, 1.4) * smoothstep(0.0, 0.03, s + 0.01);
  float diamonds = 1.0 + uDiamonds * 0.5 * smoothstep(0.55, 1.0, sin(s * 34.0 - 1.2)) * (1.0 - s);
  float flick = 0.85 + 0.15 * sin(uTime * 61.0 + s * 9.0) * sin(uTime * 37.0 + vUv.x * 30.0);
  float edge = pow(vFres, 0.9);
  vec3 col = mix(uCore, uOuter, smoothstep(0.02, 0.55, s));
  float a = body * edge * flick * diamonds * uThrottle;
  gl_FragColor = vec4(col * a * 3.0, a);
}`;

export type Plume = {
  group: THREE.Group;
  set(throttle: number, length: number, time: number): void;
};

export function makePlume(radius: number, length: number, core: number, outer: number, diamonds = 1): Plume {
  const group = new THREE.Group();
  const mats: THREE.ShaderMaterial[] = [];
  const layer = (r0: number, r1: number, c: number, o: number) => {
    const geo = new THREE.CylinderGeometry(r0, r1, 1, 24, 1, true);
    geo.translate(0, -0.5, 0);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uThrottle: { value: 0 }, uCore: { value: new THREE.Color(c) },
        uOuter: { value: new THREE.Color(o) }, uDiamonds: { value: diamonds },
      },
      vertexShader: plumeVert,
      fragmentShader: plumeFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    mats.push(mat);
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    group.add(m);
    return m;
  };
  const outerM = layer(radius, radius * 2.4, outer, 0x5a2a10);
  const coreM = layer(radius * 0.7, radius * 0.9, core, outer);
  const base = length;
  return {
    group,
    set(throttle: number, len: number, time: number) {
      group.visible = throttle > 0.01;
      const l = base * len * (0.65 + 0.35 * throttle);
      outerM.scale.set(1, l * (1 + 0.04 * Math.sin(time * 40)), 1);
      coreM.scale.set(1, l * 0.55, 1);
      for (const m of mats) {
        m.uniforms.uTime.value = time;
        m.uniforms.uThrottle.value = throttle;
      }
    },
  };
}

export type Booster = {
  group: THREE.Group;
  plume: Plume;
  light: THREE.PointLight;
  fins: THREE.Object3D[];
  bellMat: THREE.MeshStandardMaterial;
  glow: THREE.Sprite;
};

export const BOOSTER_LEN = 71;

export function makeBooster(glowTex: THREE.Texture): Booster {
  // group origin = centre of mass, body spans -35.5..35.5
  const group = new THREE.Group();
  const half = BOOSTER_LEN / 2;
  const hull = new THREE.MeshStandardMaterial({ map: T.steelTexture(28, 0.38, 7), metalness: 0.85, roughness: 0.32 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.5, BOOSTER_LEN, 48, 1), hull);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);
  // hot-stage vented ring
  const hsMat = new THREE.MeshStandardMaterial({ color: 0x2b2d31, metalness: 0.7, roughness: 0.5 });
  const hs = new THREE.Mesh(new THREE.CylinderGeometry(4.55, 4.55, 3.2, 48, 1, true), hsMat);
  hs.position.y = half + 1.6;
  group.add(hs);
  const cap = new THREE.Mesh(new THREE.CircleGeometry(4.5, 32), hsMat);
  cap.rotation.x = -Math.PI / 2;
  cap.position.y = half + 3.2;
  group.add(cap);
  // grid fins (4) near the top
  const finTex = T.gridFinTexture();
  const finMat = new THREE.MeshStandardMaterial({ map: finTex, alphaTest: 0.4, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.5 });
  const fins: THREE.Object3D[] = [];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const pivot = new THREE.Group();
    pivot.position.set(Math.sin(a) * 4.6, half - 5, Math.cos(a) * 4.6);
    pivot.rotation.y = a;
    const fin = new THREE.Mesh(new THREE.BoxGeometry(5, 0.5, 3.4), finMat);
    fin.position.z = 3;
    fin.castShadow = true;
    pivot.add(fin);
    group.add(pivot);
    fins.push(pivot);
  }
  // catch hardpoints at +25.5
  const hpMat = new THREE.MeshStandardMaterial({ color: 0x3a3d42, metalness: 0.7, roughness: 0.4 });
  for (const s of [-1, 1]) {
    const hp = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.4, 2.6), hpMat);
    hp.position.set(s * 4.9, 25.5, 0);
    group.add(hp);
  }
  // chines / raceway
  const race = new THREE.Mesh(new THREE.BoxGeometry(0.8, BOOSTER_LEN - 8, 1.2), hpMat);
  race.position.set(0, 0, 4.6);
  group.add(race);
  // engine skirt + 33 bells
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.2, 2.5, 48), new THREE.MeshStandardMaterial({ color: 0x2a2724, metalness: 0.5, roughness: 0.7 }));
  skirt.position.y = -half - 1.25;
  group.add(skirt);
  const bellMat = new THREE.MeshStandardMaterial({ color: 0x2c2c30, metalness: 0.8, roughness: 0.35, emissive: new THREE.Color(0xff5a1a), emissiveIntensity: 0 });
  const bellGeo = new THREE.CylinderGeometry(0.35, 0.62, 1.6, 14, 1, true);
  const positions: [number, number][] = [];
  for (let i = 0; i < 3; i++) positions.push([Math.cos((i / 3) * Math.PI * 2) * 0.9, Math.sin((i / 3) * Math.PI * 2) * 0.9]);
  for (let i = 0; i < 10; i++) positions.push([Math.cos((i / 10) * Math.PI * 2) * 2.3, Math.sin((i / 10) * Math.PI * 2) * 2.3]);
  for (let i = 0; i < 20; i++) positions.push([Math.cos((i / 20) * Math.PI * 2) * 3.65, Math.sin((i / 20) * Math.PI * 2) * 3.65]);
  const bells = new THREE.InstancedMesh(bellGeo, bellMat, positions.length);
  const m = new THREE.Matrix4();
  positions.forEach(([x, z], i) => bells.setMatrixAt(i, m.makeTranslation(x, -half - 3.2, z)));
  group.add(bells);

  const plume = makePlume(2.6, 70, 0xc8d8ff, 0xff8a3c, 1);
  plume.group.position.y = -half - 4;
  group.add(plume.group);

  const glowMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xffa860, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
  const glow = new THREE.Sprite(glowMat);
  glow.position.y = -half - 6;
  glow.scale.setScalar(30);
  group.add(glow);

  const light = new THREE.PointLight(0xff9a50, 0, 260, 1.4);
  light.position.y = -half - 12;
  group.add(light);

  return { group, plume, light, fins, bellMat, glow };
}

export type Ship = {
  group: THREE.Group;
  plume: Plume;
  light: THREE.PointLight;
  fwdFlaps: THREE.Object3D[];
  aftFlaps: THREE.Object3D[];
  plasma: THREE.Mesh;
  plasmaMat: THREE.ShaderMaterial;
  glow: THREE.Sprite;
  bellMat: THREE.MeshStandardMaterial;
};

export const SHIP_LEN = 50;

const plasmaFrag = /* glsl */ `
uniform float uI;
uniform float uTime;
varying vec3 vN;
varying vec3 vV;
varying vec3 vL;
void main() {
  float f = 1.0 - abs(dot(normalize(vN), normalize(vV)));
  float belly = smoothstep(-0.2, 0.9, -vL.z);
  float flick = 0.8 + 0.2 * sin(uTime * 30.0 + vL.y * 2.0);
  float a = (pow(f, 2.0) * 0.8 + belly * 0.5) * uI * flick;
  vec3 col = mix(vec3(1.0, 0.35, 0.1), vec3(1.0, 0.75, 0.9), f);
  gl_FragColor = vec4(col * a, a);
}`;
const plasmaVert = /* glsl */ `
varying vec3 vN;
varying vec3 vV;
varying vec3 vL;
void main() {
  vL = normalize(position);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalMatrix * normal;
  vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;

export function makeShip(glowTex: THREE.Texture): Ship {
  // group origin = centre, body spans -25..25 along local y; belly is local -z.
  const group = new THREE.Group();
  const half = SHIP_LEN / 2;
  const shipTex = T.shipTexture(11);
  const hull = new THREE.MeshStandardMaterial({ map: shipTex, metalness: 0.55, roughness: 0.42 });
  const bodyLen = 38;
  const body = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.5, bodyLen, 48), hull);
  body.position.y = -half + bodyLen / 2;
  body.castShadow = true;
  group.add(body);
  // ogive nose
  const pts: THREE.Vector2[] = [];
  const noseLen = SHIP_LEN - bodyLen;
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    pts.push(new THREE.Vector2(4.5 * Math.sqrt(1 - t * t) * (1 - 0.06 * t) + 0.001, t * noseLen));
  }
  const nose = new THREE.Mesh(new THREE.LatheGeometry(pts, 48), hull);
  nose.position.y = -half + bodyLen;
  nose.castShadow = true;
  group.add(nose);

  const flapMat = new THREE.MeshStandardMaterial({ color: 0x1b1c1f, metalness: 0.3, roughness: 0.7 });
  const flapShape = (len: number, root: number, tip: number) => {
    const s = new THREE.Shape();
    s.moveTo(0, 0);
    s.lineTo(0, len);
    s.lineTo(tip, len * 0.92);
    s.lineTo(root, 0);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.35, bevelEnabled: true, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 1 });
    g.translate(0, 0, -0.175);
    return g;
  };
  const aftGeo = flapShape(13, 4.2, 2.4);
  const fwdGeo = flapShape(7, 2.8, 1.4);
  const mkFlap = (geo: THREE.BufferGeometry, side: number, y: number) => {
    // hinge along local y on the hull edge at x = ±4.4, flap extends outward in x
    const pivot = new THREE.Group();
    pivot.position.set(side * 4.3, y, -1.2);
    const f = new THREE.Mesh(geo, flapMat);
    f.scale.x = side;
    f.castShadow = true;
    pivot.add(f);
    group.add(pivot);
    return pivot;
  };
  const aftFlaps = [mkFlap(aftGeo, -1, -half + 1), mkFlap(aftGeo, 1, -half + 1)];
  const fwdFlaps = [mkFlap(fwdGeo, -1, -half + bodyLen + 0.5), mkFlap(fwdGeo, 1, -half + bodyLen + 0.5)];

  // engines: 3 sea-level + 3 vacuum
  const bellMat = new THREE.MeshStandardMaterial({ color: 0x2c2c30, metalness: 0.8, roughness: 0.35, emissive: new THREE.Color(0xff5a1a), emissiveIntensity: 0, side: THREE.DoubleSide });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const sl = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.75, 1.8, 14, 1, true), bellMat);
    sl.position.set(Math.cos(a) * 1.1, -half - 0.9, Math.sin(a) * 1.1);
    group.add(sl);
    const vac = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 1.15, 2.6, 16, 1, true), bellMat);
    vac.position.set(Math.cos(a + Math.PI / 3) * 3.1, -half - 1.1, Math.sin(a + Math.PI / 3) * 3.1);
    group.add(vac);
  }
  const plume = makePlume(1.6, 45, 0xd0dcff, 0xff8a3c, 1.2);
  plume.group.position.y = -half - 1.8;
  group.add(plume.group);

  const glowMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xffa860, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
  const glow = new THREE.Sprite(glowMat);
  glow.position.y = -half - 4;
  glow.scale.setScalar(22);
  group.add(glow);

  const light = new THREE.PointLight(0xff9a50, 0, 220, 1.4);
  light.position.y = -half - 10;
  group.add(light);

  // reentry plasma shell
  const plasmaMat = new THREE.ShaderMaterial({
    uniforms: { uI: { value: 0 }, uTime: { value: 0 } },
    vertexShader: plasmaVert,
    fragmentShader: plasmaFrag,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const plasma = new THREE.Mesh(new THREE.CapsuleGeometry(6.2, SHIP_LEN - 6, 8, 24), plasmaMat);
  plasma.frustumCulled = false;
  group.add(plasma);

  return { group, plume, light, fwdFlaps, aftFlaps, plasma, plasmaMat, glow, bellMat };
}
