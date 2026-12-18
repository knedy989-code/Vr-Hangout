import * as THREE from 'three';
import type { LightingMood } from '../types/scene';

interface MoodPreset {
  topColor: number;
  midColor: number;
  horizonColor: number;
  bottomColor: number;
  fogColor: number;
  fogDensity: number;
  sunColor: number;
  sunIntensity: number;
  sunPos: [number, number, number];
  sunDiscColor: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  rimColor: number;
  rimIntensity: number;
  exposure: number;
  lanternGlow: number;
}

export const MOOD_PRESETS: Record<LightingMood, MoodPreset> = {
  daylight: {
    topColor: 0x3b82d6,
    midColor: 0x7cb9e8,
    horizonColor: 0xd9eef9,
    bottomColor: 0x9ac5e0,
    fogColor: 0xd4eaf7,
    fogDensity: 0.0085,
    sunColor: 0xfff3dc,
    sunIntensity: 2.35,
    sunPos: [16, 22, 14],
    sunDiscColor: 0xfff9e6,
    hemiSky: 0x9fd2ff,
    hemiGround: 0x607b55,
    hemiIntensity: 1.05,
    rimColor: 0xc2e6ff,
    rimIntensity: 0.85,
    exposure: 1.08,
    lanternGlow: 0.65,
  },
  golden: {
    topColor: 0x2f4b82,
    midColor: 0xb76e65,
    horizonColor: 0xf6c28b,
    bottomColor: 0x8b6a72,
    fogColor: 0xe6ad7c,
    fogDensity: 0.0105,
    sunColor: 0xffc682,
    sunIntensity: 2.55,
    sunPos: [-22, 10, -14],
    sunDiscColor: 0xffe4ad,
    hemiSky: 0xffb380,
    hemiGround: 0x4b4252,
    hemiIntensity: 0.88,
    rimColor: 0xffd29d,
    rimIntensity: 1.15,
    exposure: 1.05,
    lanternGlow: 1.8,
  },
  twilight: {
    topColor: 0x0b152a,
    midColor: 0x1e325c,
    horizonColor: 0x4d628c,
    bottomColor: 0x101c33,
    fogColor: 0x283c63,
    fogDensity: 0.012,
    sunColor: 0xaec8ff,
    sunIntensity: 1.25,
    sunPos: [14, 18, -16],
    sunDiscColor: 0xdce8ff,
    hemiSky: 0x5c7eb8,
    hemiGround: 0x1c2833,
    hemiIntensity: 0.72,
    rimColor: 0x67e8f9,
    rimIntensity: 1.1,
    exposure: 1.0,
    lanternGlow: 2.8,
  },
};

export interface SkyAndLighting {
  skyMesh: THREE.Mesh;
  keyLight: THREE.DirectionalLight;
  rimLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  applyMood: (mood: LightingMood, renderer: THREE.WebGLRenderer, scene: THREE.Scene) => void;
  updateStars: (elapsed: number) => void;
  dispose: () => void;
}

