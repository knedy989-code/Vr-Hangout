import * as THREE from 'three';
import type { ToolId } from '../types/scene';
import type { SceneMaterials } from './materials';
import { groundHeightAt } from './island';
import { mergeMeshesByMaterial } from './mergeUtils';

const _handTmp = new THREE.Vector3();
const _deltaTmp = new THREE.Vector3();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _chimeWorldPos = new THREE.Vector3(3.7, groundHeightAt(3.7, -2.5) + 1.8, -2.5);

let cachedToolAssets: {
  wandStarMat: THREE.MeshStandardMaterial;
  torchFlameMat: THREE.MeshStandardMaterial;
  wandHilt: THREE.CylinderGeometry;
  wandCollar: THREE.TorusGeometry;
  wandShaft: THREE.CylinderGeometry;
  wandGem: THREE.OctahedronGeometry;
  bellHandle: THREE.CylinderGeometry;
  bellCrown: THREE.SphereGeometry;
  bellSkirt: THREE.CylinderGeometry;
  bellClapper: THREE.SphereGeometry;
  torchHandle: THREE.CylinderGeometry;
  torchBowl: THREE.CylinderGeometry;
  torchFlame: THREE.ConeGeometry;
  racketGrip: THREE.CylinderGeometry;
  racketRim: THREE.TorusGeometry;
  racketFace: THREE.CylinderGeometry;
} | null = null;

function getToolAssets() {
  if (cachedToolAssets) return cachedToolAssets;
  cachedToolAssets = {
    wandStarMat: new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      emissive: 0xf59e0b,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    }),
    torchFlameMat: new THREE.MeshStandardMaterial({
      color: 0xffedd5,
      emissive: 0xf97316,
      emissiveIntensity: 1.8,
      roughness: 0.3,
    }),
    wandHilt: new THREE.CylinderGeometry(0.024, 0.03, 0.24, 10),
    wandCollar: new THREE.TorusGeometry(0.034, 0.008, 6, 14),
    wandShaft: new THREE.CylinderGeometry(0.016, 0.02, 0.34, 8),
    wandGem: new THREE.OctahedronGeometry(0.075, 0),
    bellHandle: new THREE.CylinderGeometry(0.022, 0.026, 0.2, 8),
    bellCrown: new THREE.SphereGeometry(0.045, 8, 6),
    bellSkirt: new THREE.CylinderGeometry(0.05, 0.115, 0.17, 14, 1, false),
    bellClapper: new THREE.SphereGeometry(0.025, 6, 6),
    torchHandle: new THREE.CylinderGeometry(0.024, 0.02, 0.32, 8),
    torchBowl: new THREE.CylinderGeometry(0.075, 0.036, 0.09, 10),
    torchFlame: new THREE.ConeGeometry(0.06, 0.18, 8),
    racketGrip: new THREE.CylinderGeometry(0.022, 0.024, 0.22, 8),
    racketRim: new THREE.TorusGeometry(0.145, 0.018, 6, 18),
    racketFace: new THREE.CylinderGeometry(0.135, 0.135, 0.016, 16),
  };
  return cachedToolAssets;
}

