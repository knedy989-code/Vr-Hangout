import * as THREE from 'three';
import type { SceneMaterials } from './materials';
import type { ProceduralTextureSet } from './textures';
import { baseplateHeightAt } from './tagArena';
import { mergeMeshesByMaterial } from './mergeUtils';

/** Deterministic PRNG for repeatable, clean island placement. */
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Canonical plateau / baseplate surface height so every tree, stone, lantern, and avatar sits flush. */
export function groundHeightAt(x: number, z: number): number {
  if (x >= 22) {
    return baseplateHeightAt(x, z);
  }
  const r = Math.hypot(x, z);
  // Central sanctuary dais is level at y = 0.0
  if (r < 4.55) {
    return 0.0;
  }
  const gentleRoll =
    Math.sin(x * 0.42 + 0.3) * 0.14 +
    Math.cos(z * 0.38 - 0.5) * 0.13 +
    Math.sin((x + z) * 0.25) * 0.09;
  const edgeBlend = THREE.MathUtils.smoothstep(r, 4.55, 6.2);
  // Slight rim taper near cliff drop-off
  const rimDrop = THREE.MathUtils.smoothstep(r, 7.6, 9.6) * -0.45;
  return gentleRoll * edgeBlend + rimDrop;
}

export interface IslandSystem {
  group: THREE.Group;
  cloudsGroup: THREE.Group;
  update: (elapsed: number, dt: number, lanternGlow: number) => void;
  dispose: () => void;
}

function createTreeGroup(
  mats: SceneMaterials,
  rng: () => number,
  scale = 1,
): THREE.Group {
  const tree = new THREE.Group();
  const leanX = (rng() - 0.5) * 0.5;
  const leanZ = (rng() - 0.5) * 0.5;
  const height = 2.6 + rng() * 0.9;

  // Curved trunk via TubeGeometry
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.15, 0),
    new THREE.Vector3(leanX * 0.35, height * 0.35, leanZ * 0.35),
    new THREE.Vector3(leanX * 0.85, height * 0.72, leanZ * 0.65),
    new THREE.Vector3(leanX, height, leanZ),
  ]);
  const trunkGeo = new THREE.TubeGeometry(curve, 12, 0.22, 8, false);
  const trunkPos = trunkGeo.attributes.position;
  // Taper trunk upward cleanly
  for (let i = 0; i < trunkPos.count; i++) {
    const py = trunkPos.getY(i);
    const t = THREE.MathUtils.clamp(py / height, 0, 1);
    const taper = THREE.MathUtils.lerp(1.28, 0.48, t);
    const center = curve.getPoint(t);
    trunkPos.setXYZ(
      i,
      center.x + (trunkPos.getX(i) - center.x) * taper,
      py,
      center.z + (trunkPos.getZ(i) - center.z) * taper,
    );
  }
  trunkGeo.computeVertexNormals();
  const trunk = new THREE.Mesh(trunkGeo, mats.bark);
  trunk.castShadow = true;
  trunk.receiveShadow = true;
  tree.add(trunk);

  // Flared root buttresses sitting flush on the ground
  const rootGeo = new THREE.ConeGeometry(0.16, 0.75, 6);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + rng() * 0.5;
    const root = new THREE.Mesh(rootGeo, mats.bark);
    root.position.set(Math.cos(a) * 0.28, 0.12, Math.sin(a) * 0.28);
    root.rotation.z = -Math.cos(a) * 0.65;
    root.rotation.x = Math.sin(a) * 0.65;
    root.castShadow = true;
    tree.add(root);
  }

  // Secondary branch
  const bCurve = new THREE.CatmullRomCurve3([
    curve.getPoint(0.58),
    curve.getPoint(0.68).add(new THREE.Vector3(0.55, 0.25, -0.35)),
    curve.getPoint(0.75).add(new THREE.Vector3(0.92, 0.52, -0.5)),
  ]);
  const branch = new THREE.Mesh(
    new THREE.TubeGeometry(bCurve, 6, 0.085, 6, false),
    mats.bark,
  );
  branch.castShadow = true;
  tree.add(branch);

  // Multi-tiered sculpted foliage puffs (icosahedron clusters)
  const canopyOffsets: Array<[number, number, number, number, boolean]> = [
    [leanX, height + 0.35, leanZ, 1.15, false],
    [leanX - 0.68, height + 0.08, leanZ + 0.35, 0.85, false],
    [leanX + 0.65, height + 0.12, leanZ - 0.28, 0.82, true],
    [leanX + 0.18, height + 0.88, leanZ + 0.22, 0.76, true],
    [leanX + 0.92, height - 0.12, leanZ - 0.45, 0.62, false],
    [leanX - 0.38, height + 0.58, leanZ - 0.48, 0.68, true],
  ];
  const puffGeo = new THREE.IcosahedronGeometry(1, 1);
  canopyOffsets.forEach(([ox, oy, oz, rad, accent]) => {
    const puff = new THREE.Mesh(puffGeo, accent ? mats.foliageAccent : mats.foliage);
    puff.position.set(ox, oy, oz);
    puff.scale.set(rad * 1.12, rad * 0.78, rad * 1.05);
    puff.rotation.set(rng() * Math.PI, rng() * Math.PI, 0);
    puff.castShadow = true;
    puff.receiveShadow = true;
    tree.add(puff);
  });

  tree.scale.setScalar(scale);
  return tree;
}

