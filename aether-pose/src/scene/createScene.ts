import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createProceduralTextures } from './textures';
import { createSceneMaterials } from './materials';
import { createFloatingIsland, groundHeightAt } from './island';
import { createIslandProps } from './props';
import { createTagArena } from './tagArena';
import { createSkyAndLighting, MOOD_PRESETS } from './sky';
import { createPlayerAvatarRig, type PlayerAvatarRig } from './avatar';
import {
  applyDemoPose,
  mapHandsOnlyToAvatar,
  mapPoseLandmarksToAvatar,
  resetPoseFilters,
} from '../tracking/poseMath';
import { BodyLocomotionDetector } from '../tracking/locomotion';
import {
  playBounceSound,
  playChimeSound,
  playPickupSound,
  playSparkSound,
  playTagAlertSound,
} from '../audio/soundEngine';
import {
  createDefaultPose,
  TAG_ARENA_CENTER_X,
  TAG_ARENA_CENTER_Z,
  TAG_ARENA_HALF_SIZE,
  type AvatarPoseData,
  type CameraPreset,
  type LightingMood,
  type NormalizedLandmark,
  type PlayerState,
  type SceneSettings,
  type TagGameState,
  type ToolId,
  type TrackedHandFrame,
} from '../types/scene';

const MAX_WALK_RADIUS = 7.15;
const WALK_SPEED = 1.95;
const JUMP_VELOCITY = 5.6;
const JUMP_GRAVITY = 13.8;

// Pre-allocated math helpers for zero GC in render loop
const _moveForward = new THREE.Vector3();
const _moveRight = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);
const _camGoalPos = new THREE.Vector3();
const _camGoalTarget = new THREE.Vector3();
const _followOffset = new THREE.Vector3();
const _camOffset = new THREE.Vector3();
const _camSpherical = new THREE.Spherical();
const _handWorldL = new THREE.Vector3();
const _handWorldR = new THREE.Vector3();
const _handPositions: THREE.Vector3[] = [_handWorldL, _handWorldR];
const _playerWorldPos = new THREE.Vector3();
const _pointerNdc = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();