export function createSkyAndLighting(
  scene: THREE.Scene,
  isSoftwareGl: boolean,
): SkyAndLighting {
  const skyGeo = new THREE.SphereGeometry(120, 32, 24);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTopColor: { value: new THREE.Color(MOOD_PRESETS.daylight.topColor) },
      uMidColor: { value: new THREE.Color(MOOD_PRESETS.daylight.midColor) },
      uHorizonColor: { value: new THREE.Color(MOOD_PRESETS.daylight.horizonColor) },
      uBottomColor: { value: new THREE.Color(MOOD_PRESETS.daylight.bottomColor) },
      uSunDir: { value: new THREE.Vector3(16, 22, 14).normalize() },
      uSunColor: { value: new THREE.Color(MOOD_PRESETS.daylight.sunDiscColor) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTopColor;
      uniform vec3 uMidColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uBottomColor;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      varying vec3 vWorldDir;

      void main() {
        float y = vWorldDir.y;
        vec3 col;
        if (y >= 0.0) {
          float t1 = smoothstep(0.0, 0.28, y);
          float t2 = smoothstep(0.22, 0.85, y);
          col = mix(uHorizonColor, uMidColor, t1);
          col = mix(col, uTopColor, t2);
        } else {
          float tb = smoothstep(0.0, -0.48, y);
          col = mix(uHorizonColor, uBottomColor, tb);
        }

        // Subtle crisp sun/moon disc & soft atmospheric halo
        float sunDot = max(dot(normalize(vWorldDir), normalize(uSunDir)), 0.0);
        float halo = pow(sunDot, 14.0) * 0.28;
        float glow = pow(sunDot, 140.0) * 0.65;
        float disc = smoothstep(0.9968, 0.9985, sunDot) * 1.1;
        col += uSunColor * (halo + glow + disc);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.renderOrder = -10;
  scene.add(skyMesh);

  // Subtle twinkling star field visible mainly during twilight
  const starCount = 260;
  const starPos = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const theta = (i * 2.399963) % (Math.PI * 2);
    const u = Math.sin(i * 12.9898) * 43758.5453;
    const randY = Math.abs(u - Math.floor(u));
    const phi = Math.acos(0.12 + randY * 0.88);
    const r = 98;
    starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    starPos[i * 3 + 1] = r * Math.cos(phi);
    starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const starMat = new THREE.PointsMaterial({
    color: 0xe6f0ff,
    size: 0.75,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const stars = new THREE.Points(starGeo, starMat);
  scene.add(stars);

  // Balanced 3-point lighting rig (warm key, cool hemisphere fill, crisp rim)
  const hemiLight = new THREE.HemisphereLight(0x9fd2ff, 0x607b55, 1.05);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xfff3dc, 2.35);
  keyLight.position.set(16, 22, 14);
  keyLight.castShadow = !isSoftwareGl;
  if (!isSoftwareGl) {
    keyLight.shadow.mapSize.set(512, 512);
    const d = 12;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.camera.near = 4;
    keyLight.shadow.camera.far = 60;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.025;
  }
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0xc2e6ff, 0.85);
  rimLight.position.set(-14, 9, -15);
  scene.add(rimLight);

  let currentMood: LightingMood = 'daylight';

  const applyMood = (
    mood: LightingMood,
    renderer: THREE.WebGLRenderer,
    targetScene: THREE.Scene,
  ) => {
    currentMood = mood;
    const p = MOOD_PRESETS[mood];
    skyMat.uniforms.uTopColor.value.setHex(p.topColor);
    skyMat.uniforms.uMidColor.value.setHex(p.midColor);
    skyMat.uniforms.uHorizonColor.value.setHex(p.horizonColor);
    skyMat.uniforms.uBottomColor.value.setHex(p.bottomColor);
    skyMat.uniforms.uSunDir.value.set(...p.sunPos).normalize();
    skyMat.uniforms.uSunColor.value.setHex(p.sunDiscColor);

    targetScene.background = new THREE.Color(p.horizonColor);
    targetScene.fog = new THREE.FogExp2(p.fogColor, p.fogDensity);

    keyLight.color.setHex(p.sunColor);
    keyLight.intensity = p.sunIntensity;
    keyLight.position.set(...p.sunPos);

    hemiLight.color.setHex(p.hemiSky);
    hemiLight.groundColor.setHex(p.hemiGround);
    hemiLight.intensity = p.hemiIntensity;

    rimLight.color.setHex(p.rimColor);
    rimLight.intensity = p.rimIntensity;

    renderer.toneMappingExposure = p.exposure;
    starMat.opacity = mood === 'twilight' ? 0.85 : mood === 'golden' ? 0.22 : 0.0;
  };

  const updateStars = (elapsed: number) => {
    if (currentMood === 'twilight') {
      starMat.opacity = 0.72 + Math.sin(elapsed * 1.4) * 0.14;
      stars.rotation.y = elapsed * 0.008;
    }
  };

  return {
    skyMesh,
    keyLight,
    rimLight,
    hemiLight,
    applyMood,
    updateStars,
    dispose: () => {
      skyGeo.dispose();
      skyMat.dispose();
      starGeo.dispose();
      starMat.dispose();
    },
  };
}