function createToriiGate(mats: SceneMaterials): THREE.Group {
  const gate = new THREE.Group();

  // Stone base pedestals (flush at y = 0)
  const baseGeo = new THREE.CylinderGeometry(0.32, 0.38, 0.42, 12);
  [-1.65, 1.65].forEach((x) => {
    const base = new THREE.Mesh(baseGeo, mats.stoneLantern);
    base.position.set(x, 0.16, 0);
    base.castShadow = true;
    base.receiveShadow = true;
    gate.add(base);
  });

  // Twin slightly-angled pillars (hashira)
  const pillarGeo = new THREE.CylinderGeometry(0.16, 0.21, 3.85, 12);
  [-1.65, 1.65].forEach((x, idx) => {
    const p = new THREE.Mesh(pillarGeo, mats.woodRed);
    p.position.set(x, 2.05, 0);
    p.rotation.z = idx === 0 ? -0.045 : 0.045;
    p.castShadow = true;
    p.receiveShadow = true;
    gate.add(p);
  });

  // Lower horizontal tie beam (nuki)
  const nuki = new THREE.Mesh(new THREE.BoxGeometry(4.45, 0.22, 0.22), mats.woodRed);
  nuki.position.set(0, 3.12, 0);
  nuki.castShadow = true;
  gate.add(nuki);

  // Upper lintel (kasagi) with gentle upturned curve
  const lintelCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-2.65, 4.12, 0),
    new THREE.Vector3(-1.35, 3.88, 0),
    new THREE.Vector3(0, 3.84, 0),
    new THREE.Vector3(1.35, 3.88, 0),
    new THREE.Vector3(2.65, 4.12, 0),
  ]);
  const kasagi = new THREE.Mesh(
    new THREE.TubeGeometry(lintelCurve, 20, 0.19, 8, false),
    mats.porcelainDark,
  );
  kasagi.scale.set(1, 0.72, 1.35);
  kasagi.position.y = 1.05;
  kasagi.castShadow = true;
  gate.add(kasagi);

  // Red under-beam beneath kasagi
  const shimaki = new THREE.Mesh(new THREE.BoxGeometry(4.85, 0.2, 0.32), mats.woodRed);
  shimaki.position.set(0, 3.68, 0);
  shimaki.castShadow = true;
  gate.add(shimaki);

  // Central carved plaque (gakuzuka) with brass rim
  const plaque = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.64, 0.12), mats.porcelainDark);
  plaque.position.set(0, 3.42, 0.04);
  gate.add(plaque);
  const plaqueFrame = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.72, 0.08), mats.brass);
  plaqueFrame.position.set(0, 3.42, 0.02);
  gate.add(plaqueFrame);

  return gate;
}