function detectSoftwareGl(): boolean {
  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

export interface SceneCallbacks {
  onLocalPoseTick: (pose: AvatarPoseData) => void;
  onToolEquipChange?: (tool: ToolId | null) => void;
  onToolUse?: (tool: ToolId) => void;
  onWebglError?: (msg: string) => void;
}

export interface HangoutSceneController {
  setSettings: (next: SceneSettings) => void;
  setJoined: (joined: boolean, name: string, color: string) => void;
  setLocalProfile: (name: string, color: string) => void;
  setLocalLandmarks: (landmarks: NormalizedLandmark[] | null) => void;
  setLocalHands: (hands: TrackedHandFrame[] | null) => void;
  syncPlayers: (selfId: string | null, players: PlayerState[], tagState?: TagGameState) => void;
  upsertPlayer: (player: PlayerState, isSelf: boolean) => void;
  removePlayer: (playerId: string) => void;
  updateRemotePose: (playerId: string, pose: AvatarPoseData) => void;
  showPlayerChat: (playerId: string, text: string) => void;
  triggerPlayerEmote: (playerId: string, emote: 'wave' | 'spark' | 'hop') => void;
  triggerLocalEmote: (emote: 'wave' | 'spark' | 'hop') => void;
  setTagState: (
    tagState: TagGameState,
    teleports?: Array<{ playerId: string; worldX: number; worldZ: number; facingYaw: number }>,
  ) => void;
  equipTool: (tool: ToolId | null) => void;
  useEquippedTool: () => void;
  triggerRemoteToolUse: (playerId: string, tool: ToolId) => void;
  applyCameraPreset: (preset: CameraPreset) => void;
  dispose: () => void;
}

export function createHangoutScene(
  mount: HTMLDivElement,
  initialSettings: SceneSettings,
  initialName: string,
  initialColor: string,
  callbacks: SceneCallbacks,
): HangoutSceneController {
  const isSoftwareGl = detectSoftwareGl();

  const renderer = new THREE.WebGLRenderer({
    antialias: !isSoftwareGl,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.25));
  renderer.shadowMap.enabled = !isSoftwareGl;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.setSize(mount.clientWidth || window.innerWidth, mount.clientHeight || window.innerHeight);
  mount.innerHTML = '';
  mount.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    48,
    (mount.clientWidth || window.innerWidth) / Math.max(1, mount.clientHeight || window.innerHeight),
    0.1,
    260,
  );
  camera.position.set(0, 5.2, 13.8);

  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const envTex = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  pmremGenerator.dispose();

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = !isSoftwareGl;
  controls.dampingFactor = 0.06;
  controls.minDistance = 2.6;
  controls.maxDistance = 32;
  controls.maxPolarAngle = Math.PI * 0.56;
  controls.target.set(0, 1.4, 0);
  controls.update();

  // Procedural textures, materials, sky, floating island, props & Tag baseplate arena
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const textures = createProceduralTextures(maxAniso);
  const materials = createSceneMaterials(textures, isSoftwareGl);
  const sky = createSkyAndLighting(scene, isSoftwareGl);
  const island = createFloatingIsland(materials, textures, isSoftwareGl);
  const tagArena = createTagArena(materials, maxAniso);

  const playersGroup = new THREE.Group();
  scene.add(island.group);
  scene.add(island.cloudsGroup);
  scene.add(tagArena.group);
  scene.add(playersGroup);

  let currentSettings: SceneSettings = { ...initialSettings };
  sky.applyMood(currentSettings.mood, renderer, scene);

  // Player rigs & Tag state
  let isJoined = false;
  let hasAdoptedSpawn = false;
  let selfId: string | null = null;
  let localPose: AvatarPoseData = createDefaultPose(0, 0.85, 0);
  let activeTagState: TagGameState = { active: false, taggerId: null, cooldownUntil: 0 };

  const localRig = createPlayerAvatarRig(initialName, initialColor, materials, true);
  playersGroup.add(localRig.root);
  localRig.applyPose(localPose, 0.016, 0, true);

  interface RemoteEntry {
    rig: PlayerAvatarRig;
    pose: AvatarPoseData;
  }
  const remotePlayers = new Map<string, RemoteEntry>();

  let jumpVelocityY = 0;
  let pendingJumpTrigger = false;

  const fireToolEffect = (tool: ToolId, pos: THREE.Vector3, isLocal: boolean) => {
    if (tool === 'bell') {
      playChimeSound(880);
      props.triggerToolBurst(pos, 0xfbbf24);
    } else if (tool === 'wand') {
      playSparkSound();
      props.triggerToolBurst(pos, 0x22d3ee);
    } else if (tool === 'torch') {
      playSparkSound();
      props.triggerToolBurst(pos, 0xf97316);
    } else {
      playBounceSound();
      props.triggerToolBurst(pos, 0x34d399);
    }
    if (isLocal) {
      callbacks.onToolUse?.(tool);
    }
  };

  const setEquippedTool = (tool: ToolId | null) => {
    if ((localPose.equippedTool ?? null) === tool) return;
    localPose.equippedTool = tool;
    playPickupSound();
    callbacks.onToolEquipChange?.(tool);
  };

  const props = createIslandProps(materials, {
    onPickupTool: (tool) => {
      setEquippedTool(tool);
    },
    onUseTool: (tool, worldPos) => {
      fireToolEffect(tool, worldPos, true);
    },
    onBouncePad: () => {
      jumpVelocityY = JUMP_VELOCITY * 1.62;
      playBounceSound();
    },
    onChimeRing: () => {
      playChimeSound(740);
    },
    onBallHit: () => {
      playBounceSound();
    },
  });
  island.group.add(props.group);

  if (!isSoftwareGl) {
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    renderer.compile(scene, camera);
  }

  let latestLandmarks: NormalizedLandmark[] | null = null;
  let latestHands: TrackedHandFrame[] | null = null;
  let lastPoseArrivedAt = 0;
  let lastHandsArrivedAt = 0;
  let poseDirty = false;
  let handsDirty = false;
  let latestPoseDt = 0.033;
  let latestHandsDt = 0.08;
  let activeMood: LightingMood = currentSettings.mood;
  const locomotion = new BodyLocomotionDetector();

  // Optional Shift+Mouse free hand positioning when camera tracking is off
  let shiftHeld = false;
  const manualHandOffset = { x: 0.65, y: 1.32, z: 0.55, active: false };

  let cameraTransitionActive = false;
  let userDragging = false;
  controls.addEventListener('start', () => {
    cameraTransitionActive = false;
    userDragging = true;
  });
  controls.addEventListener('end', () => {
    userDragging = false;
  });

  const computeCameraGoal = (preset: CameraPreset) => {
    if (!isJoined) {
      _camGoalPos.set(0, 4.9, 13.6);
      _camGoalTarget.set(0, 1.35, -0.4);
      return;
    }
    const px = localPose.worldX;
    const pz = localPose.worldZ;
    const yaw = localPose.facingYaw;
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);

    if (preset === 'mirror') {
      _camGoalPos.set(px + sinY * 4.4, 2.25, pz + cosY * 4.4);
      _camGoalTarget.set(px, 1.52, pz);
    } else if (preset === 'overview') {
      if (activeTagState.active || px >= 22) {
        _camGoalPos.set(TAG_ARENA_CENTER_X + 16, 15, TAG_ARENA_CENTER_Z + 22);
        _camGoalTarget.set(TAG_ARENA_CENTER_X, 0.8, TAG_ARENA_CENTER_Z);
      } else {
        _camGoalPos.set(11.5, 9.5, 16.5);
        _camGoalTarget.set(0, 1.0, -0.5);
      }
    } else {
      _camGoalPos.set(px - sinY * 5.2, 3.05, pz - cosY * 5.2);
      _camGoalTarget.set(px + sinY * 1.1, 1.62, pz + cosY * 1.1);
    }
  };

  const applyTaggerVisuals = () => {
    const isSelfTagger =
      activeTagState.active &&
      Boolean(
        (selfId && activeTagState.taggerId === selfId) ||
          (!selfId && activeTagState.taggerId === 'local'),
      );
    localRig.setTagger(isSelfTagger);
    remotePlayers.forEach((entry, id) => {
      entry.rig.setTagger(activeTagState.active && activeTagState.taggerId === id);
    });
  };

  // Keyboard walking + tool hotkeys
  const keys = new Set<string>();
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Shift') shiftHeld = true;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    keys.add(e.code);

    if (!isJoined) return;
    if (e.code === 'Digit1') setEquippedTool('wand');
    else if (e.code === 'Digit2') setEquippedTool('bell');
    else if (e.code === 'Digit3') setEquippedTool('torch');
    else if (e.code === 'Digit4') setEquippedTool('racket');
    else if (e.code === 'KeyQ') setEquippedTool(null);
    else if (e.code === 'KeyF' && localPose.equippedTool) {
      localRig.getHandWorldPositions(_handWorldL, _handWorldR);
      fireToolEffect(localPose.equippedTool, _handWorldR, true);
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === 'Shift') {
      shiftHeld = false;
      manualHandOffset.active = false;
    }
    keys.delete(e.code);
  };
  const onWindowBlur = () => {
    keys.clear();
    shiftHeld = false;
    manualHandOffset.active = false;
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);

  // Pointer interaction: click props/tools in 3D, or hold Shift + move mouse to freely steer your hand
  const onPointerMove = (e: PointerEvent) => {
    if (!isJoined || !shiftHeld || (latestLandmarks && latestLandmarks.length >= 23)) return;
    const rect = renderer.domElement.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
    manualHandOffset.active = true;
    const sign = currentSettings.cameraPreset === 'third' ? -1 : 1;
    manualHandOffset.x = THREE.MathUtils.clamp(nx * 1.9 * sign, -2.0, 2.0);
    manualHandOffset.y = THREE.MathUtils.clamp(1.45 + ny * 1.35, 0.25, 3.0);
    manualHandOffset.z = 0.72;
  };

  const onCanvasClick = (e: MouseEvent) => {
    if (!isJoined) return;
    const rect = renderer.domElement.getBoundingClientRect();
    _pointerNdc.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    _pointerNdc.y = -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
    _raycaster.setFromCamera(_pointerNdc, camera);
    const hits = _raycaster.intersectObject(props.group, true);
    if (hits.length > 0 && hits[0].distance < 16) {
      if (props.interactAtPoint(hits[0].point)) {
        return;
      }
    }
    if (localPose.equippedTool) {
      localRig.getHandWorldPositions(_handWorldL, _handWorldR);
      fireToolEffect(localPose.equippedTool, _handWorldR, true);
    }
  };

  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('click', onCanvasClick);

  const onResize = () => {
    const w = mount.clientWidth || window.innerWidth;
    const h = Math.max(1, mount.clientHeight || window.innerHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  window.addEventListener('resize', onResize);

  const onContextLost = (e: Event) => {
    e.preventDefault();
    callbacks.onWebglError?.('WebGL context was lost. Waiting to restore…');
  };
  const onContextRestored = () => {
    callbacks.onWebglError?.('');
  };
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

  const removeRemoteEntry = (id: string) => {
    const entry = remotePlayers.get(id);
    if (!entry) return;
    playersGroup.remove(entry.rig.root);
    entry.rig.dispose();
    remotePlayers.delete(id);
  };

  let disposed = false;
  let frameId = 0;
  let frameCount = 0;
  let lastTime = performance.now();
  const startTime = lastTime;

  function afterDraw(cb: () => void) {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        frameId = window.setTimeout(cb, 80);
      }
    };
    frameId = window.setTimeout(poll, 5);
  }

  function tick() {
    if (disposed) return;
    const now = performance.now();
    const dt = Math.min(0.08, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;
    const elapsed = (now - startTime) / 1000;

    // 1. Update island, sky & active zone
    const preset = MOOD_PRESETS[activeMood];
    const inTagZone = activeTagState.active || localPose.worldX >= 22;
    island.update(elapsed, dt, preset.lanternGlow);
    if (inTagZone) {
      tagArena.update(elapsed, activeTagState.active);
    }
    sky.updateStars(elapsed);

    // 2. Grace timeouts if MediaPipe misses frames temporarily
    const poseFresh = Boolean(latestLandmarks && now - lastPoseArrivedAt < 650);
    const handsFresh = Boolean(latestHands && latestHands.length > 0 && now - lastHandsArrivedAt < 650);
    if (latestLandmarks && now - lastPoseArrivedAt > 1400 && !handsFresh) {
      latestLandmarks = null;
      resetPoseFilters();
      locomotion.reset();
    }

    // 3. Pre-join gentle showcase orbit around the floating island
    if (!isJoined) {
      const orbitA = elapsed * 0.14;
      camera.position.set(
        Math.sin(orbitA) * 14.5,
        5.1 + Math.sin(elapsed * 0.25) * 0.4,
        Math.cos(orbitA) * 14.5,
      );
      controls.target.set(0, 1.35, -0.35);
      controls.update();
    } else {
      const prevX = localPose.worldX;
      const prevZ = localPose.worldZ;

      const loco = locomotion.tick(dt, poseFresh);
      if (
        (pendingJumpTrigger || keys.has('Space')) &&
        localPose.jumpHeight <= 0.02 &&
        jumpVelocityY <= 0
      ) {
        jumpVelocityY = JUMP_VELOCITY;
      }
      pendingJumpTrigger = false;

      if (jumpVelocityY !== 0 || localPose.jumpHeight > 0) {
        localPose.jumpHeight += jumpVelocityY * dt;
        jumpVelocityY -= JUMP_GRAVITY * dt;
        if (localPose.jumpHeight <= 0) {
          localPose.jumpHeight = 0;
          jumpVelocityY = 0;
        }
      }

      camera.getWorldDirection(_moveForward);
      _moveForward.y = 0;
      if (_moveForward.lengthSq() > 0.0001) _moveForward.normalize();
      _moveRight.crossVectors(_moveForward, _worldUp).normalize();

      let moveZ = 0;
      let moveX = 0;
      if (keys.has('KeyW') || keys.has('ArrowUp')) moveZ += 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) moveZ -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) moveX += 1;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) moveX -= 1;

      const isSelfTagger =
        activeTagState.active &&
        ((selfId && activeTagState.taggerId === selfId) ||
          (!selfId && activeTagState.taggerId === 'local'));
      const speedMult = isSelfTagger ? 1.12 : 1.0;

      let vx = 0;
      let vz = 0;
      if (moveX !== 0 || moveZ !== 0) {
        const len = Math.hypot(moveX, moveZ);
        vx =
          (_moveForward.x * (moveZ / len) + _moveRight.x * (moveX / len)) *
          WALK_SPEED *
          speedMult *
          dt;
        vz =
          (_moveForward.z * (moveZ / len) + _moveRight.z * (moveX / len)) *
          WALK_SPEED *
          speedMult *
          dt;
      } else if (loco.walkSpeed > 0.08) {
        vx = _moveForward.x * loco.walkSpeed * speedMult * dt;
        vz = _moveForward.z * loco.walkSpeed * speedMult * dt;
      }

      if (vx !== 0 || vz !== 0) {
        let nx = localPose.worldX + vx;
        let nz = localPose.worldZ + vz;
        if (activeTagState.active || localPose.worldX >= 22) {
          nx = THREE.MathUtils.clamp(
            nx,
            TAG_ARENA_CENTER_X - TAG_ARENA_HALF_SIZE,
            TAG_ARENA_CENTER_X + TAG_ARENA_HALF_SIZE,
          );
          nz = THREE.MathUtils.clamp(
            nz,
            TAG_ARENA_CENTER_Z - TAG_ARENA_HALF_SIZE,
            TAG_ARENA_CENTER_Z + TAG_ARENA_HALF_SIZE,
          );
        } else {
          const dist = Math.hypot(nx, nz);
          if (dist > MAX_WALK_RADIUS) {
            const clampScale = MAX_WALK_RADIUS / dist;
            nx *= clampScale;
            nz *= clampScale;
          }
        }
        localPose.worldX = nx;
        localPose.worldZ = nz;
        const targetYaw = Math.atan2(vx, vz);
        const diff = Math.atan2(
          Math.sin(targetYaw - localPose.facingYaw),
          Math.cos(targetYaw - localPose.facingYaw),
        );
        localPose.facingYaw += diff * (1 - Math.exp(-9 * dt));
      }

      const dx = localPose.worldX - prevX;
      const dz = localPose.worldZ - prevZ;

      if (cameraTransitionActive) {
        const alpha = 1 - Math.exp(-5.5 * dt);
        camera.position.lerp(_camGoalPos, alpha);
        controls.target.lerp(_camGoalTarget, alpha);
        if (
          camera.position.distanceTo(_camGoalPos) < 0.05 &&
          controls.target.distanceTo(_camGoalTarget) < 0.05
        ) {
          cameraTransitionActive = false;
        }
      } else if (currentSettings.cameraPreset === 'third') {
        camera.position.x += dx;
        camera.position.z += dz;
        controls.target.x += dx;
        controls.target.z += dz;

        if (!userDragging) {
          const px = localPose.worldX;
          const pz = localPose.worldZ;
          const gy = groundHeightAt(px, pz);

          _followOffset.set(px, gy + 1.62 + localPose.jumpHeight * 0.45, pz);
          controls.target.lerp(_followOffset, 1 - Math.exp(-7.5 * dt));

          if (poseFresh && now - lastPoseArrivedAt < 280) {
            const yawDeadzone = 0.34;
            const pitchDeadzone = 0.38;

            const yawTurn =
              Math.abs(loco.headTurnYaw) > yawDeadzone
                ? loco.headTurnYaw - Math.sign(loco.headTurnYaw) * yawDeadzone
                : 0;
            const pitchTurn =
              Math.abs(loco.headTurnPitch) > pitchDeadzone
                ? loco.headTurnPitch - Math.sign(loco.headTurnPitch) * pitchDeadzone
                : 0;

            if (yawTurn !== 0 || pitchTurn !== 0) {
              _camOffset.subVectors(camera.position, controls.target);
              _camSpherical.setFromVector3(_camOffset);

              _camSpherical.theta -= yawTurn * 2.05 * dt;
              _camSpherical.phi = THREE.MathUtils.clamp(
                _camSpherical.phi - pitchTurn * 1.05 * dt,
                0.38,
                Math.PI * 0.56,
              );

              _camOffset.setFromSpherical(_camSpherical);
              camera.position.copy(controls.target).add(_camOffset);
            }
          }
        }

        camera.getWorldDirection(_moveForward);
        _moveForward.y = 0;
        if (_moveForward.lengthSq() > 0.0001) {
          const camYaw = Math.atan2(_moveForward.x, _moveForward.z);
          const diff = Math.atan2(
            Math.sin(camYaw - localPose.facingYaw),
            Math.cos(camYaw - localPose.facingYaw),
          );
          localPose.facingYaw += diff * (1 - Math.exp(-12 * dt));
        }
      } else if (currentSettings.cameraPreset === 'mirror') {
        camera.position.x += dx;
        camera.position.z += dz;
        controls.target.x += dx;
        controls.target.z += dz;
      }

      controls.update();
    }

    // 4. Local avatar 1-to-1 pose + hands + manual free-hand fallback
    // Run One-Euro + inverse-basis pose math ONLY when a new MediaPipe frame arrived (eliminates duplicate filtering & jitter!)
    if (poseFresh && latestLandmarks) {
      if (poseDirty) {
        mapPoseLandmarksToAvatar(
          latestLandmarks,
          handsFresh ? latestHands : null,
          currentSettings.mirror,
          currentSettings.cameraPreset,
          currentSettings.movementScale,
          latestPoseDt,
          localPose,
        );
        poseDirty = false;
        handsDirty = false;
      }
    } else if (handsFresh && latestHands) {
      if (handsDirty) {
        mapHandsOnlyToAvatar(
          latestHands,
          currentSettings.mirror,
          currentSettings.cameraPreset,
          currentSettings.movementScale,
          latestHandsDt,
          localPose,
        );
        handsDirty = false;
      }
    } else {
      applyDemoPose(currentSettings.demoPose, elapsed, localPose);
      if (manualHandOffset.active) {
        const handSlot =
          currentSettings.cameraPreset === 'third' ? localPose.leftHandPos : localPose.rightHandPos;
        handSlot.x = manualHandOffset.x;
        handSlot.y = manualHandOffset.y;
        handSlot.z = manualHandOffset.z;
      }
    }

    localRig.applyPose(localPose, dt, elapsed);

    // Update interactive props & tools on the island (zero heap allocations)
    localRig.getHandWorldPositions(_handWorldL, _handWorldR);
    _playerWorldPos.set(
      localPose.worldX,
      groundHeightAt(localPose.worldX, localPose.worldZ) + localPose.jumpHeight,
      localPose.worldZ,
    );
    props.update(
      elapsed,
      dt,
      _playerWorldPos,
      _handPositions,
      localPose.equippedTool ?? null,
      isJoined && !activeTagState.active && localPose.worldX < 22,
    );

    if (isJoined) {
      callbacks.onLocalPoseTick(localPose);
    }

    // 5. Remote multiplayer avatars
    remotePlayers.forEach((entry) => {
      entry.rig.applyPose(entry.pose, dt, elapsed);
    });

    // Pace dynamic shadow-map rasterization to every 3rd frame (~20Hz) while on the island
    frameCount = (frameCount + 1) % 3;
    if (!isSoftwareGl && frameCount === 0 && !inTagZone) {
      renderer.shadowMap.needsUpdate = true;
    }

    renderer.render(scene, camera);

    if (isSoftwareGl) {
      afterDraw(tick);
    } else {
      frameId = requestAnimationFrame(tick);
    }
  }

  tick();

  return {
    setSettings: (next: SceneSettings) => {
      const moodChanged = next.mood !== currentSettings.mood;
      const presetChanged = next.cameraPreset !== currentSettings.cameraPreset;
      currentSettings = { ...next };
      if (moodChanged) {
        activeMood = next.mood;
        sky.applyMood(next.mood, renderer, scene);
      }
      if (presetChanged && isJoined) {
        computeCameraGoal(next.cameraPreset);
        cameraTransitionActive = true;
      }
    },
    setJoined: (joined: boolean, name: string, color: string) => {
      isJoined = joined;
      localRig.setProfile(name, color);
      if (joined) {
        computeCameraGoal(currentSettings.cameraPreset);
        cameraTransitionActive = true;
      }
    },
    setLocalProfile: (name: string, color: string) => {
      localRig.setProfile(name, color);
    },
    setLocalLandmarks: (landmarks: NormalizedLandmark[] | null) => {
      if (!landmarks) {
        // Keep a 650ms grace window in tick() so a 1-frame MediaPipe miss never snaps hands back
        return;
      }
      const nowMs = performance.now();
      const poseDt = lastPoseArrivedAt > 0 ? Math.min(0.12, Math.max(0.01, (nowMs - lastPoseArrivedAt) / 1000)) : 0.033;
      lastPoseArrivedAt = nowMs;
      latestPoseDt = poseDt;
      latestLandmarks = landmarks;
      poseDirty = true;
      const res = locomotion.onNewPoseFrame(landmarks, poseDt, currentSettings.mirror);
      if (res.jumpTriggered) {
        pendingJumpTrigger = true;
      }
    },
    setLocalHands: (hands: TrackedHandFrame[] | null) => {
      if (hands && hands.length > 0) {
        const nowMs = performance.now();
        latestHandsDt = lastHandsArrivedAt > 0 ? Math.min(0.2, Math.max(0.016, (nowMs - lastHandsArrivedAt) / 1000)) : 0.08;
        lastHandsArrivedAt = nowMs;
        latestHands = hands;
        handsDirty = true;
        if (latestLandmarks) poseDirty = true;
      } else {
        latestHands = null;
      }
    },
    syncPlayers: (newSelfId: string | null, players: PlayerState[], tagState?: TagGameState) => {
      selfId = newSelfId;
      if (tagState) activeTagState = { ...tagState };
      const keepIds = new Set<string>();

      players.forEach((p) => {
        if (selfId && p.id === selfId) {
          if (!hasAdoptedSpawn) {
            localPose = { ...p.pose };
            hasAdoptedSpawn = true;
            if (isJoined) {
              computeCameraGoal(currentSettings.cameraPreset);
              cameraTransitionActive = true;
            }
          }
          localRig.setProfile(p.name, p.color);
          localRig.applyPose(localPose, 0.016, 0, true);
          return;
        }
        keepIds.add(p.id);
        const existing = remotePlayers.get(p.id);
        if (existing) {
          existing.rig.setProfile(p.name, p.color);
          existing.pose = p.pose;
        } else {
          const rig = createPlayerAvatarRig(p.name, p.color, materials, false);
          playersGroup.add(rig.root);
          rig.applyPose(p.pose, 0.016, 0, true);
          remotePlayers.set(p.id, { rig, pose: p.pose });
        }
      });

      Array.from(remotePlayers.keys()).forEach((id) => {
        if (!keepIds.has(id)) removeRemoteEntry(id);
      });
      applyTaggerVisuals();
    },
    upsertPlayer: (player: PlayerState, isSelf: boolean) => {
      if (isSelf || (selfId && player.id === selfId)) {
        localRig.setProfile(player.name, player.color);
        return;
      }
      const existing = remotePlayers.get(player.id);
      if (existing) {
        existing.rig.setProfile(player.name, player.color);
        existing.pose = player.pose;
        return;
      }
      const rig = createPlayerAvatarRig(player.name, player.color, materials, false);
      playersGroup.add(rig.root);
      rig.applyPose(player.pose, 0.016, 0, true);
      remotePlayers.set(player.id, { rig, pose: player.pose });
      applyTaggerVisuals();
    },
    removePlayer: (playerId: string) => {
      removeRemoteEntry(playerId);
    },
    updateRemotePose: (playerId: string, pose: AvatarPoseData) => {
      if (selfId && playerId === selfId) return;
      const entry = remotePlayers.get(playerId);
      if (entry) {
        entry.pose = pose;
      }
    },
    showPlayerChat: (playerId: string, text: string) => {
      if (selfId && playerId === selfId) {
        localRig.showChatBubble(text);
        return;
      }
      const entry = remotePlayers.get(playerId);
      if (entry) {
        entry.rig.showChatBubble(text);
      }
    },
    triggerPlayerEmote: (playerId: string, emote: 'wave' | 'spark' | 'hop') => {
      if (selfId && playerId === selfId) {
        localRig.triggerEmote(emote);
        return;
      }
      const entry = remotePlayers.get(playerId);
      if (entry) {
        entry.rig.triggerEmote(emote);
      }
    },
    triggerLocalEmote: (emote: 'wave' | 'spark' | 'hop') => {
      localRig.triggerEmote(emote);
    },
    setTagState: (tagState, teleports) => {
      const wasActive = activeTagState.active;
      const prevTagger = activeTagState.taggerId;
      activeTagState = { ...tagState };
      applyTaggerVisuals();

      if (!wasActive && tagState.active) {
        playTagAlertSound();
      } else if (tagState.active && prevTagger !== tagState.taggerId) {
        playTagAlertSound();
      }

      if (teleports && teleports.length > 0) {
        teleports.forEach((tp) => {
          if ((selfId && tp.playerId === selfId) || (!selfId && tp.playerId === 'local')) {
            localPose.worldX = tp.worldX;
            localPose.worldZ = tp.worldZ;
            localPose.facingYaw = tp.facingYaw;
            localPose.jumpHeight = 0;
            localRig.applyPose(localPose, 0.016, 0, true);
            computeCameraGoal(currentSettings.cameraPreset);
            camera.position.copy(_camGoalPos);
            controls.target.copy(_camGoalTarget);
            controls.update();
            cameraTransitionActive = false;
          } else {
            const entry = remotePlayers.get(tp.playerId);
            if (entry) {
              entry.pose.worldX = tp.worldX;
              entry.pose.worldZ = tp.worldZ;
              entry.pose.facingYaw = tp.facingYaw;
              entry.pose.jumpHeight = 0;
              entry.rig.applyPose(entry.pose, 0.016, 0, true);
            }
          }
        });
      }
    },
    equipTool: (tool) => {
      setEquippedTool(tool);
    },
    useEquippedTool: () => {
      if (!localPose.equippedTool) return;
      localRig.getHandWorldPositions(_handWorldL, _handWorldR);
      fireToolEffect(localPose.equippedTool, _handWorldR, true);
    },
    triggerRemoteToolUse: (playerId, tool) => {
      const entry = remotePlayers.get(playerId);
      if (!entry) return;
      entry.rig.getHandWorldPositions(_handWorldL, _handWorldR);
      fireToolEffect(tool, _handWorldR, false);
    },
    applyCameraPreset: (preset: CameraPreset) => {
      currentSettings.cameraPreset = preset;
      computeCameraGoal(preset);
      cameraTransitionActive = true;
    },
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', onResize);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('click', onCanvasClick);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

      remotePlayers.forEach((entry) => {
        playersGroup.remove(entry.rig.root);
        entry.rig.dispose();
      });
      remotePlayers.clear();

      localRig.dispose();
      props.dispose();
      tagArena.dispose();
      island.dispose();
      sky.dispose();
      materials.dispose();
      textures.dispose();
      envTex.dispose();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === mount) {
        mount.removeChild(renderer.domElement);
      }
    },
  };
}