/** Build a composite 3D handheld tool mesh for rack display AND player hand attachment. */
export function buildToolMesh(toolId: ToolId, mats: SceneMaterials): THREE.Group {
  const g = new THREE.Group();
  const a = getToolAssets();

  if (toolId === 'wand') {
    const hilt = new THREE.Mesh(a.wandHilt, mats.porcelainDark);
    hilt.position.y = 0.06;
    g.add(hilt);

    const collar = new THREE.Mesh(a.wandCollar, mats.brass);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 0.18;
    g.add(collar);

    const shaft = new THREE.Mesh(a.wandShaft, mats.brass);
    shaft.position.y = 0.35;
    g.add(shaft);

    const gem = new THREE.Mesh(a.wandGem, a.wandStarMat);
    gem.position.y = 0.56;
    g.add(gem);
  } else if (toolId === 'bell') {
    const handle = new THREE.Mesh(a.bellHandle, mats.woodRed);
    handle.position.y = 0.05;
    g.add(handle);

    const crown = new THREE.Mesh(a.bellCrown, mats.brass);
    crown.position.y = 0.17;
    g.add(crown);

    const skirt = new THREE.Mesh(a.bellSkirt, mats.brass);
    skirt.position.y = 0.26;
    g.add(skirt);

    const clapper = new THREE.Mesh(a.bellClapper, mats.eyeGlow);
    clapper.position.y = 0.34;
    g.add(clapper);
  } else if (toolId === 'torch') {
    const handle = new THREE.Mesh(a.torchHandle, mats.bark);
    handle.position.y = 0.1;
    g.add(handle);

    const bowl = new THREE.Mesh(a.torchBowl, mats.brass);
    bowl.position.y = 0.29;
    g.add(bowl);

    const flame = new THREE.Mesh(a.torchFlame, a.torchFlameMat);
    flame.position.y = 0.41;
    g.add(flame);
  } else {
    const grip = new THREE.Mesh(a.racketGrip, mats.porcelainDark);
    grip.position.y = 0.06;
    g.add(grip);

    const rim = new THREE.Mesh(a.racketRim, mats.brass);
    rim.position.y = 0.31;
    g.add(rim);

    const face = new THREE.Mesh(a.racketFace, mats.crystal);
    face.rotation.x = Math.PI / 2;
    face.position.y = 0.31;
    g.add(face);
  }

  return g;
}

export interface PropInteractionCallbacks {
  onPickupTool: (tool: ToolId) => void;
  onUseTool: (tool: ToolId, worldPos: THREE.Vector3) => void;
  onBouncePad: () => void;
  onChimeRing: () => void;
  onBallHit: () => void;
}

export interface IslandPropsSystem {
  group: THREE.Group;
  interactAtPoint: (worldPos: THREE.Vector3) => boolean;
  triggerToolBurst: (worldPos: THREE.Vector3, colorHex: number) => void;
  update: (
    elapsed: number,
    dt: number,
    playerWorldPos: THREE.Vector3,
    handWorldPositions: THREE.Vector3[],
    equippedTool: ToolId | null,
    isOnIsland: boolean,
  ) => void;
  dispose: () => void;
}