function createStoneLantern(
  mats: SceneMaterials,
  emberMat: THREE.MeshStandardMaterial,
  glowMat: THREE.MeshBasicMaterial,
): THREE.Group {
  const g = new THREE.Group();

  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.46, 0.22, 6), mats.stoneLantern);
  plinth.position.y = 0.08;
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  g.add(plinth);

  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.85, 6), mats.stoneLantern);
  post.position.y = 0.58;
  post.castShadow = true;
  g.add(post);

  const tray = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.2, 0.18, 6), mats.stoneLantern);
  tray.position.y = 1.04;
  tray.castShadow = true;
  g.add(tray);

  const firebox = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.34, 6), emberMat);
  firebox.position.y = 1.28;
  g.add(firebox);

  // Corner stone pillars framing the glowing firebox
  const colGeo = new THREE.BoxGeometry(0.06, 0.36, 0.06);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const col = new THREE.Mesh(colGeo, mats.stoneLantern);
    col.position.set(Math.cos(a) * 0.21, 1.28, Math.sin(a) * 0.21);
    g.add(col);
  }

  const roof = new THREE.Mesh(new THREE.ConeGeometry(0.56, 0.36, 6), mats.stoneLantern);
  roof.position.y = 1.62;
  roof.castShadow = true;
  g.add(roof);

  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), mats.stoneLantern);
  finial.position.y = 1.84;
  g.add(finial);

  // Warm additive ground pool (zero dynamic PointLight fragment shader overhead!)
  const glowPool = new THREE.Mesh(new THREE.CircleGeometry(1.75, 16), glowMat);
  glowPool.rotation.x = -Math.PI / 2;
  glowPool.position.y = 0.05;
  g.add(glowPool);

  return g;
}

