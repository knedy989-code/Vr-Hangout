import * as THREE from 'three';
import type { SceneMaterials } from './materials';
import type { AvatarPoseData, ToolId } from '../types/scene';
import { groundHeightAt } from './island';
import { buildToolMesh } from './props';
import { mergeMeshesByMaterial } from './mergeUtils';

// Pre-allocated math helpers so avatar animation performs zero GC allocations
const _targetQuat = new THREE.Quaternion();
const _targetPos = new THREE.Vector3();

let cachedAvatarGeos: {
  joint: THREE.SphereGeometry;
  shadowDecal: THREE.PlaneGeometry;
  groundRing: THREE.RingGeometry;
  visor: THREE.SphereGeometry;
  eye: THREE.CapsuleGeometry;
  haloRing: THREE.TorusGeometry;
  haloGlow: THREE.TorusGeometry;
  burstRing: THREE.RingGeometry;
  tagRing: THREE.RingGeometry;
  tagBeacon: THREE.OctahedronGeometry;
} | null = null;

function getAvatarGeos() {
  if (cachedAvatarGeos) return cachedAvatarGeos;
  cachedAvatarGeos = {
    joint: new THREE.SphereGeometry(0.02, 6, 6),
    shadowDecal: new THREE.PlaneGeometry(1.45, 1.45),
    groundRing: new THREE.RingGeometry(0.42, 0.48, 24),
    visor: new THREE.SphereGeometry(
      0.295,
      20,
      14,
      Math.PI * 0.17,
      Math.PI * 0.66,
      Math.PI * 0.28,
      Math.PI * 0.36,
    ),
    eye: new THREE.CapsuleGeometry(0.036, 0.055, 4, 8),
    haloRing: new THREE.TorusGeometry(0.24, 0.016, 8, 24),
    haloGlow: new THREE.TorusGeometry(0.215, 0.008, 6, 24),
    burstRing: new THREE.RingGeometry(0.32, 0.44, 24),
    tagRing: new THREE.RingGeometry(0.56, 0.72, 24),
    tagBeacon: new THREE.OctahedronGeometry(0.11, 0),
  };
  return cachedAvatarGeos;
}

interface FingerRig {
  proximal: THREE.Group;
  distal: THREE.Group;
  baseCurl: number;
}

export interface PlayerAvatarRig {
  root: THREE.Group;
  headGroup: THREE.Group;
  leftHandGroup: THREE.Group;
  rightHandGroup: THREE.Group;
  accentColor: THREE.Color;
  setProfile: (name: string, colorHex: string) => void;
  setTagger: (isTagger: boolean) => void;
  getHandWorldPositions: (outLeft: THREE.Vector3, outRight: THREE.Vector3) => void;
  showChatBubble: (text: string) => void;
  triggerEmote: (emote: 'wave' | 'spark' | 'hop') => void;
  applyPose: (pose: AvatarPoseData, dt: number, elapsed: number, immediate?: boolean) => void;
  dispose: () => void;
}

