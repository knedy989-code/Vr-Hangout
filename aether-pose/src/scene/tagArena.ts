import * as THREE from 'three';
import {
  TAG_ARENA_CENTER_X,
  TAG_ARENA_CENTER_Z,
  TAG_ARENA_HALF_SIZE,
} from '../types/scene';
import type { SceneMaterials } from './materials';
import { mergeMeshesByMaterial } from './mergeUtils';

export interface ArenaBlock {
  x: number;
  z: number;
  halfW: number;
  halfD: number;
  height: number;
}

export const TAG_ARENA_BLOCKS: ArenaBlock[] = [
  // Center raised tag pedestal
  { x: TAG_ARENA_CENTER_X, z: TAG_ARENA_CENTER_Z, halfW: 1.8, halfD: 1.8, height: 0.48 },
  // 4 symmetric cover pillars/blocks to juke around or jump onto
  { x: TAG_ARENA_CENTER_X - 5.4, z: TAG_ARENA_CENTER_Z - 5.4, halfW: 1.25, halfD: 1.25, height: 1.15 },
  { x: TAG_ARENA_CENTER_X + 5.4, z: TAG_ARENA_CENTER_Z - 5.4, halfW: 1.25, halfD: 1.25, height: 1.15 },
  { x: TAG_ARENA_CENTER_X - 5.4, z: TAG_ARENA_CENTER_Z + 5.4, halfW: 1.25, halfD: 1.25, height: 1.15 },
  { x: TAG_ARENA_CENTER_X + 5.4, z: TAG_ARENA_CENTER_Z + 5.4, halfW: 1.25, halfD: 1.25, height: 1.15 },
  // 2 low side vault benches
  { x: TAG_ARENA_CENTER_X, z: TAG_ARENA_CENTER_Z - 8.2, halfW: 2.3, halfD: 0.85, height: 0.56 },
  { x: TAG_ARENA_CENTER_X, z: TAG_ARENA_CENTER_Z + 8.2, halfW: 2.3, halfD: 0.85, height: 0.56 },
];

export function baseplateHeightAt(x: number, z: number): number {
  for (let i = 0; i < TAG_ARENA_BLOCKS.length; i++) {
    const b = TAG_ARENA_BLOCKS[i];
    if (Math.abs(x - b.x) <= b.halfW && Math.abs(z - b.z) <= b.halfD) {
      return b.height;
    }
  }
  return 0;
}

function makeBaseplateTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Classic crisp slate-graphite stud/grid baseplate texture
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle tile checkerboard
  ctx.fillStyle = '#3b4a62';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillRect(256, 256, 256, 256);

  // Stud/grid dots like a classic playground baseplate
  for (let gy = 0; gy < 8; gy++) {
    for (let gx = 0; gx < 8; gx++) {
      const cx = gx * 64 + 32;
      const cy = gy * 64 + 32;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
      ctx.beginPath();
      ctx.arc(cx, cy + 2, 13, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.beginPath();
      ctx.arc(cx, cy, 12, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Crisp grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 8; i++) {
    const p = i * 64;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(512, p);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(7, 7);
  tex.anisotropy = Math.max(1, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

export interface TagArenaSystem {
  group: THREE.Group;
  update: (elapsed: number, active: boolean) => void;
  dispose: () => void;
}

export function createTagArena(
  mats: SceneMaterials,
  maxAnisotropy: number,
): TagArenaSystem {
  const group = new THREE.Group();
  group.position.set(TAG_ARENA_CENTER_X, 0, TAG_ARENA_CENTER_Z);

  const disposables: Array<{ dispose: () => void }> = [];
  const plateTex = makeBaseplateTexture(maxAnisotropy);
  disposables.push(plateTex);

  const plateMat = new THREE.MeshStandardMaterial({
    map: plateTex,
    roughness: 0.72,
    metalness: 0.12,
  });
  const blockMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.65,
    metalness: 0.18,
  });
  const borderGlowMat = new THREE.MeshStandardMaterial({
    color: 0xf43f5e,
    emissive: 0xef4444,
    emissiveIntensity: 0.85,
    roughness: 0.25,
    metalness: 0.2,
  });
  disposables.push(plateMat, blockMat, borderGlowMat);

  const fullSize = (TAG_ARENA_HALF_SIZE + 0.9) * 2;
  const staticMeshes: THREE.Mesh[] = [];

  // Main thick floating Baseplate slab (top flush at y = 0)
  const slabGeo = new THREE.BoxGeometry(fullSize, 0.9, fullSize);
  const slab = new THREE.Mesh(slabGeo, plateMat);
  slab.position.y = -0.45;
  slab.receiveShadow = true;
  staticMeshes.push(slab);

  // Under-plate bevel support plinth + levitation core
  const subGeo = new THREE.BoxGeometry(fullSize - 2.4, 0.7, fullSize - 2.4);
  const subSlab = new THREE.Mesh(subGeo, mats.porcelainDark);
  subSlab.position.y = -1.25;
  staticMeshes.push(subSlab);

  const coreGeo = new THREE.OctahedronGeometry(1.3, 0);
  const core = new THREE.Mesh(coreGeo, borderGlowMat);
  core.position.y = -3.1;
  core.scale.set(1.2, 1.5, 1.2);
  group.add(core);
  disposables.push(coreGeo);

  // Perimeter glowing safety curb rails
  const edgeOffset = TAG_ARENA_HALF_SIZE + 0.45;
  const railLongGeo = new THREE.BoxGeometry(fullSize - 0.6, 0.22, 0.28);
  const railSideGeo = new THREE.BoxGeometry(0.28, 0.22, fullSize - 0.6);

  [-edgeOffset, edgeOffset].forEach((z) => {
    const r = new THREE.Mesh(railLongGeo, borderGlowMat);
    r.position.set(0, 0.11, z);
    staticMeshes.push(r);
  });
  [-edgeOffset, edgeOffset].forEach((x) => {
    const r = new THREE.Mesh(railSideGeo, borderGlowMat);
    r.position.set(x, 0.11, 0);
    staticMeshes.push(r);
  });

  // Corner beacons
  const beaconPillarGeo = new THREE.CylinderGeometry(0.22, 0.28, 2.1, 10);
  const beaconOrbGeo = new THREE.OctahedronGeometry(0.32, 0);
  const beacons: THREE.Mesh[] = [];
  disposables.push(beaconOrbGeo);

  [
    [-edgeOffset, -edgeOffset],
    [edgeOffset, -edgeOffset],
    [-edgeOffset, edgeOffset],
    [edgeOffset, edgeOffset],
  ].forEach(([bx, bz]) => {
    const p = new THREE.Mesh(beaconPillarGeo, mats.porcelainDark);
    p.position.set(bx, 1.05, bz);
    p.castShadow = true;
    staticMeshes.push(p);

    const orb = new THREE.Mesh(beaconOrbGeo, borderGlowMat);
    orb.position.set(bx, 2.5, bz);
    group.add(orb);
    beacons.push(orb);
  });

  // Raised jumpable obstacle blocks matching baseplateHeightAt(x, z)
  TAG_ARENA_BLOCKS.forEach((b, idx) => {
    const lx = b.x - TAG_ARENA_CENTER_X;
    const lz = b.z - TAG_ARENA_CENTER_Z;
    const geo = new THREE.BoxGeometry(b.halfW * 2, b.height, b.halfD * 2);
    const mesh = new THREE.Mesh(geo, idx === 0 ? mats.dais : blockMat);
    mesh.position.set(lx, b.height * 0.5, lz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    staticMeshes.push(mesh);

    const trimGeo = new THREE.BoxGeometry(b.halfW * 2 + 0.08, 0.07, b.halfD * 2 + 0.08);
    const trim = new THREE.Mesh(trimGeo, idx === 0 ? mats.brass : borderGlowMat);
    trim.position.set(lx, b.height - 0.03, lz);
    staticMeshes.push(trim);
  });

  const mergedArena = mergeMeshesByMaterial(staticMeshes, true);
  group.add(mergedArena.group);
  disposables.push(...mergedArena.geometries);

  const update = (elapsed: number, active: boolean) => {
    core.rotation.y = elapsed * 0.7;
    borderGlowMat.emissiveIntensity = active
      ? 0.9 + Math.sin(elapsed * 4.2) * 0.25
      : 0.45;
    for (let i = 0; i < beacons.length; i++) {
      beacons[i].rotation.y = elapsed * 1.4 + i;
      beacons[i].position.y = 2.45 + Math.sin(elapsed * 2.2 + i) * 0.14;
    }
  };

  return {
    group,
    update,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}
