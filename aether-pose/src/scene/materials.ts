import * as THREE from 'three';
import type { ProceduralTextureSet } from './textures';

export interface SceneMaterials {
  grass: THREE.MeshStandardMaterial;
  grassEdge: THREE.MeshStandardMaterial;
  cliff: THREE.MeshStandardMaterial;
  rock: THREE.MeshStandardMaterial;
  dais: THREE.MeshStandardMaterial;
  daisTrim: THREE.MeshStandardMaterial;
  bark: THREE.MeshStandardMaterial;
  foliage: THREE.MeshStandardMaterial;
  foliageAccent: THREE.MeshStandardMaterial;
  woodRed: THREE.MeshStandardMaterial;
  stoneLantern: THREE.MeshStandardMaterial;
  water: THREE.MeshStandardMaterial;
  crystal: THREE.MeshStandardMaterial;
  cloud: THREE.MeshStandardMaterial;
  // Avatar materials (high roughness/metalness contrast between porcelain, brass, glass)
  porcelain: THREE.MeshStandardMaterial;
  porcelainDark: THREE.MeshStandardMaterial;
  brass: THREE.MeshStandardMaterial;
  visorGlass: THREE.MeshStandardMaterial;
  eyeGlow: THREE.MeshStandardMaterial;
  jointRubber: THREE.MeshStandardMaterial;
  contactShadow: THREE.MeshBasicMaterial;
  dispose: () => void;
}

export function createSceneMaterials(
  tex: ProceduralTextureSet,
  isSoftwareGl: boolean,
): SceneMaterials {
  const grass = new THREE.MeshStandardMaterial({
    map: tex.grassMap,
    bumpMap: tex.grassBump,
    bumpScale: 0.08,
    roughness: 0.9,
    metalness: 0.0,
    color: 0xffffff,
  });

  const grassEdge = new THREE.MeshStandardMaterial({
    map: tex.grassMap,
    bumpMap: tex.grassBump,
    bumpScale: 0.06,
    roughness: 0.92,
    metalness: 0.0,
    color: 0x8bb66e,
  });

  const cliff = new THREE.MeshStandardMaterial({
    map: tex.cliffMap,
    bumpMap: tex.cliffBump,
    bumpScale: 0.16,
    roughness: 0.94,
    metalness: 0.04,
    flatShading: true,
    color: 0xd6c4b2,
  });

  const rock = new THREE.MeshStandardMaterial({
    map: tex.cliffMap,
    bumpMap: tex.cliffBump,
    bumpScale: 0.12,
    roughness: 0.88,
    metalness: 0.05,
    flatShading: true,
    color: 0xc2b8ac,
  });

  const dais = new THREE.MeshStandardMaterial({
    map: tex.stoneDaisMap,
    bumpMap: tex.stoneDaisBump,
    bumpScale: 0.05,
    roughness: 0.78,
    metalness: 0.06,
  });

  const daisTrim = new THREE.MeshStandardMaterial({
    color: 0x9b8f7e,
    roughness: 0.82,
    metalness: 0.08,
  });

  const bark = new THREE.MeshStandardMaterial({
    map: tex.barkMap,
    bumpMap: tex.barkBump,
    bumpScale: 0.09,
    roughness: 0.92,
    metalness: 0.0,
  });

  const foliage = new THREE.MeshStandardMaterial({
    color: 0x4f914e,
    roughness: 0.82,
    metalness: 0.0,
    flatShading: true,
  });

  const foliageAccent = new THREE.MeshStandardMaterial({
    color: 0x81b95e,
    roughness: 0.78,
    metalness: 0.0,
    flatShading: true,
  });

  const woodRed = new THREE.MeshStandardMaterial({
    color: 0xb64b36,
    roughness: 0.62,
    metalness: 0.04,
  });

  const stoneLantern = new THREE.MeshStandardMaterial({
    color: 0xb9b0a1,
    roughness: 0.86,
    metalness: 0.05,
  });

  const water = new THREE.MeshStandardMaterial({
    color: 0x46b3c7,
    roughness: 0.08,
    metalness: 0.12,
    transparent: true,
    opacity: isSoftwareGl ? 0.72 : 0.84,
    depthWrite: false,
  });

  const crystal = new THREE.MeshStandardMaterial({
    color: 0x5eead4,
    emissive: 0x0d9488,
    emissiveIntensity: 0.56,
    roughness: 0.12,
    metalness: 0.15,
    transparent: true,
    opacity: 0.82,
  });

  const cloud = new THREE.MeshStandardMaterial({
    color: 0xfaf7f2,
    roughness: 0.96,
    metalness: 0.0,
  });

  // Avatar: tactile matte-satin porcelain contrasted with brushed brass & glossy dark visor
  const porcelain = new THREE.MeshStandardMaterial({
    map: tex.porcelainMap,
    color: 0xf7f2e8,
    roughness: 0.28,
    metalness: 0.05,
  });

  const porcelainDark = new THREE.MeshStandardMaterial({
    color: 0x2f3b4a,
    roughness: 0.56,
    metalness: 0.18,
  });

  const brass = new THREE.MeshStandardMaterial({
    color: 0xd9a85b,
    roughness: 0.22,
    metalness: 0.92,
  });

  const visorGlass = new THREE.MeshStandardMaterial({
    color: 0x0f1a28,
    roughness: 0.07,
    metalness: 0.32,
  });

  const eyeGlow = new THREE.MeshStandardMaterial({
    color: 0x67e8f9,
    emissive: 0x22d3ee,
    emissiveIntensity: 1.45,
    roughness: 0.2,
    metalness: 0.0,
  });

  const jointRubber = new THREE.MeshStandardMaterial({
    color: 0x262f3b,
    roughness: 0.85,
    metalness: 0.08,
  });

  const contactShadow = new THREE.MeshBasicMaterial({
    map: tex.contactShadowMap,
    transparent: true,
    opacity: 0.46,
    depthWrite: false,
  });

  const all: THREE.Material[] = [
    grass,
    grassEdge,
    cliff,
    rock,
    dais,
    daisTrim,
    bark,
    foliage,
    foliageAccent,
    woodRed,
    stoneLantern,
    water,
    crystal,
    cloud,
    porcelain,
    porcelainDark,
    brass,
    visorGlass,
    eyeGlow,
    jointRubber,
    contactShadow,
  ];

  return {
    grass,
    grassEdge,
    cliff,
    rock,
    dais,
    daisTrim,
    bark,
    foliage,
    foliageAccent,
    woodRed,
    stoneLantern,
    water,
    crystal,
    cloud,
    porcelain,
    porcelainDark,
    brass,
    visorGlass,
    eyeGlow,
    jointRubber,
    contactShadow,
    dispose: () => {
      all.forEach((m) => m.dispose());
    },
  };
}