function makeNameplateTexture(name: string, colorHex: string, isSelf: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 112;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Subtle dark slate rounded backdrop
  ctx.font = '600 44px "Plus Jakarta Sans", system-ui, sans-serif';
  const metrics = ctx.measureText(name);
  const padX = 38;
  const pillW = Math.min(480, Math.max(150, metrics.width + padX * 2 + 28));
  const pillX = (512 - pillW) / 2;
  const pillY = 20;
  const pillH = 72;

  ctx.fillStyle = isSelf ? 'rgba(15, 23, 42, 0.82)' : 'rgba(15, 23, 42, 0.72)';
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 36);
  ctx.fill();

  ctx.strokeStyle = isSelf ? colorHex : 'rgba(255, 255, 255, 0.28)';
  ctx.lineWidth = isSelf ? 4 : 2.5;
  ctx.stroke();

  // Accent swatch dot inside the label
  ctx.fillStyle = colorHex;
  ctx.beginPath();
  ctx.arc(pillX + 34, pillY + pillH / 2, 11, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#f8fafc';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const truncated = name.length > 16 ? `${name.slice(0, 15)}…` : name;
  ctx.fillText(truncated, pillX + 60, pillY + pillH / 2 + 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeChatBubbleTexture(text: string, colorHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 148;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.font = '500 34px "Plus Jakarta Sans", system-ui, sans-serif';
  const display = text.length > 34 ? `${text.slice(0, 33)}…` : text;
  const w = Math.min(600, Math.max(180, ctx.measureText(display).width + 64));
  const x = (640 - w) / 2;
  const y = 18;
  const h = 88;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 26);
  ctx.fill();
  ctx.strokeStyle = colorHex;
  ctx.lineWidth = 4;
  ctx.stroke();

  // Pointer triangle
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.beginPath();
  ctx.moveTo(306, y + h - 2);
  ctx.lineTo(334, y + h - 2);
  ctx.lineTo(320, y + h + 22);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(display, 320, y + h / 2 + 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Build a sculpted floating ceramic-and-brass hand with articulated thumb and 4 fingers. */
function buildFloatingHand(
  side: 'left' | 'right',
  mats: SceneMaterials,
  accentMat: THREE.MeshStandardMaterial,
  disposables: Array<{ dispose: () => void }>,
): { group: THREE.Group; fingers: FingerRig[]; ring: THREE.Mesh } {
  const s = side === 'left' ? -1 : 1;
  const hand = new THREE.Group();
  const geos = getAvatarGeos();

  const staticHandMeshes: THREE.Mesh[] = [];

  // Sculpted palm housing (beveled box feel via rounded layered geometry)
  const palm = new THREE.Mesh(new THREE.BoxGeometry(0.185, 0.195, 0.088), mats.porcelain);
  palm.castShadow = true;
  palm.receiveShadow = true;
  staticHandMeshes.push(palm);

  // Inner palm grip pad (high roughness contrast against porcelain)
  const pad = new THREE.Mesh(new THREE.BoxGeometry(0.138, 0.135, 0.025), mats.porcelainDark);
  pad.position.set(0, -0.01, 0.042);
  staticHandMeshes.push(pad);

  // Back-of-hand accent medallion + cuff merged into 1 brass mesh
  const badge = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.046, 0.024, 12), mats.brass);
  badge.rotation.x = Math.PI / 2;
  badge.position.set(0, 0.01, -0.046);
  staticHandMeshes.push(badge);

  const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.086, 0.098, 0.068, 12), mats.brass);
  cuff.position.set(0, -0.175, 0);
  staticHandMeshes.push(cuff);

  // Accent gem + ring merged into 1 accentGlowMat mesh
  const gem = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.028, 10), accentMat);
  gem.rotation.x = Math.PI / 2;
  gem.position.set(0, 0.01, -0.049);
  staticHandMeshes.push(gem);

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.092, 0.012, 6, 16), accentMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.set(0, -0.145, 0);
  staticHandMeshes.push(ring);

  const mergedPalm = mergeMeshesByMaterial(staticHandMeshes, true);
  disposables.push(...mergedPalm.geometries);
  hand.add(mergedPalm.group);

  // Articulated 4 fingers
  const fingers: FingerRig[] = [];
  const fingerSpecs: Array<[number, number, number]> = [
    [-0.066 * s, 0.072, 0.062], // index
    [-0.022 * s, 0.084, 0.068], // middle
    [0.024 * s, 0.076, 0.064], // ring
    [0.068 * s, 0.060, 0.052], // pinky
  ];

  fingerSpecs.forEach(([fx, len1, len2], idx) => {
    const base = new THREE.Group();
    base.position.set(fx, 0.1, 0.004);
    base.rotation.z = -fx * 1.1; // subtle natural splay

    const knuckle = new THREE.Mesh(geos.joint, mats.jointRubber);
    base.add(knuckle);

    const proxGeo = new THREE.CapsuleGeometry(0.021, len1, 3, 6);
    const proxMesh = new THREE.Mesh(proxGeo, mats.porcelain);
    proxMesh.position.y = len1 * 0.6;
    base.add(proxMesh);

    const distal = new THREE.Group();
    distal.position.y = len1 * 1.12;
    const midJoint = new THREE.Mesh(geos.joint, mats.jointRubber);
    distal.add(midJoint);

    const distGeo = new THREE.CapsuleGeometry(0.018, len2, 3, 6);
    const distMesh = new THREE.Mesh(distGeo, mats.porcelain);
    distMesh.position.y = len2 * 0.58;
    distal.add(distMesh);
    disposables.push(proxGeo, distGeo);

    base.add(distal);
    hand.add(base);
    fingers.push({ proximal: base, distal, baseCurl: 0.14 + idx * 0.05 });
  });

  // Articulated Thumb (angled forward-inward naturally)
  const thumbBase = new THREE.Group();
  thumbBase.position.set(-0.105 * s, -0.01, 0.025);
  thumbBase.rotation.set(0.25, 0.3 * s, 0.72 * s);
  const tKnuckle = new THREE.Mesh(geos.joint, mats.jointRubber);
  thumbBase.add(tKnuckle);
  const tProxGeo = new THREE.CapsuleGeometry(0.024, 0.062, 3, 6);
  const tProx = new THREE.Mesh(tProxGeo, mats.porcelain);
  tProx.position.y = 0.036;
  thumbBase.add(tProx);
  const thumbDistal = new THREE.Group();
  thumbDistal.position.y = 0.072;
  const tDistGeo = new THREE.CapsuleGeometry(0.02, 0.05, 3, 6);
  const tDist = new THREE.Mesh(tDistGeo, mats.porcelain);
  tDist.position.y = 0.032;
  thumbDistal.add(tDist);
  disposables.push(tProxGeo, tDistGeo);
  thumbBase.add(thumbDistal);
  hand.add(thumbBase);
  fingers.push({ proximal: thumbBase, distal: thumbDistal, baseCurl: 0.18 });

  // Slightly scale hands so they read boldly & charmingly from third-person camera
  hand.scale.setScalar(1.25);

  return { group: hand, fingers, ring };
}