export function createFloatingIsland(
  mats: SceneMaterials,
  tex: ProceduralTextureSet,
  isSoftwareGl: boolean,
): IslandSystem {
  const rng = mulberry32(777);
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // 1. Sculpted underside rocky spire (inverted jagged cone)
  const spireGeo = new THREE.CylinderGeometry(9.2, 0.8, 12.2, 24, 9, false);
  const spPos = spireGeo.attributes.position;
  for (let i = 0; i < spPos.count; i++) {
    const x = spPos.getX(i);
    const y = spPos.getY(i);
    const z = spPos.getZ(i);
    const normY = THREE.MathUtils.clamp((y + 6.1) / 12.2, 0, 1); // 0 bottom tip, 1 top edge
    const angle = Math.atan2(z, x);
    // Natural rocky crag ridges curving into a tapered floating spire
    const profileCurve = Math.pow(normY, 0.62);
    const ridge =
      1 +
      Math.sin(angle * 5.0 + normY * 3.1) * 0.14 +
      Math.cos(angle * 8.0 - normY * 4.5) * 0.08 +
      (Math.sin(i * 12.3) * 0.04);
    const targetR = normY < 0.03 ? 0.25 : 9.15 * profileCurve * ridge;
    const curR = Math.hypot(x, z);
    if (curR > 0.001) {
      const s = targetR / curR;
      spPos.setXYZ(i, x * s, y, z * s);
    }
  }
  const freezeStatic = (obj: THREE.Object3D) => {
    obj.updateMatrix();
    obj.matrixAutoUpdate = false;
    for (let i = 0; i < obj.children.length; i++) {
      freezeStatic(obj.children[i]);
    }
  };

  spireGeo.computeVertexNormals();
  const spire = new THREE.Mesh(spireGeo, mats.cliff);
  spire.position.y = -6.35;
  spire.receiveShadow = true;
  spire.castShadow = true;
  freezeStatic(spire);
  group.add(spire);
  disposables.push(spireGeo);

  // 2. Grassy top cap plateau matching groundHeightAt(x, z)
  const topGeo = new THREE.CylinderGeometry(9.55, 9.15, 0.68, 36, 1, false);
  // Tessellate cap radially via a custom disc so height roll is silky smooth
  const discGeo = new THREE.CircleGeometry(9.55, 48);
  discGeo.rotateX(-Math.PI / 2);
  const posAttr = discGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    const r = Math.hypot(x, z);
    const angle = Math.atan2(z, x);
    const edgeWobble = r > 7.2 ? (Math.sin(angle * 5.0 + 3.1) * 0.35 + Math.cos(angle * 8.0 - 4.5) * 0.22) * (r / 9.55) : 0;
    const nx = x + Math.cos(angle) * edgeWobble;
    const nz = z + Math.sin(angle) * edgeWobble;
    posAttr.setXYZ(i, nx, groundHeightAt(nx, nz), nz);
  }
  discGeo.computeVertexNormals();
  const topGrass = new THREE.Mesh(discGeo, mats.grass);
  topGrass.receiveShadow = true;
  freezeStatic(topGrass);
  group.add(topGrass);
  disposables.push(discGeo);

  // Beveled grass overhang rim skirt so the cliff-to-meadow transition looks thick and lush
  const rimGeo = new THREE.CylinderGeometry(9.62, 9.05, 0.72, 32, 1, true);
  const rPos = rimGeo.attributes.position;
  for (let i = 0; i < rPos.count; i++) {
    const x = rPos.getX(i);
    const y = rPos.getY(i);
    const z = rPos.getZ(i);
    const angle = Math.atan2(z, x);
    const wobble = Math.sin(angle * 5.0 + 3.1) * 0.35 + Math.cos(angle * 8.0 - 4.5) * 0.22;
    const curR = Math.hypot(x, z);
    const nr = curR + wobble;
    const s = nr / curR;
    const drop = y < 0 ? Math.sin(angle * 7.0) * 0.22 : 0;
    rPos.setXYZ(i, x * s, y + drop, z * s);
  }
  rimGeo.computeVertexNormals();
  const grassSkirt = new THREE.Mesh(rimGeo, mats.grassEdge);
  grassSkirt.position.y = -0.45;
  grassSkirt.receiveShadow = true;
  freezeStatic(grassSkirt);
  group.add(grassSkirt);
  disposables.push(rimGeo, topGeo);

  // Collect static surface structures (dais rim + steps + torii + lanterns + trees + boulders) and merge by material
  const staticMeshes: THREE.Mesh[] = [];
  const collectMeshes = (obj: THREE.Object3D) => {
    obj.updateMatrixWorld(true);
    obj.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        staticMeshes.push(child as THREE.Mesh);
      }
    });
  };

  // 3. Central Carved Sandstone Sanctuary Dais (where players spawn & hang out)
  const daisOuter = new THREE.Mesh(new THREE.CylinderGeometry(4.65, 4.92, 0.22, 40), mats.daisTrim);
  daisOuter.position.y = -0.02;
  daisOuter.receiveShadow = true;
  daisOuter.castShadow = true;
  staticMeshes.push(daisOuter);

  const daisTop = new THREE.Mesh(new THREE.CylinderGeometry(4.42, 4.46, 0.08, 48), mats.dais);
  daisTop.position.y = 0.085;
  daisTop.receiveShadow = true;
  freezeStatic(daisTop);
  group.add(daisTop);
  disposables.push(daisTop.geometry);

  // Brass inlay ring around the dais edge (offset vertically so zero Z-fighting)
  const brassRing = new THREE.Mesh(
    new THREE.TorusGeometry(4.43, 0.04, 10, 64),
    mats.brass,
  );
  brassRing.rotation.x = Math.PI / 2;
  brassRing.position.y = 0.125;
  staticMeshes.push(brassRing);

  // 4. Stepped stone path leading back to the Torii Gate
  const stepGeo = new THREE.BoxGeometry(1.65, 0.1, 0.72);
  for (let i = 0; i < 4; i++) {
    const z = -4.95 - i * 0.68;
    const step = new THREE.Mesh(stepGeo, mats.daisTrim);
    step.position.set(0, groundHeightAt(0, z) + 0.04, z);
    step.rotation.y = (i % 2 === 0 ? 1 : -1) * 0.04;
    step.receiveShadow = true;
    step.castShadow = true;
    staticMeshes.push(step);
  }

  // Torii Gate framing the rear northern rim
  const torii = createToriiGate(mats);
  const toriiZ = -6.9;
  torii.position.set(0, groundHeightAt(0, toriiZ), toriiZ);
  collectMeshes(torii);

  // 5. Four Stone Lanterns flanking the sanctuary entrance (shared ember + warm glow pool, zero PointLights)
  const lanternEmberMat = new THREE.MeshStandardMaterial({
    color: 0xffe4a8,
    emissive: 0xffa842,
    emissiveIntensity: 1.4,
    roughness: 0.3,
  });
  const lanternGlowMat = new THREE.MeshBasicMaterial({
    map: tex.softGlowMap,
    color: 0xffb454,
    transparent: true,
    opacity: 0.28,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  disposables.push(lanternEmberMat, lanternGlowMat);

  const lanternCoords: Array<[number, number]> = [
    [-2.85, -4.3],
    [2.85, -4.3],
    [-4.95, 1.4],
    [4.95, 1.4],
  ];
  lanternCoords.forEach(([lx, lz], idx) => {
    const lanternGroup = createStoneLantern(mats, lanternEmberMat, lanternGlowMat);
    lanternGroup.position.set(lx, groundHeightAt(lx, lz), lz);
    lanternGroup.rotation.y = idx * 0.4;
    collectMeshes(lanternGroup);
  });

  // 6. Stylized Multi-Part Trees seated flush on groundHeightAt(x, z)
  const treePlacements: Array<[number, number, number, number]> = [
    [-5.8, -3.5, 1.08, 0.5],
    [5.75, -3.9, 0.96, 1.8],
    [-6.15, 2.7, 0.88, 3.4],
  ];
  treePlacements.forEach(([tx, tz, sc, rot]) => {
    const tree = createTreeGroup(mats, rng, sc);
    tree.position.set(tx, groundHeightAt(tx, tz) - 0.04, tz);
    tree.rotation.y = rot;
    collectMeshes(tree);
  });

  // 7. Spring Pool & Cascading Waterfall pouring off the right-side rim
  const poolShape = new THREE.Shape();
  poolShape.absellipse(0, 0, 1.85, 1.25, 0, Math.PI * 2, false, 0);
  const poolGeo = new THREE.ShapeGeometry(poolShape, 24);
  poolGeo.rotateX(-Math.PI / 2);
  const poolMesh = new THREE.Mesh(poolGeo, mats.water);
  poolMesh.position.set(6.45, groundHeightAt(6.45, 2.35) + 0.04, 2.35);
  poolMesh.renderOrder = 2;
  freezeStatic(poolMesh);
  group.add(poolMesh);

  // Waterfall curtain dropping smoothly off the right island cliff
  const fallCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(7.9, groundHeightAt(7.9, 2.35) + 0.03, 2.35),
    new THREE.Vector3(8.95, -0.3, 2.45),
    new THREE.Vector3(9.45, -3.4, 2.55),
    new THREE.Vector3(9.6, -9.8, 2.6),
  ]);
  const fallGeo = new THREE.TubeGeometry(fallCurve, 18, 0.56, 8, false);
  fallGeo.scale(1, 1, 1.65);
  // Adjust Z back because scaling shifted centroid slightly
  fallGeo.translate(0, 0, -1.6);
  const waterfall = new THREE.Mesh(fallGeo, mats.water);
  waterfall.renderOrder = 3;
  freezeStatic(waterfall);
  group.add(waterfall);

  // 8. Large mossy boulders around perimeter
  const boulderGeo = new THREE.DodecahedronGeometry(0.65, 1);
  const boulderCoords: Array<[number, number, number]> = [
    [-4.3, -5.9, 1.1],
    [4.4, -5.7, 1.25],
    [5.3, 3.6, 0.9],
    [7.5, 1.1, 0.85],
    [-6.9, 0.3, 1.05],
    [-3.1, 6.4, 0.82],
    [3.4, 6.1, 0.95],
  ];
  boulderCoords.forEach(([bx, bz, s]) => {
    const b = new THREE.Mesh(boulderGeo, mats.rock);
    b.position.set(bx, groundHeightAt(bx, bz) + 0.14 * s, bz);
    b.scale.set(s * (0.9 + rng() * 0.4), s * (0.65 + rng() * 0.3), s * (0.9 + rng() * 0.35));
    b.rotation.set(rng() * 0.5, rng() * Math.PI, rng() * 0.4);
    b.castShadow = true;
    b.receiveShadow = true;
    staticMeshes.push(b);
  });

  const mergedStatic = mergeMeshesByMaterial(staticMeshes, true);
  group.add(mergedStatic.group);
  disposables.push(...mergedStatic.geometries);

  // 9. Instanced Grass Tufts & Wildflowers with ±15% scale + color variation
  const bladeGeo = new THREE.ConeGeometry(0.08, 0.42, 4);
  bladeGeo.translate(0, 0.21, 0);
  const bladeCount = 260;
  const grassInst = new THREE.InstancedMesh(bladeGeo, mats.foliage, bladeCount);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let placed = 0;
  for (let i = 0; i < 650 && placed < bladeCount; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = 4.95 + rng() * 3.85;
    const gx = Math.cos(ang) * rad;
    const gz = Math.sin(ang) * rad;
    // Skip central walkway and spring pool
    if (Math.abs(gx) < 1.3 && gz < -4.4) continue;
    if (Math.hypot(gx - 6.45, gz - 2.35) < 2.1) continue;
    const gy = groundHeightAt(gx, gz);
    dummy.position.set(gx, gy - 0.02, gz);
    dummy.rotation.set((rng() - 0.5) * 0.28, rng() * Math.PI * 2, (rng() - 0.5) * 0.28);
    const s = 0.85 + rng() * 0.45;
    dummy.scale.set(s, s * (0.85 + rng() * 0.45), s);
    dummy.updateMatrix();
    grassInst.setMatrixAt(placed, dummy.matrix);
    color.setHSL(0.26 + (rng() - 0.5) * 0.04, 0.42 + rng() * 0.16, 0.38 + rng() * 0.16);
    grassInst.setColorAt(placed, color);
    placed += 1;
  }
  grassInst.count = placed;
  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  grassInst.computeBoundingSphere();
  grassInst.receiveShadow = true;
  group.add(grassInst);

  // Small wildflower blossoms scattered in the meadow
  const flowerGeo = new THREE.DodecahedronGeometry(0.085, 0);
  const flowerMat = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.0 });
  const flowerCount = 64;
  const flowerInst = new THREE.InstancedMesh(flowerGeo, flowerMat, flowerCount);
  const flowerPalette = [0xfef08a, 0xfda4af, 0xfafaf9, 0xbae6fd, 0xfcd34d];
  let fPlaced = 0;
  for (let i = 0; i < 200 && fPlaced < flowerCount; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = 5.1 + rng() * 3.4;
    const fx = Math.cos(ang) * rad;
    const fz = Math.sin(ang) * rad;
    if (Math.abs(fx) < 1.35 && fz < -4.4) continue;
    if (Math.hypot(fx - 6.45, fz - 2.35) < 2.1) continue;
    dummy.position.set(fx, groundHeightAt(fx, fz) + 0.18, fz);
    dummy.rotation.set(0, rng() * Math.PI, 0);
    dummy.scale.setScalar(0.8 + rng() * 0.5);
    dummy.updateMatrix();
    flowerInst.setMatrixAt(fPlaced, dummy.matrix);
    color.setHex(flowerPalette[Math.floor(rng() * flowerPalette.length)]);
    flowerInst.setColorAt(fPlaced, color);
    fPlaced += 1;
  }
  flowerInst.count = fPlaced;
  flowerInst.instanceMatrix.needsUpdate = true;
  if (flowerInst.instanceColor) flowerInst.instanceColor.needsUpdate = true;
  flowerInst.computeBoundingSphere();
  group.add(flowerInst);

  // 10. Orbiting Floating Satellite Rocks & Glowing Levitation Crystals
  interface OrbitRock {
    pivot: THREE.Group;
    baseY: number;
    phase: number;
    orbitAngle: number;
    orbitRadius: number;
    orbitSpeed: number;
  }
  const orbitRocks: OrbitRock[] = [];
  const shardGeo = new THREE.OctahedronGeometry(0.45, 0);
  const miniRockGeo = new THREE.DodecahedronGeometry(0.75, 0);

  for (let i = 0; i < 6; i++) {
    const pivot = new THREE.Group();
    const angle = (i / 6) * Math.PI * 2 + 0.35;
    const radius = 11.4 + rng() * 3.2;
    const baseY = -1.8 + (rng() - 0.5) * 4.2;

    const rMesh = new THREE.Mesh(miniRockGeo, mats.cliff);
    const sc = 0.55 + rng() * 0.75;
    rMesh.scale.set(sc * 1.15, sc * 0.78, sc);
    rMesh.rotation.set(rng() * Math.PI, rng() * Math.PI, 0);
    pivot.add(rMesh);

    // Top crystal spire embedded in the floating rock
    const cry = new THREE.Mesh(shardGeo, mats.crystal);
    cry.position.y = sc * 0.55;
    cry.scale.set(sc * 0.55, sc * 1.25, sc * 0.55);
    pivot.add(cry);

    pivot.position.set(Math.cos(angle) * radius, baseY, Math.sin(angle) * radius);
    group.add(pivot);
    orbitRocks.push({
      pivot,
      baseY,
      phase: rng() * Math.PI * 2,
      orbitAngle: angle,
      orbitRadius: radius,
      orbitSpeed: (0.04 + rng() * 0.04) * (i % 2 === 0 ? 1 : -1),
    });
  }

  // Central under-island levitation crystal cluster
  const coreCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.15, 0), mats.crystal);
  coreCrystal.position.set(0, -13.2, 0);
  coreCrystal.scale.set(0.85, 1.9, 0.85);
  group.add(coreCrystal);

  // 11. Layered Drifting Stylized Sky Clouds (each cloud merged into 1 draw call!)
  const cloudsGroup = new THREE.Group();
  const cloudPuffGeo = new THREE.IcosahedronGeometry(1, 1);
  interface CloudData {
    mesh: THREE.Group;
    angle: number;
    radius: number;
    speed: number;
    y: number;
  }
  const clouds: CloudData[] = [];
  for (let i = 0; i < 10; i++) {
    const puffs = 3 + Math.floor(rng() * 3);
    const puffMeshes: THREE.Mesh[] = [];
    for (let p = 0; p < puffs; p++) {
      const m = new THREE.Mesh(cloudPuffGeo, mats.cloud);
      const sx = 1.8 + rng() * 2.2;
      const sy = 0.75 + rng() * 0.85;
      const sz = 1.5 + rng() * 1.8;
      m.scale.set(sx, sy, sz);
      m.position.set((p - puffs / 2) * 2.1, (rng() - 0.5) * 0.65, (rng() - 0.5) * 1.2);
      puffMeshes.push(m);
    }
    const mergedCloud = mergeMeshesByMaterial(puffMeshes, false);
    disposables.push(...mergedCloud.geometries);
    const c = mergedCloud.group;
    c.matrixAutoUpdate = true;

    const radius = 26 + rng() * 26;
    const angle = (i / 10) * Math.PI * 2 + rng() * 0.4;
    const y = -8 + rng() * 22;
    c.position.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
    c.lookAt(0, y, 0);
    cloudsGroup.add(c);
    clouds.push({ mesh: c, angle, radius, speed: 0.008 + rng() * 0.012, y });
  }

  // 12. Golden drifting pollen motes + waterfall mist particles
  const moteCount = isSoftwareGl ? 60 : 120;
  const motePositions = new Float32Array(moteCount * 3);
  const moteBaseY = new Float32Array(moteCount);
  for (let i = 0; i < moteCount; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = rng() * 9.8;
    motePositions[i * 3] = Math.cos(ang) * rad;
    const py = 0.6 + rng() * 5.2;
    motePositions[i * 3 + 1] = py;
    moteBaseY[i] = py;
    motePositions[i * 3 + 2] = Math.sin(ang) * rad;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
  const moteMat = new THREE.PointsMaterial({
    map: tex.softGlowMap,
    color: 0xffeeb5,
    size: 0.16,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  group.add(motes);

  // Waterfall falling mist particles
  const mistCount = 28;
  const mistPositions = new Float32Array(mistCount * 3);
  const mistPhases = new Float32Array(mistCount);
  for (let i = 0; i < mistCount; i++) {
    mistPhases[i] = rng();
    mistPositions[i * 3] = 9.1 + (rng() - 0.5) * 0.8;
    mistPositions[i * 3 + 1] = -mistPhases[i] * 9.5;
    mistPositions[i * 3 + 2] = 2.4 + (rng() - 0.5) * 1.4;
  }
  const mistGeo = new THREE.BufferGeometry();
  mistGeo.setAttribute('position', new THREE.BufferAttribute(mistPositions, 3));
  const mistMat = new THREE.PointsMaterial({
    map: tex.softGlowMap,
    color: 0xdff6ff,
    size: 0.85,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  const mist = new THREE.Points(mistGeo, mistMat);
  group.add(mist);

  disposables.push(
    bladeGeo,
    flowerGeo,
    flowerMat,
    shardGeo,
    miniRockGeo,
    cloudPuffGeo,
    moteGeo,
    moteMat,
    mistGeo,
    mistMat,
    fallGeo,
    poolGeo,
    boulderGeo,
  );

  let particleAccum = 0;

  const update = (elapsed: number, dt: number, lanternGlow: number) => {
    // Gentle sky-island hover breath (tiny amplitude so grounded coordinates stay steady)
    group.position.y = Math.sin(elapsed * 0.55) * 0.11;

    // Spin core levitation crystal lazily
    coreCrystal.rotation.y = elapsed * 0.45;
    coreCrystal.position.y = -13.2 + Math.sin(elapsed * 1.1) * 0.25;

    // Orbit satellite rock shards
    for (let i = 0; i < orbitRocks.length; i++) {
      const rock = orbitRocks[i];
      rock.orbitAngle += rock.orbitSpeed * dt;
      rock.pivot.position.set(
        Math.cos(rock.orbitAngle) * rock.orbitRadius,
        rock.baseY + Math.sin(elapsed * 0.9 + rock.phase) * 0.45,
        Math.sin(rock.orbitAngle) * rock.orbitRadius,
      );
      rock.pivot.rotation.y = elapsed * 0.15 + rock.phase;
    }

    // Drift distant clouds
    for (let i = 0; i < clouds.length; i++) {
      const cl = clouds[i];
      cl.angle += cl.speed * dt;
      cl.mesh.position.set(Math.cos(cl.angle) * cl.radius, cl.y, Math.sin(cl.angle) * cl.radius);
      cl.mesh.lookAt(0, cl.y, 0);
    }

    // Update shared lantern firebox & ground pool intensity across lighting moods
    const flicker = 1 + Math.sin(elapsed * 5.2) * 0.06;
    lanternEmberMat.emissiveIntensity = lanternGlow * flicker;
    lanternGlowMat.opacity = Math.min(0.55, 0.16 + lanternGlow * 0.16 * flicker);

    // Pace dynamic GPU vertex buffer uploads to ~30Hz to eliminate per-frame buffer stalls
    particleAccum += dt;
    if (particleAccum >= 0.033) {
      const stepDt = particleAccum;
      particleAccum = 0;

      const mp = moteGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < moteCount; i++) {
        mp.setY(i, moteBaseY[i] + Math.sin(elapsed * 0.75 + i * 0.9) * 0.42);
      }
      mp.needsUpdate = true;

      const wp = mistGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < mistCount; i++) {
        mistPhases[i] = (mistPhases[i] + stepDt * 0.42) % 1;
        const t = mistPhases[i];
        wp.setY(i, -0.1 - t * 10.5);
        wp.setX(i, 8.85 + t * 0.9 + Math.sin(elapsed * 2 + i) * 0.18);
      }
      wp.needsUpdate = true;
    }
  };

  return {
    group,
    cloudsGroup,
    update,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}