export function createIslandProps(
  mats: SceneMaterials,
  callbacks: PropInteractionCallbacks,
): IslandPropsSystem {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // Collect static prop sub-meshes across campfire, bench, cargo, spyglass, chime arch, mushroom stems, and tool rack
  const staticPropMeshes: THREE.Mesh[] = [];
  const collectStatic = (obj: THREE.Object3D) => {
    obj.updateMatrixWorld(true);
    obj.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        staticPropMeshes.push(child as THREE.Mesh);
      }
    });
  };

  // 1. Cozy Campfire Ring + Crossed Logs + Glowing Ember + Log Stools at (-3.6, -1.8)
  const campGroup = new THREE.Group();
  const campX = -3.6;
  const campZ = -1.8;
  const campY = groundHeightAt(campX, campZ);
  campGroup.position.set(campX, campY, campZ);
  const stoneGeo = new THREE.DodecahedronGeometry(0.16, 0);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const stone = new THREE.Mesh(stoneGeo, mats.rock);
    stone.position.set(Math.cos(a) * 0.56, 0.08, Math.sin(a) * 0.56);
    stone.scale.set(1.2, 0.72, 1.0);
    campGroup.add(stone);
  }
  const logGeo = new THREE.CylinderGeometry(0.065, 0.075, 0.78, 8);
  for (let i = 0; i < 3; i++) {
    const log = new THREE.Mesh(logGeo, mats.bark);
    log.position.set(0, 0.14, 0);
    log.rotation.z = Math.PI / 2 - 0.35;
    log.rotation.y = (i / 3) * Math.PI;
    campGroup.add(log);
  }

  // Two log stump seats beside the campfire
  const stoolGeo = new THREE.CylinderGeometry(0.28, 0.31, 0.38, 12);
  const stoolCapGeo = new THREE.CylinderGeometry(0.26, 0.26, 0.04, 12);
  [
    [-1.15, 0.3],
    [0.95, 0.75],
  ].forEach(([sx, sz]) => {
    const stool = new THREE.Mesh(stoolGeo, mats.bark);
    stool.position.set(sx, 0.19, sz);
    stool.castShadow = true;
    stool.receiveShadow = true;
    campGroup.add(stool);
    const cap = new THREE.Mesh(stoolCapGeo, mats.dais);
    cap.position.set(sx, 0.39, sz);
    campGroup.add(cap);
  });
  collectStatic(campGroup);

  const fireMat = new THREE.MeshStandardMaterial({
    color: 0xffedd5,
    emissive: 0xf97316,
    emissiveIntensity: 1.75,
    roughness: 0.3,
  });
  const emberGlowMat = new THREE.MeshBasicMaterial({
    color: 0xfb923c,
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  disposables.push(fireMat, emberGlowMat);
  const flameCone = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.52, 8), fireMat);
  flameCone.position.set(campX, campY + 0.32, campZ);
  group.add(flameCone);
  const emberGlow = new THREE.Mesh(new THREE.CircleGeometry(1.45, 16), emberGlowMat);
  emberGlow.rotation.x = -Math.PI / 2;
  emberGlow.position.set(campX, campY + 0.04, campZ);
  group.add(emberGlow);
  disposables.push(flameCone.geometry, emberGlow.geometry);

  // 2. Wooden Scenic Bench at (-4.3, 3.2)
  const bench = new THREE.Group();
  const bx = -4.3;
  const bz = 3.2;
  bench.position.set(bx, groundHeightAt(bx, bz), bz);
  bench.rotation.y = 0.72;
  [-0.62, 0.62].forEach((lx) => {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.44, 0.52), mats.porcelainDark);
    leg.position.set(lx, 0.22, 0);
    bench.add(leg);
  });
  const seat = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.09, 0.56), mats.bark);
  seat.position.y = 0.46;
  seat.castShadow = true;
  bench.add(seat);
  const backrest = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.44, 0.08), mats.bark);
  backrest.position.set(0, 0.76, -0.24);
  backrest.rotation.x = -0.14;
  backrest.castShadow = true;
  bench.add(backrest);
  collectStatic(bench);

  // 3. Crate Stack & Barrel at (2.5, -4.9)
  const cargo = new THREE.Group();
  cargo.position.set(2.5, groundHeightAt(2.5, -4.9), -4.9);
  const crate1 = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.76, 0.76), mats.bark);
  crate1.position.set(0, 0.38, 0);
  crate1.castShadow = true;
  crate1.receiveShadow = true;
  cargo.add(crate1);
  const crateTrim = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.08, 0.8), mats.brass);
  crateTrim.position.set(0, 0.72, 0);
  cargo.add(crateTrim);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.29, 0.82, 12), mats.woodRed);
  barrel.position.set(0.82, 0.41, 0.24);
  barrel.castShadow = true;
  cargo.add(barrel);
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.022, 6, 16), mats.porcelainDark);
  band.rotation.x = Math.PI / 2;
  band.position.set(0.82, 0.58, 0.24);
  cargo.add(band);
  collectStatic(cargo);

  // 4. Brass Sky Spyglass on Tripod at (5.0, 0.45)
  const spyglass = new THREE.Group();
  spyglass.position.set(5.0, groundHeightAt(5.0, 0.45), 0.45);
  spyglass.rotation.y = -1.1;
  const tripodLegGeo = new THREE.CylinderGeometry(0.03, 0.04, 1.08, 8);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const leg = new THREE.Mesh(tripodLegGeo, mats.bark);
    leg.position.set(Math.cos(a) * 0.22, 0.5, Math.sin(a) * 0.22);
    leg.rotation.z = -Math.cos(a) * 0.28;
    leg.rotation.x = Math.sin(a) * 0.28;
    spyglass.add(leg);
  }
  const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.055, 0.86, 12), mats.brass);
  scope.position.set(0, 1.06, 0.08);
  scope.rotation.x = Math.PI * 0.42;
  scope.castShadow = true;
  spyglass.add(scope);
  collectStatic(spyglass);

  // 5. Interactive Shrine Wind-Chime Arch at (3.7, -2.5) — rings & swings when touched!
  const chimeArch = new THREE.Group();
  chimeArch.position.set(3.7, groundHeightAt(3.7, -2.5), -2.5);
  chimeArch.rotation.y = -0.6;
  [-0.58, 0.58].forEach((px) => {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.075, 2.25, 10), mats.woodRed);
    post.position.set(px, 1.12, 0);
    post.castShadow = true;
    chimeArch.add(post);
  });
  const topBar = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.14, 0.16), mats.porcelainDark);
  topBar.position.y = 2.22;
  topBar.castShadow = true;
  chimeArch.add(topBar);
  collectStatic(chimeArch);

  const bellArchAnimated = new THREE.Group();
  bellArchAnimated.position.copy(chimeArch.position);
  bellArchAnimated.rotation.copy(chimeArch.rotation);
  const bellPivot = new THREE.Group();
  bellPivot.position.set(0, 2.12, 0);
  const bellMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.24, 0.34, 16), mats.brass);
  bellMesh.position.y = -0.28;
  bellMesh.castShadow = true;
  bellPivot.add(bellMesh);
  bellArchAnimated.add(bellPivot);
  group.add(bellArchAnimated);
  disposables.push(bellMesh.geometry);
  let chimeSwingVel = 0;
  let chimeSwingAngle = 0;
  let chimeCooldown = 0;

  // 6. Bouncy Glowing Spring Mushroom Pads at (-5.2, 0.4) and (4.2, 4.0)
  const bouncePads: Array<{ pos: THREE.Vector3; cap: THREE.Mesh; squish: number }> = [];
  const padMat = new THREE.MeshStandardMaterial({
    color: 0x2dd4bf,
    emissive: 0x0d9488,
    emissiveIntensity: 0.75,
    roughness: 0.25,
  });
  const stemGeo = new THREE.CylinderGeometry(0.22, 0.3, 0.28, 12);
  const capGeo = new THREE.SphereGeometry(0.62, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5);
  disposables.push(padMat, capGeo);
  [
    [-5.2, 0.4],
    [4.2, 4.0],
  ].forEach(([px, pz]) => {
    const gy = groundHeightAt(px, pz);
    const stem = new THREE.Mesh(stemGeo, mats.porcelain);
    stem.position.set(px, gy + 0.14, pz);
    staticPropMeshes.push(stem);

    const cap = new THREE.Mesh(capGeo, padMat);
    cap.position.set(px, gy + 0.24, pz);
    cap.scale.set(1, 0.55, 1);
    cap.castShadow = true;
    group.add(cap);
    bouncePads.push({ pos: new THREE.Vector3(px, gy + 0.35, pz), cap, squish: 0 });
  });
  let bounceCooldown = 0;

  // 7. Interactive Physics Floating Beach Ball / Aether Orb
  const ballMat = new THREE.MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.28,
    roughness: 0.16,
    metalness: 0.08,
  });
  const ballRingMat = new THREE.MeshStandardMaterial({
    color: 0x22d3ee,
    roughness: 0.3,
  });
  disposables.push(ballMat, ballRingMat);
  const ballGroup = new THREE.Group();
  const ballMesh = new THREE.Mesh(new THREE.SphereGeometry(0.36, 16, 14), ballMat);
  ballMesh.castShadow = true;
  ballGroup.add(ballMesh);
  const stripe = new THREE.Mesh(new THREE.TorusGeometry(0.362, 0.024, 6, 20), ballRingMat);
  ballGroup.add(stripe);
  const ballPos = new THREE.Vector3(1.85, groundHeightAt(1.85, 2.15) + 0.36, 2.15);
  const ballVel = new THREE.Vector3(0, 0, 0);
  ballGroup.position.copy(ballPos);
  group.add(ballGroup);
  disposables.push(ballMesh.geometry, stripe.geometry);
  let ballCooldown = 0;

  // 8. Tool Rack Pedestal with 4 Interactive Grab-able Tools at (-2.35, 2.55)
  const rackX = -2.35;
  const rackZ = 2.55;
  const rackY = groundHeightAt(rackX, rackZ);
  const rackGroup = new THREE.Group();
  rackGroup.position.set(rackX, rackY, rackZ);
  rackGroup.rotation.y = 0.42;

  const rackBase = new THREE.Mesh(new THREE.BoxGeometry(2.35, 0.22, 0.62), mats.daisTrim);
  rackBase.position.y = 0.11;
  rackBase.castShadow = true;
  rackBase.receiveShadow = true;
  rackGroup.add(rackBase);

  const rackRail = new THREE.Mesh(new THREE.BoxGeometry(2.15, 0.08, 0.12), mats.bark);
  rackRail.position.set(0, 0.85, -0.14);
  rackGroup.add(rackRail);

  const rackPostGeo = new THREE.CylinderGeometry(0.055, 0.065, 0.9, 8);
  const rackPedGeo = new THREE.CylinderGeometry(0.14, 0.17, 0.12, 10);

  [-0.96, 0.96].forEach((px) => {
    const p = new THREE.Mesh(rackPostGeo, mats.porcelainDark);
    p.position.set(px, 0.46, -0.14);
    rackGroup.add(p);
  });

  const toolSlots: Array<{ id: ToolId; localX: number; mesh: THREE.Group; worldPos: THREE.Vector3 }> = [];
  const toolIds: ToolId[] = ['wand', 'bell', 'torch', 'racket'];
  const toolHolderGroup = new THREE.Group();
  toolHolderGroup.position.copy(rackGroup.position);
  toolHolderGroup.rotation.copy(rackGroup.rotation);

  toolIds.forEach((id, i) => {
    const lx = -0.66 + i * 0.44;
    const ped = new THREE.Mesh(rackPedGeo, mats.brass);
    ped.position.set(lx, 0.26, 0.05);
    rackGroup.add(ped);

    const mesh = buildToolMesh(id, mats);
    mesh.position.set(lx, 0.36, 0.05);
    toolHolderGroup.add(mesh);

    const worldPos = new THREE.Vector3(lx, 0.56, 0.05).applyAxisAngle(_yAxis, 0.42);
    worldPos.x += rackX;
    worldPos.y += rackY;
    worldPos.z += rackZ;
    toolSlots.push({ id, localX: lx, mesh, worldPos });
  });
  collectStatic(rackGroup);
  group.add(toolHolderGroup);

  const mergedStaticProps = mergeMeshesByMaterial(staticPropMeshes, true);
  group.add(mergedStaticProps.group);
  disposables.push(...mergedStaticProps.geometries);

  // Burst particle ring for tool usage (wand sparks / bell ring)
  const burstMat = new THREE.MeshBasicMaterial({
    color: 0xfacc15,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  disposables.push(burstMat);
  const burstMesh = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.34, 20), burstMat);
  burstMesh.rotation.x = -Math.PI / 2;
  burstMesh.visible = false;
  group.add(burstMesh);
  let burstTime = 0;

  let pickupCooldown = 0;
  let toolUseCooldown = 0;
  let prevToolHandPos: THREE.Vector3 | null = null;

  const triggerToolBurst = (worldPos: THREE.Vector3, colorHex: number) => {
    burstMat.color.setHex(colorHex);
    burstMat.opacity = 0.92;
    burstMesh.position.copy(worldPos);
    burstMesh.scale.setScalar(1);
    burstMesh.visible = true;
    burstTime = 0.55;
  };

  const hitBall = (sourcePos: THREE.Vector3, boost = 1) => {
    if (ballCooldown > 0) return;
    _deltaTmp.subVectors(ballPos, sourcePos);
    _deltaTmp.y = 0;
    if (_deltaTmp.lengthSq() < 0.001) {
      _deltaTmp.set(Math.random() - 0.5, 0, Math.random() - 0.5);
    }
    _deltaTmp.normalize();
    ballVel.set(_deltaTmp.x * 4.8 * boost, 4.4 * boost, _deltaTmp.z * 4.8 * boost);
    ballCooldown = 0.25;
    callbacks.onBallHit();
  };

  const interactAtPoint = (worldPos: THREE.Vector3): boolean => {
    for (let i = 0; i < toolSlots.length; i++) {
      if (worldPos.distanceTo(toolSlots[i].worldPos) < 0.72) {
        callbacks.onPickupTool(toolSlots[i].id);
        return true;
      }
    }
    if (worldPos.distanceTo(ballPos) < 0.95) {
      hitBall(worldPos, 1.15);
      return true;
    }
    if (worldPos.distanceTo(_chimeWorldPos) < 1.2) {
      chimeSwingVel = 3.8;
      callbacks.onChimeRing();
      return true;
    }
    return false;
  };

  const update = (
    elapsed: number,
    dt: number,
    playerWorldPos: THREE.Vector3,
    handWorldPositions: THREE.Vector3[],
    equippedTool: ToolId | null,
    isOnIsland: boolean,
  ) => {
    if (pickupCooldown > 0) pickupCooldown -= dt;
    if (toolUseCooldown > 0) toolUseCooldown -= dt;
    if (chimeCooldown > 0) chimeCooldown -= dt;
    if (bounceCooldown > 0) bounceCooldown -= dt;
    if (ballCooldown > 0) ballCooldown -= dt;

    // Flickering campfire flame & warm ground ember pulse
    flameCone.scale.set(
      1 + Math.sin(elapsed * 14) * 0.1,
      1 + Math.cos(elapsed * 19) * 0.16,
      1 + Math.sin(elapsed * 12) * 0.1,
    );
    emberGlowMat.opacity = 0.28 + Math.sin(elapsed * 16) * 0.08;

    // Animate wind chime bell swing
    chimeSwingVel += (-chimeSwingAngle * 18 - chimeSwingVel * 2.1) * dt;
    chimeSwingAngle += chimeSwingVel * dt;
    bellPivot.rotation.z = chimeSwingAngle;

    // Animate floating rack tools (hide whichever tool you currently hold)
    for (let i = 0; i < toolSlots.length; i++) {
      const slot = toolSlots[i];
      slot.mesh.visible = equippedTool !== slot.id;
      slot.mesh.rotation.y = elapsed * 1.1 + i * 0.8;
      slot.mesh.position.y = 0.36 + Math.sin(elapsed * 2.2 + i) * 0.04;
    }

    // Burst ring animation
    if (burstTime > 0) {
      burstTime = Math.max(0, burstTime - dt);
      const t = 1 - burstTime / 0.55;
      burstMesh.scale.setScalar(1 + t * 5.2);
      burstMat.opacity = (1 - t) * 0.88;
      if (burstTime === 0) burstMesh.visible = false;
    }

    // Update bouncing Aether ball physics on the island
    ballVel.y -= 11.5 * dt;
    ballPos.addScaledVector(ballVel, dt);
    ballVel.x *= Math.exp(-1.15 * dt);
    ballVel.z *= Math.exp(-1.15 * dt);

    const floorY = groundHeightAt(ballPos.x, ballPos.z) + 0.36;
    if (ballPos.y <= floorY) {
      ballPos.y = floorY;
      if (ballVel.y < -1.1) {
        ballVel.y = -ballVel.y * 0.68;
      } else {
        ballVel.y = 0;
      }
    }
    const r = Math.hypot(ballPos.x, ballPos.z);
    if (r > 6.8) {
      const nx = ballPos.x / r;
      const nz = ballPos.z / r;
      ballPos.x = nx * 6.8;
      ballPos.z = nz * 6.8;
      const dot = ballVel.x * nx + ballVel.z * nz;
      if (dot > 0) {
        ballVel.x -= 1.85 * dot * nx;
        ballVel.z -= 1.85 * dot * nz;
      }
    }
    ballGroup.position.copy(ballPos);
    ballGroup.rotation.z -= ballVel.x * dt * 2.1;
    ballGroup.rotation.x += ballVel.z * dt * 2.1;

    // Squish animation for bounce mushrooms
    for (let i = 0; i < bouncePads.length; i++) {
      const pad = bouncePads[i];
      if (pad.squish > 0) {
        pad.squish = Math.max(0, pad.squish - dt * 3.5);
        const s = 1 + Math.sin(pad.squish * Math.PI) * 0.32;
        pad.cap.scale.set(s, 0.55 / s, s);
      }
    }

    if (!isOnIsland) {
      prevToolHandPos = null;
      return;
    }

    // Body bounce pad check
    if (bounceCooldown <= 0) {
      for (let i = 0; i < bouncePads.length; i++) {
        const pad = bouncePads[i];
        const dx = playerWorldPos.x - pad.pos.x;
        const dz = playerWorldPos.z - pad.pos.z;
        if (dx * dx + dz * dz < 0.72 * 0.72 && playerWorldPos.y < pad.pos.y + 0.8) {
          pad.squish = 1;
          bounceCooldown = 0.7;
          callbacks.onBouncePad();
          break;
        }
      }
    }

    // Body kick on ball
    if (playerWorldPos.distanceTo(ballPos) < 0.82) {
      hitBall(playerWorldPos, 0.95);
    }

    // 1-to-1 Hand collisions with tools, wind chimes, and beach ball!
    const chimeWorldY = groundHeightAt(3.7, -2.5) + 1.85;
    for (let h = 0; h < handWorldPositions.length; h++) {
      _handTmp.copy(handWorldPositions[h]);

      // Grab tool by bringing a floating hand near the Tool Rack
      if (pickupCooldown <= 0) {
        for (let i = 0; i < toolSlots.length; i++) {
          const slot = toolSlots[i];
          if (equippedTool !== slot.id && _handTmp.distanceTo(slot.worldPos) < 0.58) {
            pickupCooldown = 0.85;
            callbacks.onPickupTool(slot.id);
            break;
          }
        }
      }

      // Slap the floating ball with your hands (racket hits harder!)
      if (_handTmp.distanceTo(ballPos) < 0.68) {
        hitBall(_handTmp, equippedTool === 'racket' ? 1.65 : 1.15);
      }

      // Ring wind chimes by brushing with your hand
      if (chimeCooldown <= 0) {
        const dx = _handTmp.x - 3.7;
        const dy = _handTmp.y - chimeWorldY;
        const dz = _handTmp.z + 2.5;
        if (dx * dx + dy * dy + dz * dz < 0.85 * 0.85) {
          chimeSwingVel = 4.5;
          chimeCooldown = 0.65;
          callbacks.onChimeRing();
        }
      }
    }

    // Swinging/waving the equipped right hand triggers active tool SFX + visual burst
    if (equippedTool && handWorldPositions.length >= 2) {
      const rightHand = handWorldPositions[1];
      if (prevToolHandPos) {
        const speed = rightHand.distanceTo(prevToolHandPos) / Math.max(0.01, dt);
        if (speed > 2.4 && toolUseCooldown <= 0) {
          toolUseCooldown = 0.55;
          callbacks.onUseTool(equippedTool, rightHand);
        }
      } else {
        prevToolHandPos = new THREE.Vector3();
      }
      prevToolHandPos.copy(rightHand);
    } else {
      prevToolHandPos = null;
    }
  };

  return {
    group,
    interactAtPoint,
    triggerToolBurst,
    update,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}