/**
 * Creates a composite 3D Floating Head + Two Floating Hands avatar.
 * Grounded shadow decal sits flush on the island directly beneath the player.
 */
export function createPlayerAvatarRig(
  name: string,
  colorHex: string,
  mats: SceneMaterials,
  isSelf: boolean,
): PlayerAvatarRig {
  const root = new THREE.Group();
  const accentColor = new THREE.Color(colorHex);
  const geos = getAvatarGeos();
  const disposables: Array<{ dispose: () => void }> = [];

  const accentGlowMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    emissive: accentColor,
    emissiveIntensity: 1.25,
    roughness: 0.25,
    metalness: 0.1,
  });

  // Grounded contact shadow decal
  const shadowDecal = new THREE.Mesh(geos.shadowDecal, mats.contactShadow);
  shadowDecal.rotation.x = -Math.PI / 2;
  shadowDecal.position.y = 0.14;
  root.add(shadowDecal);

  // Subtle colored ground locator ring matching player accent color
  const groundRing = new THREE.Mesh(
    geos.groundRing,
    new THREE.MeshBasicMaterial({
      color: accentColor,
      transparent: true,
      opacity: isSelf ? 0.58 : 0.34,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  groundRing.rotation.x = -Math.PI / 2;
  groundRing.position.y = 0.145;
  root.add(groundRing);

  // --- FLOATING HEAD (merged static ceramic + visor + brass pods + halo) ---
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 1.72, 0);
  const staticHeadMeshes: THREE.Mesh[] = [];

  // Primary sculpted ceramic head silhouette + chin (merged into 1 porcelain mesh)
  const craniumGeo = new THREE.SphereGeometry(0.32, 22, 18);
  craniumGeo.scale(0.95, 1.06, 0.92);
  const cranium = new THREE.Mesh(craniumGeo, mats.porcelain);
  cranium.castShadow = true;
  cranium.receiveShadow = true;
  staticHeadMeshes.push(cranium);

  const chin = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), mats.porcelain);
  chin.position.set(0, -0.15, 0.045);
  chin.scale.set(0.88, 0.72, 0.9);
  staticHeadMeshes.push(chin);

  // Curved dark-glass visor faceplate
  const visor = new THREE.Mesh(geos.visor, mats.visorGlass);
  visor.position.set(0, 0.03, 0.03);
  visor.scale.set(0.96, 1.0, 0.98);
  headGroup.add(visor);

  // Brass visor frame brow arch
  const browArch = new THREE.Mesh(
    new THREE.TorusGeometry(0.265, 0.014, 6, 18, Math.PI * 0.85),
    mats.brass,
  );
  browArch.position.set(0, 0.1, 0.18);
  browArch.rotation.set(0.45, 0, Math.PI * 0.075);
  staticHeadMeshes.push(browArch);

  // Expressive glowing eyes nestled just in front of the visor
  const leftEye = new THREE.Mesh(geos.eye, accentGlowMat);
  leftEye.position.set(-0.095, 0.055, 0.295);
  leftEye.rotation.z = 0.04;
  headGroup.add(leftEye);

  const rightEye = new THREE.Mesh(geos.eye, accentGlowMat);
  rightEye.position.set(0.095, 0.055, 0.295);
  rightEye.rotation.z = -0.04;
  headGroup.add(rightEye);

  // Tiny cheerful smile accent bar + ear dots (merged into 1 accentGlowMat mesh)
  const smile = new THREE.Mesh(
    new THREE.TorusGeometry(0.048, 0.01, 6, 14, Math.PI),
    accentGlowMat,
  );
  smile.position.set(0, -0.035, 0.298);
  smile.rotation.z = Math.PI;
  staticHeadMeshes.push(smile);

  // Side ear pods with brushed brass trim
  [-1, 1].forEach((s) => {
    const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.085, 0.068, 12), mats.porcelainDark);
    pod.rotation.z = Math.PI / 2;
    pod.position.set(0.305 * s, 0.02, -0.01);
    pod.castShadow = true;
    staticHeadMeshes.push(pod);

    const trim = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.012, 6, 16), mats.brass);
    trim.rotation.y = Math.PI / 2;
    trim.position.set(0.335 * s, 0.02, -0.01);
    staticHeadMeshes.push(trim);

    const lightDot = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.02, 10), accentGlowMat);
    lightDot.rotation.z = Math.PI / 2;
    lightDot.position.set(0.34 * s, 0.02, -0.01);
    staticHeadMeshes.push(lightDot);
  });

  const mergedHead = mergeMeshesByMaterial(staticHeadMeshes, true);
  disposables.push(...mergedHead.geometries);
  headGroup.add(mergedHead.group);

  // Floating angled crown halo hovering gently above the head
  const haloGroup = new THREE.Group();
  haloGroup.position.set(0, 0.43, -0.02);
  haloGroup.rotation.x = 0.22;
  const haloRing = new THREE.Mesh(geos.haloRing, mats.brass);
  haloRing.rotation.x = Math.PI / 2;
  haloGroup.add(haloRing);
  const haloGlow = new THREE.Mesh(geos.haloGlow, accentGlowMat);
  haloGlow.rotation.x = Math.PI / 2;
  haloGroup.add(haloGlow);
  headGroup.add(haloGroup);

  root.add(headGroup);

  // --- TWO FLOATING HANDS ---
  const leftHand = buildFloatingHand('left', mats, accentGlowMat, disposables);
  const rightHand = buildFloatingHand('right', mats, accentGlowMat, disposables);
  leftHand.group.position.set(-0.52, 1.16, 0.24);
  rightHand.group.position.set(0.52, 1.16, 0.24);
  root.add(leftHand.group);
  root.add(rightHand.group);

  // Floating nameplate sprite above head
  let nameplateTex = makeNameplateTexture(name, colorHex, isSelf);
  const nameplateMat = new THREE.SpriteMaterial({
    map: nameplateTex,
    transparent: true,
    depthWrite: false,
  });
  const nameplate = new THREE.Sprite(nameplateMat);
  nameplate.scale.set(1.55, 0.34, 1);
  nameplate.position.set(0, 2.48, 0);
  root.add(nameplate);

  // Floating chat bubble sprite (shown transiently for 5.5s)
  let chatTex: THREE.CanvasTexture | null = null;
  const chatMat = new THREE.SpriteMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const chatSprite = new THREE.Sprite(chatMat);
  chatSprite.scale.set(2.2, 0.51, 1);
  chatSprite.position.set(0, 2.95, 0);
  chatSprite.visible = false;
  root.add(chatSprite);
  let chatExpiresAt = 0;

  // Emote sparkle ring burst
  const burstRingMat = new THREE.MeshBasicMaterial({
    color: accentColor,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const burstRing = new THREE.Mesh(geos.burstRing, burstRingMat);
  burstRing.rotation.x = -Math.PI / 2;
  burstRing.position.y = 0.2;
  burstRing.visible = false;
  root.add(burstRing);

  // Tagger glowing crimson ring + crown indicator (visible only when IT in Tag mode)
  const tagRingMat = new THREE.MeshBasicMaterial({
    color: 0xef4444,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const tagRing = new THREE.Mesh(geos.tagRing, tagRingMat);
  tagRing.rotation.x = -Math.PI / 2;
  tagRing.position.y = 0.155;
  tagRing.visible = false;
  root.add(tagRing);

  const tagBeaconMat = new THREE.MeshStandardMaterial({
    color: 0xfef2f2,
    emissive: 0xef4444,
    emissiveIntensity: 1.9,
    roughness: 0.2,
  });
  const tagBeacon = new THREE.Mesh(geos.tagBeacon, tagBeaconMat);
  tagBeacon.position.set(0, 0.56, 0);
  tagBeacon.visible = false;
  headGroup.add(tagBeacon);

  // Equipped handheld tool mount inside right hand
  const toolAnchor = new THREE.Group();
  toolAnchor.position.set(0, 0.02, 0.08);
  toolAnchor.rotation.set(0.35, 0, -0.15);
  toolAnchor.scale.setScalar(0.82);
  rightHand.group.add(toolAnchor);
  let activeToolId: ToolId | null = null;
  let activeToolMesh: THREE.Group | null = null;

  const setEquippedTool = (tool: ToolId | null | undefined) => {
    const next = tool ?? null;
    if (next === activeToolId) return;
    if (activeToolMesh) {
      toolAnchor.remove(activeToolMesh);
      activeToolMesh = null;
    }
    activeToolId = next;
    if (next) {
      activeToolMesh = buildToolMesh(next, mats);
      toolAnchor.add(activeToolMesh);
    }
  };

  let emoteType: 'wave' | 'spark' | 'hop' | null = null;
  let emoteTime = 0;
  let currentName = name;
  let currentColor = colorHex;
  let isTagger = false;
  let nextBlink = 2.5 + Math.random() * 3.0;
  let blinkDur = 0;

  const setTagger = (flag: boolean) => {
    if (flag === isTagger) return;
    isTagger = flag;
    tagRing.visible = flag;
    tagBeacon.visible = flag;
    const displayColor = flag ? '#ef4444' : currentColor;
    const displayLabel = flag ? `TAGGER · ${currentName}` : currentName;
    accentGlowMat.color.set(displayColor);
    accentGlowMat.emissive.set(displayColor);
    nameplateTex.dispose();
    nameplateTex = makeNameplateTexture(displayLabel, displayColor, isSelf);
    nameplateMat.map = nameplateTex;
    nameplateMat.needsUpdate = true;
  };

  const setProfile = (newName: string, newColor: string) => {
    if (newName === currentName && newColor === currentColor) return;
    currentName = newName;
    currentColor = newColor;
    accentColor.set(newColor);
    const displayColor = isTagger ? '#ef4444' : newColor;
    const displayLabel = isTagger ? `TAGGER · ${newName}` : newName;
    accentGlowMat.color.set(displayColor);
    accentGlowMat.emissive.set(displayColor);
    (groundRing.material as THREE.MeshBasicMaterial).color.set(newColor);
    burstRingMat.color.set(newColor);

    nameplateTex.dispose();
    nameplateTex = makeNameplateTexture(displayLabel, displayColor, isSelf);
    nameplateMat.map = nameplateTex;
    nameplateMat.needsUpdate = true;
  };

  const showChatBubble = (text: string) => {
    if (chatTex) chatTex.dispose();
    chatTex = makeChatBubbleTexture(text, currentColor);
    chatMat.map = chatTex;
    chatMat.opacity = 1;
    chatMat.needsUpdate = true;
    chatSprite.visible = true;
    chatExpiresAt = performance.now() + 5500;
  };

  const triggerEmote = (emote: 'wave' | 'spark' | 'hop') => {
    emoteType = emote;
    emoteTime = 0.9;
    if (emote === 'spark') {
      burstRing.visible = true;
      burstRing.scale.setScalar(1);
      burstRingMat.opacity = 0.9;
    }
  };

  // Rig finger order in buildFloatingHand is [index, middle, ring, pinky, thumb],
  // while pose finger arrays are [thumb, index, middle, ring, pinky].
  const fingerMap = [1, 2, 3, 4, 0];

  const animateFingers = (
    fingers: FingerRig[],
    perFinger: [number, number, number, number, number] | undefined,
    fallbackOpen: number,
    dt: number,
  ) => {
    for (let i = 0; i < fingers.length; i++) {
      const f = fingers[i];
      const openFactor = perFinger ? perFinger[fingerMap[i]] : fallbackOpen;
      const curlTarget = THREE.MathUtils.lerp(1.18, 0.06, THREE.MathUtils.clamp(openFactor, 0, 1));
      const target = curlTarget + f.baseCurl * 0.35;
      f.proximal.rotation.x = THREE.MathUtils.damp(f.proximal.rotation.x, target, 20, dt);
      f.distal.rotation.x = THREE.MathUtils.damp(f.distal.rotation.x, target * 1.15, 20, dt);
    }
  };

  const applyPose = (pose: AvatarPoseData, dt: number, elapsed: number, immediate = false) => {
    const groundY = groundHeightAt(pose.worldX, pose.worldZ);
    let hopOffset = pose.jumpHeight || 0;
    if (emoteTime > 0) {
      emoteTime = Math.max(0, emoteTime - dt);
      const t = 1 - emoteTime / 0.9;
      if (emoteType === 'hop') {
        hopOffset = Math.max(hopOffset, Math.sin(t * Math.PI) * 0.72);
      }
      if (emoteType === 'spark') {
        burstRing.scale.setScalar(1 + t * 3.8);
        burstRingMat.opacity = Math.max(0, (1 - t) * 0.85);
        burstRing.position.y = 0.25 + t * 1.1;
        if (emoteTime === 0) burstRing.visible = false;
      }
    }

    const rate = isSelf ? 24 : 13;
    const alphaPos = immediate ? 1 : 1 - Math.exp(-rate * dt);
    const alphaRot = immediate ? 1 : 1 - Math.exp(-rate * dt);

    // Move root across island ground
    _targetPos.set(pose.worldX, groundY + hopOffset, pose.worldZ);
    if (immediate) {
      root.position.copy(_targetPos);
      root.rotation.y = pose.facingYaw;
    } else {
      root.position.lerp(_targetPos, alphaPos);
      // Shortest-angle yaw damping
      const diff = Math.atan2(
        Math.sin(pose.facingYaw - root.rotation.y),
        Math.cos(pose.facingYaw - root.rotation.y),
      );
      root.rotation.y += diff * alphaPos;
    }

    // Keep contact shadow glued to the ground even when jumping
    shadowDecal.position.y = 0.14 - hopOffset;
    groundRing.position.y = 0.145 - hopOffset;
    tagRing.position.y = 0.155 - hopOffset;
    if (isTagger) {
      tagBeacon.rotation.y = elapsed * 2.5;
      tagRing.scale.setScalar(1 + Math.sin(elapsed * 6) * 0.08);
    }
    setEquippedTool(pose.equippedTool);
    const shadowScale = THREE.MathUtils.clamp(1.0 - hopOffset * 0.35, 0.48, 1.0);
    shadowDecal.scale.setScalar(shadowScale);

    // Head 1-to-1 transform
    _targetPos.set(pose.headPos.x, pose.headPos.y, pose.headPos.z);
    _targetQuat.set(pose.headQuat.x, pose.headQuat.y, pose.headQuat.z, pose.headQuat.w);
    if (immediate) {
      headGroup.position.copy(_targetPos);
      headGroup.quaternion.copy(_targetQuat);
    } else {
      headGroup.position.lerp(_targetPos, alphaPos);
      headGroup.quaternion.slerp(_targetQuat, alphaRot);
    }

    // Gentle floating halo hover
    haloGroup.position.y = 0.43 + Math.sin(elapsed * 2.4) * 0.02;
    haloGroup.rotation.z = Math.sin(elapsed * 1.1) * 0.06;

    // Left hand 1-to-1 transform
    _targetPos.set(pose.leftHandPos.x, pose.leftHandPos.y, pose.leftHandPos.z);
    _targetQuat.set(
      pose.leftHandQuat.x,
      pose.leftHandQuat.y,
      pose.leftHandQuat.z,
      pose.leftHandQuat.w,
    );
    if (immediate) {
      leftHand.group.position.copy(_targetPos);
      leftHand.group.quaternion.copy(_targetQuat);
    } else {
      leftHand.group.position.lerp(_targetPos, alphaPos);
      leftHand.group.quaternion.slerp(_targetQuat, alphaRot);
    }

    // Right hand 1-to-1 transform
    _targetPos.set(pose.rightHandPos.x, pose.rightHandPos.y, pose.rightHandPos.z);
    _targetQuat.set(
      pose.rightHandQuat.x,
      pose.rightHandQuat.y,
      pose.rightHandQuat.z,
      pose.rightHandQuat.w,
    );
    if (immediate) {
      rightHand.group.position.copy(_targetPos);
      rightHand.group.quaternion.copy(_targetQuat);
    } else {
      rightHand.group.position.lerp(_targetPos, alphaPos);
      rightHand.group.quaternion.slerp(_targetQuat, alphaRot);
    }

    animateFingers(leftHand.fingers, pose.leftFingers, pose.leftFingerOpen, dt);
    animateFingers(rightHand.fingers, pose.rightFingers, pose.rightFingerOpen, dt);

    // Subtle organic eye blink
    nextBlink -= dt;
    if (nextBlink <= 0) {
      blinkDur = 0.13;
      nextBlink = 2.6 + Math.random() * 3.8;
    }
    if (blinkDur > 0) {
      blinkDur -= dt;
      const eyeScaleY = blinkDur > 0.04 ? 0.18 : 1.0;
      leftEye.scale.y = eyeScaleY;
      rightEye.scale.y = eyeScaleY;
    } else {
      leftEye.scale.y = THREE.MathUtils.damp(leftEye.scale.y, 1, 24, dt);
      rightEye.scale.y = THREE.MathUtils.damp(rightEye.scale.y, 1, 24, dt);
    }

    // Keep nameplate floating above current head height
    nameplate.position.set(headGroup.position.x, headGroup.position.y + 0.78, headGroup.position.z);

    // Update transient chat bubble
    if (chatSprite.visible) {
      const rem = chatExpiresAt - performance.now();
      chatSprite.position.set(
        headGroup.position.x,
        headGroup.position.y + 1.26,
        headGroup.position.z,
      );
      if (rem <= 0) {
        chatSprite.visible = false;
      } else if (rem < 600) {
        chatMat.opacity = rem / 600;
      }
    }
  };

  const getHandWorldPositions = (outLeft: THREE.Vector3, outRight: THREE.Vector3) => {
    const sy = Math.sin(root.rotation.y);
    const cy = Math.cos(root.rotation.y);
    const lx = leftHand.group.position.x;
    const lz = leftHand.group.position.z;
    outLeft.set(
      root.position.x + lx * cy + lz * sy,
      root.position.y + leftHand.group.position.y,
      root.position.z - lx * sy + lz * cy,
    );
    const rx = rightHand.group.position.x;
    const rz = rightHand.group.position.z;
    outRight.set(
      root.position.x + rx * cy + rz * sy,
      root.position.y + rightHand.group.position.y,
      root.position.z - rx * sy + rz * cy,
    );
  };

  return {
    root,
    headGroup,
    leftHandGroup: leftHand.group,
    rightHandGroup: rightHand.group,
    accentColor,
    setProfile,
    setTagger,
    getHandWorldPositions,
    showChatBubble,
    triggerEmote,
    applyPose,
    dispose: () => {
      nameplateTex.dispose();
      nameplateMat.dispose();
      if (chatTex) chatTex.dispose();
      chatMat.dispose();
      accentGlowMat.dispose();
      burstRingMat.dispose();
      tagRingMat.dispose();
      tagBeaconMat.dispose();
      (groundRing.material as THREE.Material).dispose();
      disposables.forEach((d) => d.dispose());
    },
  };
}
