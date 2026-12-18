import * as THREE from 'three';

/** Deterministic PRNG so procedural textures are stable and artifact-free. */
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ProceduralTextureSet {
  grassMap: THREE.CanvasTexture;
  grassBump: THREE.CanvasTexture;
  cliffMap: THREE.CanvasTexture;
  cliffBump: THREE.CanvasTexture;
  stoneDaisMap: THREE.CanvasTexture;
  stoneDaisBump: THREE.CanvasTexture;
  barkMap: THREE.CanvasTexture;
  barkBump: THREE.CanvasTexture;
  porcelainMap: THREE.CanvasTexture;
  contactShadowMap: THREE.CanvasTexture;
  softGlowMap: THREE.CanvasTexture;
  dispose: () => void;
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function configureTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  maxAnisotropy: number,
  repeatX = 1,
  repeatY = 1,
  wrap: THREE.Wrapping = THREE.RepeatWrapping,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = wrap;
  tex.wrapT = wrap;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

export function createProceduralTextures(maxAnisotropy: number): ProceduralTextureSet {
  const aniso = Math.max(1, maxAnisotropy);

  // 1. Meadow grass albedo + bump
  const [grassC, gCtx] = makeCanvas(512);
  const [grassB, gbCtx] = makeCanvas(512);
  const rngG = mulberry32(101);
  gCtx.fillStyle = '#4e7c44';
  gCtx.fillRect(0, 0, 512, 512);
  gbCtx.fillStyle = '#808080';
  gbCtx.fillRect(0, 0, 512, 512);

  // Broad painterly moss blotches
  for (let i = 0; i < 180; i++) {
    const x = rngG() * 512;
    const y = rngG() * 512;
    const r = 18 + rngG() * 52;
    const grad = gCtx.createRadialGradient(x, y, 2, x, y, r);
    const pick = rngG();
    const col =
      pick < 0.35
        ? 'rgba(96, 146, 68, 0.34)'
        : pick < 0.7
          ? 'rgba(60, 102, 56, 0.32)'
          : 'rgba(130, 168, 82, 0.25)';
    grad.addColorStop(0, col);
    grad.addColorStop(1, 'rgba(78,124,68,0)');
    gCtx.fillStyle = grad;
    gCtx.beginPath();
    gCtx.arc(x, y, r, 0, Math.PI * 2);
    gCtx.fill();
  }
  // Fine grass strokes
  for (let i = 0; i < 2400; i++) {
    const x = rngG() * 512;
    const y = rngG() * 512;
    const len = 4 + rngG() * 8;
    const angle = -Math.PI / 2 + (rngG() - 0.5) * 0.9;
    const lum = Math.floor(85 + rngG() * 90);
    gCtx.strokeStyle =
      rngG() > 0.5 ? `rgba(${lum - 20}, ${lum + 38}, ${lum - 42}, 0.5)` : `rgba(52, 86, 44, 0.45)`;
    gCtx.lineWidth = 1.1;
    gCtx.beginPath();
    gCtx.moveTo(x, y);
    gCtx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
    gCtx.stroke();

    const bv = Math.floor(100 + rngG() * 120);
    gbCtx.strokeStyle = `rgb(${bv},${bv},${bv})`;
    gbCtx.lineWidth = 1.2;
    gbCtx.beginPath();
    gbCtx.moveTo(x, y);
    gbCtx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
    gbCtx.stroke();
  }

  // 2. Stratified cliff rock albedo + bump
  const [cliffC, cCtx] = makeCanvas(512);
  const [cliffB, cbCtx] = makeCanvas(512);
  const rngC = mulberry32(202);
  cCtx.fillStyle = '#6c5d50';
  cCtx.fillRect(0, 0, 512, 512);
  cbCtx.fillStyle = '#787878';
  cbCtx.fillRect(0, 0, 512, 512);

  // Horizontal geological strata bands
  let yBand = 0;
  while (yBand < 512) {
    const h = 14 + rngC() * 34;
    const warm = rngC();
    const r = Math.floor(94 + warm * 46);
    const g = Math.floor(80 + warm * 34);
    const b = Math.floor(68 + warm * 24);
    cCtx.fillStyle = `rgb(${r},${g},${b})`;
    cCtx.fillRect(0, yBand, 512, h);

    const bh = Math.floor(80 + rngC() * 130);
    cbCtx.fillStyle = `rgb(${bh},${bh},${bh})`;
    cbCtx.fillRect(0, yBand, 512, h);

    // Subtle dark seam between strata
    cCtx.fillStyle = 'rgba(42, 34, 28, 0.45)';
    cCtx.fillRect(0, yBand, 512, 2 + rngC() * 3);
    cbCtx.fillStyle = 'rgba(30, 30, 30, 0.65)';
    cbCtx.fillRect(0, yBand, 512, 3);
    yBand += h;
  }
  // Vertical cracks & mineral flecks
  for (let i = 0; i < 60; i++) {
    const x0 = rngC() * 512;
    const y0 = rngC() * 512;
    const segs = 4 + Math.floor(rngC() * 6);
    cCtx.strokeStyle = `rgba(38, 30, 24, ${0.18 + rngC() * 0.25})`;
    cCtx.lineWidth = 1 + rngC() * 2;
    cbCtx.strokeStyle = 'rgba(20,20,20,0.6)';
    cbCtx.lineWidth = 2;
    cCtx.beginPath();
    cbCtx.beginPath();
    cCtx.moveTo(x0, y0);
    cbCtx.moveTo(x0, y0);
    let cx = x0;
    let cy = y0;
    for (let s = 0; s < segs; s++) {
      cx += (rngC() - 0.5) * 28;
      cy += 12 + rngC() * 24;
      cCtx.lineTo(cx, cy);
      cbCtx.lineTo(cx, cy);
    }
    cCtx.stroke();
    cbCtx.stroke();
  }
  // Speckles
  for (let i = 0; i < 1600; i++) {
    const x = rngC() * 512;
    const y = rngC() * 512;
    const sz = 1 + rngC() * 3;
    const light = rngC() > 0.5;
    cCtx.fillStyle = light ? 'rgba(185,168,148,0.18)' : 'rgba(40,34,28,0.22)';
    cCtx.fillRect(x, y, sz, sz);
    cbCtx.fillStyle = light ? 'rgba(220,220,220,0.2)' : 'rgba(40,40,40,0.25)';
    cbCtx.fillRect(x, y, sz, sz);
  }

  // 3. Carved sandstone dais (concentric sanctuary floor)
  const [daisC, dCtx] = makeCanvas(512);
  const [daisB, dbCtx] = makeCanvas(512);
  const rngD = mulberry32(303);
  const cx = 256;
  const cy = 256;
  dCtx.fillStyle = '#c8beaa';
  dCtx.fillRect(0, 0, 512, 512);
  dbCtx.fillStyle = '#b0b0b0';
  dbCtx.fillRect(0, 0, 512, 512);

  // Subtle sandstone grain
  for (let i = 0; i < 2000; i++) {
    const x = rngD() * 512;
    const y = rngD() * 512;
    const v = rngD() > 0.5 ? 'rgba(240,234,218,0.25)' : 'rgba(128,116,98,0.22)';
    dCtx.fillStyle = v;
    dCtx.fillRect(x, y, 2, 2);
  }
  // Concentric carved rings
  const rings = [242, 214, 178, 126, 72];
  rings.forEach((r, idx) => {
    dCtx.strokeStyle = idx % 2 === 0 ? 'rgba(104, 92, 76, 0.58)' : 'rgba(235, 224, 198, 0.5)';
    dCtx.lineWidth = idx === 0 ? 6 : 3;
    dCtx.beginPath();
    dCtx.arc(cx, cy, r, 0, Math.PI * 2);
    dCtx.stroke();

    dbCtx.strokeStyle = '#383838';
    dbCtx.lineWidth = idx === 0 ? 7 : 4;
    dbCtx.beginPath();
    dbCtx.arc(cx, cy, r, 0, Math.PI * 2);
    dbCtx.stroke();
  });
  // Radial stone slab joints
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const inner = i % 2 === 0 ? 72 : 126;
    dCtx.strokeStyle = 'rgba(98, 86, 70, 0.48)';
    dCtx.lineWidth = 2.5;
    dCtx.beginPath();
    dCtx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    dCtx.lineTo(cx + Math.cos(a) * 242, cy + Math.sin(a) * 242);
    dCtx.stroke();

    dbCtx.strokeStyle = '#404040';
    dbCtx.lineWidth = 3;
    dbCtx.beginPath();
    dbCtx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    dbCtx.lineTo(cx + Math.cos(a) * 242, cy + Math.sin(a) * 242);
    dbCtx.stroke();
  }
  // Subtle compass emblem inlaid in warm brass tone
  dCtx.strokeStyle = 'rgba(176, 134, 68, 0.65)';
  dCtx.lineWidth = 3;
  dCtx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 - Math.PI / 2;
    const r = i % 2 === 0 ? 64 : 26;
    if (i === 0) dCtx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    else dCtx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  dCtx.closePath();
  dCtx.stroke();

  // 4. Wood bark albedo + bump
  const [barkC, bkCtx] = makeCanvas(256);
  const [barkB, bkbCtx] = makeCanvas(256);
  const rngB = mulberry32(404);
  bkCtx.fillStyle = '#5c4230';
  bkCtx.fillRect(0, 0, 256, 256);
  bkbCtx.fillStyle = '#808080';
  bkbCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 160; i++) {
    const x = rngB() * 256;
    const w = 1 + rngB() * 4;
    const dark = rngB() > 0.45;
    bkCtx.fillStyle = dark ? 'rgba(46, 30, 20, 0.48)' : 'rgba(122, 88, 62, 0.36)';
    bkCtx.fillRect(x, 0, w, 256);
    bkbCtx.fillStyle = dark ? 'rgba(35,35,35,0.5)' : 'rgba(200,200,200,0.45)';
    bkbCtx.fillRect(x, 0, w, 256);
  }

  // 5. Fine ceramic porcelain micro-speckle texture for avatar
  const [porcC, pCtx] = makeCanvas(256);
  const rngP = mulberry32(505);
  pCtx.fillStyle = '#f2ede4';
  pCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 900; i++) {
    const x = rngP() * 256;
    const y = rngP() * 256;
    const sz = 0.6 + rngP() * 1.4;
    pCtx.fillStyle = rngP() > 0.3 ? 'rgba(196, 184, 166, 0.22)' : 'rgba(120, 108, 92, 0.16)';
    pCtx.beginPath();
    pCtx.arc(x, y, sz, 0, Math.PI * 2);
    pCtx.fill();
  }

  // 6. Soft radial contact shadow decal
  const [shadC, sCtx] = makeCanvas(256);
  const sGrad = sCtx.createRadialGradient(128, 128, 8, 128, 128, 124);
  sGrad.addColorStop(0, 'rgba(12, 18, 22, 0.68)');
  sGrad.addColorStop(0.45, 'rgba(12, 18, 22, 0.32)');
  sGrad.addColorStop(1, 'rgba(12, 18, 22, 0.0)');
  sCtx.fillStyle = sGrad;
  sCtx.fillRect(0, 0, 256, 256);

  // 7. Soft circular glow sprite for particles / floating motes / mist
  const [glowC, glCtx] = makeCanvas(128);
  const glGrad = glCtx.createRadialGradient(64, 64, 2, 64, 64, 62);
  glGrad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
  glGrad.addColorStop(0.35, 'rgba(255, 255, 255, 0.55)');
  glGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  glCtx.fillStyle = glGrad;
  glCtx.fillRect(0, 0, 128, 128);

  const grassMap = configureTexture(grassC, true, aniso, 2.5, 2.5);
  const grassBump = configureTexture(grassB, false, aniso, 2.5, 2.5);
  const cliffMap = configureTexture(cliffC, true, aniso, 2, 1.5);
  const cliffBump = configureTexture(cliffB, false, aniso, 2, 1.5);
  const stoneDaisMap = configureTexture(
    daisC,
    true,
    aniso,
    1,
    1,
    THREE.ClampToEdgeWrapping,
  );
  const stoneDaisBump = configureTexture(
    daisB,
    false,
    aniso,
    1,
    1,
    THREE.ClampToEdgeWrapping,
  );
  const barkMap = configureTexture(barkC, true, aniso, 1, 2);
  const barkBump = configureTexture(barkB, false, aniso, 1, 2);
  const porcelainMap = configureTexture(porcC, true, aniso, 1, 1);
  const contactShadowMap = configureTexture(
    shadC,
    false,
    aniso,
    1,
    1,
    THREE.ClampToEdgeWrapping,
  );
  const softGlowMap = configureTexture(
    glowC,
    false,
    aniso,
    1,
    1,
    THREE.ClampToEdgeWrapping,
  );

  return {
    grassMap,
    grassBump,
    cliffMap,
    cliffBump,
    stoneDaisMap,
    stoneDaisBump,
    barkMap,
    barkBump,
    porcelainMap,
    contactShadowMap,
    softGlowMap,
    dispose: () => {
      grassMap.dispose();
      grassBump.dispose();
      cliffMap.dispose();
      cliffBump.dispose();
      stoneDaisMap.dispose();
      stoneDaisBump.dispose();
      barkMap.dispose();
      barkBump.dispose();
      porcelainMap.dispose();
      contactShadowMap.dispose();
      softGlowMap.dispose();
    },
  };
}
