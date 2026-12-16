// Starbase at golden hour: sky, sea, dunes, the catch tower with its chopsticks,
// launch mount, tank farm, the ship landing pad and a cloud deck.
import * as THREE from "three";
import { Sky } from "three/addons/objects/Sky.js";
import * as T from "./textures";

export const ARM_Y = 100;
export const CATCH_POINT = new THREE.Vector3(0, ARM_Y, 20);
export const PAD_POINT = new THREE.Vector3(-170, 0, 110);
export const TOWER_HEIGHT = 146;
export const SUN_DIR = new THREE.Vector3(0.38, 0.055, -0.92).normalize();

export type World = {
  sunLight: THREE.DirectionalLight;
  envMap: THREE.Texture;
  /** 0 open .. 1 closed */
  setArms(closed: number): void;
  /** Lower the carriage a little after the catch (absorbing the load). */
  setArmDrop(m: number): void;
  update(t: number, dt: number, focus: THREE.Vector3, camera: THREE.Vector3): void;
  setGuide(visible: boolean, kind: "catch" | "pad"): void;
  clouds: THREE.Group;
};

function lattice(w: number, h: number, d: number, tex: THREE.Texture, cell = 9): THREE.Mesh {
  const geo = new THREE.BoxGeometry(w, h, d);
  // per-face uv scaling so lattice cells stay square
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const faces = [
    [d, h], [d, h], [w, d], [w, d], [w, h], [w, h],
  ];
  for (let f = 0; f < 6; f++) {
    for (let k = 0; k < 4; k++) {
      const i = f * 4 + k;
      uv.setXY(i, uv.getX(i) * Math.max(1, Math.round(faces[f][0] / cell)), uv.getY(i) * Math.max(1, Math.round(faces[f][1] / cell)));
    }
  }
  const mat = new THREE.MeshStandardMaterial({
    map: tex, alphaTest: 0.5, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.55,
  });
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export function buildWorld(scene: THREE.Scene, renderer: THREE.WebGLRenderer, lowEnd: boolean): World {
  // ---- sky + environment ----
  const sky = new Sky();
  sky.scale.setScalar(20000);
  const su = sky.material.uniforms;
  su.turbidity.value = 9;
  su.rayleigh.value = 3;
  su.mieCoefficient.value = 0.006;
  su.mieDirectionalG.value = 0.86;
  su.sunPosition.value.copy(SUN_DIR).multiplyScalar(1000);
  scene.add(sky);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(1000);
  envSky.material.uniforms.turbidity.value = 9;
  envSky.material.uniforms.rayleigh.value = 3;
  envSky.material.uniforms.mieCoefficient.value = 0.006;
  envSky.material.uniforms.mieDirectionalG.value = 0.86;
  envSky.material.uniforms.sunPosition.value.copy(SUN_DIR).multiplyScalar(1000);
  envScene.add(envSky);
  // warm ground bounce so steel isn't black underneath
  const groundBounce = new THREE.Mesh(
    new THREE.SphereGeometry(500, 16, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x5a4a3a, side: THREE.BackSide }),
  );
  envScene.add(groundBounce);
  const envMap = pmrem.fromScene(envScene, 0.02, 1, 5000).texture;
  scene.environment = envMap;
  scene.environmentIntensity = 0.9;

  scene.fog = new THREE.FogExp2(0xd9a47a, 0.00022);

  // ---- lights ----
  const hemi = new THREE.HemisphereLight(0xffd7b0, 0x6b5844, 0.6);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffc48a, 3.2);
  sun.position.copy(SUN_DIR).multiplyScalar(400);
  sun.castShadow = true;
  sun.shadow.mapSize.set(lowEnd ? 1024 : 2048, lowEnd ? 1024 : 2048);
  const sc = sun.shadow.camera;
  sc.left = -230; sc.right = 230; sc.top = 230; sc.bottom = -230; sc.near = 10; sc.far = 1200;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.6;
  sun.target.position.set(-60, 0, 40);
  scene.add(sun, sun.target);

  // ---- ground: dunes falling away into the sea ----
  const sandTex = T.sandTexture(3);
  sandTex.repeat.set(80, 80);
  const groundGeo = new THREE.PlaneGeometry(2400, 2400, 96, 96);
  groundGeo.rotateX(-Math.PI / 2);
  const gp = groundGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < gp.count; i++) {
    const x = gp.getX(i), z = gp.getZ(i);
    const r = Math.hypot(x + 50, z - 40);
    let y = Math.sin(x * 0.013) * Math.cos(z * 0.017) * 2.2 + Math.sin(x * 0.041 + z * 0.023) * 0.8;
    y = (y + 3.2) * THREE.MathUtils.smoothstep(r, 260, 420);
    // coastline to the east (+x) and north (-z)
    const coast = Math.max(x - 650, -z - 750, Math.hypot(x, z) - 1000);
    y -= THREE.MathUtils.clamp(coast * 0.06, 0, 8);
    gp.setY(i, y);
  }
  groundGeo.computeVertexNormals();
  const ground = new THREE.Mesh(groundGeo, new THREE.MeshStandardMaterial({ map: sandTex, roughness: 0.95, metalness: 0 }));
  ground.receiveShadow = true;
  scene.add(ground);

  // ---- ocean ----
  const waterNormal = T.waterNormalTexture(9);
  waterNormal.repeat.set(220, 220);
  const ocean = new THREE.Mesh(
    new THREE.PlaneGeometry(40000, 40000),
    new THREE.MeshStandardMaterial({
      color: 0x1d3a4a, roughness: 0.12, metalness: 0.1, normalMap: waterNormal, normalScale: new THREE.Vector2(0.5, 0.5),
    }),
  );
  ocean.rotation.x = -Math.PI / 2;
  ocean.position.y = -1.2;
  scene.add(ocean);

  // ---- concrete pad area ----
  const concrete = T.concreteTexture(5);
  concrete.repeat.set(14, 14);
  const padMat = new THREE.MeshStandardMaterial({ map: concrete, roughness: 0.9 });
  const apron = new THREE.Mesh(new THREE.BoxGeometry(160, 1, 140), padMat);
  apron.position.set(0, 0.0, 10);
  apron.receiveShadow = true;
  scene.add(apron);

  // ---- tower ----
  const latTex = T.latticeTexture();
  const tower = new THREE.Group();
  const towerBody = lattice(10, TOWER_HEIGHT, 10, latTex);
  towerBody.position.y = TOWER_HEIGHT / 2;
  tower.add(towerBody);
  const colMat = new THREE.MeshStandardMaterial({ color: 0x6e757d, metalness: 0.7, roughness: 0.45 });
  for (const [x, z] of [[-5, -5], [5, -5], [-5, 5], [5, 5]]) {
    const c = new THREE.Mesh(new THREE.BoxGeometry(1, TOWER_HEIGHT, 1), colMat);
    c.position.set(x, TOWER_HEIGHT / 2, z);
    c.castShadow = true;
    tower.add(c);
  }
  // crane + lightning mast on top
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.6, 18, 8), colMat);
  mast.position.set(2, TOWER_HEIGHT + 9, -2);
  tower.add(mast);
  const crane = lattice(3, 3, 30, latTex, 3);
  crane.position.set(0, TOWER_HEIGHT + 1.5, 8);
  tower.add(crane);
  // red aviation lights
  const redMat = new THREE.MeshBasicMaterial({ color: 0xff2a1a });
  const redLights: THREE.Mesh[] = [];
  for (const y of [TOWER_HEIGHT + 18, TOWER_HEIGHT, 100, 50]) {
    for (const [x, z] of [[-5.4, -5.4], [5.4, 5.4]]) {
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.6, 8, 6), redMat);
      l.position.set(y > TOWER_HEIGHT ? 2 : x, y, y > TOWER_HEIGHT ? -2 : z);
      tower.add(l);
      redLights.push(l);
    }
  }
  // floodlights
  const floodMat = new THREE.MeshBasicMaterial({ color: 0xfff1d6 });
  for (let i = 0; i < 6; i++) {
    const f = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.8, 0.3), floodMat);
    f.position.set(-3 + (i % 3) * 3, 30 + Math.floor(i / 3) * 50, 5.4);
    tower.add(f);
  }
  scene.add(tower);

  // ---- carriage + chopsticks ----
  const carriage = new THREE.Group();
  carriage.position.y = ARM_Y;
  const carMat = new THREE.MeshStandardMaterial({ color: 0x5f666e, metalness: 0.7, roughness: 0.5 });
  const car = new THREE.Mesh(new THREE.BoxGeometry(12.5, 8, 12.5), carMat);
  car.position.y = -2;
  car.castShadow = true;
  carriage.add(car);
  const ARM_LEN = 32;
  const makeArm = (side: number) => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 5.6, 0, 6);
    const arm = lattice(1.8, 3.6, ARM_LEN, latTex, 3.6);
    arm.position.set(0, -1.8, ARM_LEN / 2);
    pivot.add(arm);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.6, ARM_LEN), carMat);
    rail.position.set(0, 0.2, ARM_LEN / 2);
    rail.castShadow = true;
    pivot.add(rail);
    // catch shoe the booster hardpoint lands on
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.8, 4), new THREE.MeshStandardMaterial({ color: 0xd9a400, roughness: 0.6 }));
    shoe.position.set(-side * 1.2, 0.35, 14);
    pivot.add(shoe);
    // arm tip light
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 6), redMat);
    tip.position.set(0, 0.8, ARM_LEN);
    pivot.add(tip);
    carriage.add(pivot);
    return pivot;
  };
  const armL = makeArm(-1);
  const armR = makeArm(1);
  scene.add(carriage);
  const OPEN = 0.32;
  const setArms = (closed: number) => {
    const a = OPEN * (1 - closed);
    armL.rotation.y = -a;
    armR.rotation.y = a;
  };
  setArms(0);

  // ---- launch mount (OLM) under the catch point ----
  const olm = new THREE.Group();
  olm.position.set(CATCH_POINT.x, 0, CATCH_POINT.z);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(8, 1.2, 10, 40), carMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 21;
  ring.castShadow = true;
  olm.add(ring);
  const legMat = new THREE.MeshStandardMaterial({ map: concrete, roughness: 0.85, color: 0xb8b2a8 });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const leg = new THREE.Mesh(new THREE.BoxGeometry(2.6, 21, 2.6), legMat);
    leg.position.set(Math.cos(a) * 9, 10.5, Math.sin(a) * 9);
    leg.castShadow = true;
    olm.add(leg);
  }
  const deflector = new THREE.Mesh(new THREE.CylinderGeometry(7, 8, 1.2, 32), new THREE.MeshStandardMaterial({ color: 0x3c3f44, metalness: 0.8, roughness: 0.4 }));
  deflector.position.y = 1;
  olm.add(deflector);
  scene.add(olm);

  // ---- tank farm ----
  const tankMat = new THREE.MeshStandardMaterial({ map: T.steelTexture(6, 0, 21), metalness: 0.85, roughness: 0.3 });
  const tankGeo = new THREE.CylinderGeometry(4.5, 4.5, 30, 24);
  for (let i = 0; i < 8; i++) {
    const t = new THREE.Mesh(tankGeo, tankMat);
    t.position.set(90 + (i % 4) * 11, 15, -50 - Math.floor(i / 4) * 12);
    t.castShadow = true;
    t.receiveShadow = true;
    scene.add(t);
  }
  const sphereTank = new THREE.Mesh(new THREE.SphereGeometry(9, 24, 16), tankMat);
  sphereTank.position.set(140, 12, -20);
  sphereTank.castShadow = true;
  scene.add(sphereTank);

  // ---- distant high bay + second tower silhouette ----
  const bayMat = new THREE.MeshStandardMaterial({ color: 0xd8dade, roughness: 0.7, metalness: 0.2 });
  const bay = new THREE.Mesh(new THREE.BoxGeometry(40, 85, 60), bayMat);
  bay.position.set(-80, 42.5, -420);
  scene.add(bay);
  const bay2 = new THREE.Mesh(new THREE.BoxGeometry(30, 60, 40), bayMat);
  bay2.position.set(-30, 30, -440);
  scene.add(bay2);
  const tower2 = lattice(10, 140, 10, latTex);
  tower2.position.set(380, 70, -260);
  scene.add(tower2);

  // ---- ship landing pad ----
  const pad = new THREE.Group();
  pad.position.copy(PAD_POINT);
  const padDisk = new THREE.Mesh(new THREE.CylinderGeometry(22, 23, 1.2, 48), padMat);
  padDisk.position.y = 0.4;
  padDisk.receiveShadow = true;
  pad.add(padDisk);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffd28a });
  const padRing = new THREE.Mesh(new THREE.TorusGeometry(14, 0.25, 6, 64), ringMat);
  padRing.rotation.x = Math.PI / 2;
  padRing.position.y = 1.1;
  pad.add(padRing);
  // painted X
  const paint = new THREE.MeshStandardMaterial({ color: 0xf2efe8, roughness: 0.8 });
  for (const a of [Math.PI / 4, -Math.PI / 4]) {
    const s = new THREE.Mesh(new THREE.BoxGeometry(18, 0.1, 1.6), paint);
    s.rotation.y = a;
    s.position.y = 1.05;
    pad.add(s);
  }
  // edge lights
  const padLightMat = new THREE.MeshBasicMaterial({ color: 0xffb347 });
  const padLights: THREE.Mesh[] = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.45, 8, 6), padLightMat);
    l.position.set(Math.cos(a) * 21, 1.3, Math.sin(a) * 21);
    pad.add(l);
    padLights.push(l);
  }
  scene.add(pad);

  // ---- guidance: target ring at the catch point / pad ----
  const guideMat = new THREE.MeshBasicMaterial({ color: 0x46e8ff, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending });
  const guide = new THREE.Mesh(new THREE.TorusGeometry(4.5, 0.18, 6, 48), guideMat);
  guide.rotation.x = Math.PI / 2;
  guide.visible = false;
  scene.add(guide);
  const beamMat = new THREE.MeshBasicMaterial({ color: 0x46e8ff, transparent: true, opacity: 0.12, depthWrite: false, blending: THREE.AdditiveBlending });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 1, 6, 1, true), beamMat);
  beam.visible = false;
  scene.add(beam);
  let guideKind: "catch" | "pad" = "catch";

  // ---- clouds ----
  const clouds = new THREE.Group();
  const cloudTexes = [T.puffTexture(31, 22), T.puffTexture(47, 26), T.puffTexture(59, 18)];
  const cloudCount = lowEnd ? 26 : 44;
  for (let i = 0; i < cloudCount; i++) {
    const m = new THREE.SpriteMaterial({
      map: cloudTexes[i % 3], color: new THREE.Color().setHSL(0.07, 0.45, 0.82 + Math.random() * 0.1),
      transparent: true, opacity: 0.75, depthWrite: false, fog: false,
    });
    const s = new THREE.Sprite(m);
    const a = Math.random() * Math.PI * 2;
    const r = 120 + Math.random() * 1400;
    s.position.set(Math.cos(a) * r, 700 + Math.random() * 500, Math.sin(a) * r);
    const sz = 220 + Math.random() * 320;
    s.scale.set(sz * 1.6, sz, 1);
    clouds.add(s);
  }
  scene.add(clouds);

  let blink = 0;
  return {
    sunLight: sun,
    envMap,
    setArms,
    setArmDrop(m: number) {
      carriage.position.y = ARM_Y - m;
    },
    clouds,
    setGuide(visible: boolean, kind: "catch" | "pad") {
      guide.visible = beam.visible = visible;
      guideKind = kind;
      if (kind === "catch") {
        guide.position.copy(CATCH_POINT);
        guide.scale.setScalar(1);
        beam.scale.set(1, 900, 1);
        beam.position.set(CATCH_POINT.x, CATCH_POINT.y + 450, CATCH_POINT.z);
      } else {
        guide.position.set(PAD_POINT.x, 1.3, PAD_POINT.z);
        guide.scale.setScalar(14 / 4.5);
        beam.scale.set(1, 1200, 1);
        beam.position.set(PAD_POINT.x, 600, PAD_POINT.z);
      }
    },
    update(t: number, dt: number, focus: THREE.Vector3, camera: THREE.Vector3) {
      for (const c of clouds.children as THREE.Sprite[]) {
        const d = c.position.distanceTo(camera);
        c.material.opacity = 0.75 * THREE.MathUtils.smoothstep(d, c.scale.x * 0.45, c.scale.x * 1.1);
      }
      blink += dt;
      const on = Math.sin(blink * 3) > 0.2;
      for (const l of redLights) l.visible = on;
      for (let i = 0; i < padLights.length; i++) {
        padLights[i].visible = ((blink * 8 - i) % 16 + 16) % 16 < 10;
      }
      waterNormal.offset.set(t * 0.004, t * 0.0025);
      const pulse = 0.4 + 0.25 * Math.sin(t * 4);
      guideMat.opacity = pulse;
      if (guideKind === "pad") guide.rotation.z = t * 0.3;
      // keep shadows centred on the action near the ground
      sun.target.position.set(focus.x * 0.5 - 40, 0, focus.z * 0.5 + 40);
      sun.position.copy(sun.target.position).addScaledVector(SUN_DIR, 400);
    },
  };
}
