import * as THREE from 'three';
import { OneEuroFilter, QuatEuroFilter, Vec3EuroFilter } from './oneEuro';
import type {
  AvatarPoseData,
  CameraPreset,
  DemoPose,
  NormalizedLandmark,
  TrackedHandFrame,
} from '../types/scene';

// Pre-allocated math helpers — zero GC inside animation loop
const _vNose = new THREE.Vector3();
const _vEarL = new THREE.Vector3();
const _vEarR = new THREE.Vector3();
const _vEyeL = new THREE.Vector3();
const _vEyeR = new THREE.Vector3();
const _vShoulderL = new THREE.Vector3();
const _vShoulderR = new THREE.Vector3();
const _vShoulderMid = new THREE.Vector3();
const _vElbow = new THREE.Vector3();
const _vWrist = new THREE.Vector3();
const _vIndex = new THREE.Vector3();
const _vPinky = new THREE.Vector3();
const _vThumb = new THREE.Vector3();

const _axisX = new THREE.Vector3();
const _axisY = new THREE.Vector3();
const _axisZ = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

const _handPosL = new THREE.Vector3();
const _handPosR = new THREE.Vector3();
const _handQuatL = new THREE.Quaternion();
const _handQuatR = new THREE.Quaternion();
const _headPos = new THREE.Vector3();
const _headQuat = new THREE.Quaternion();

const _fA = new THREE.Vector3();
const _fB = new THREE.Vector3();

// Per-channel adaptive One-Euro smoothing filters (eliminates jitter while staying snappy)
const headPosFilter = new Vec3EuroFilter(2.2, 0.09);
const headQuatFilter = new QuatEuroFilter(2.4, 0.1);
const leftHandPosFilter = new Vec3EuroFilter(2.9, 0.22);
const leftHandQuatFilter = new QuatEuroFilter(3.0, 0.18);
const rightHandPosFilter = new Vec3EuroFilter(2.9, 0.22);
const rightHandQuatFilter = new QuatEuroFilter(3.0, 0.18);

const leftFingerFilters = [
  new OneEuroFilter(3.2, 0.14),
  new OneEuroFilter(3.2, 0.14),
  new OneEuroFilter(3.2, 0.14),
  new OneEuroFilter(3.2, 0.14),
  new OneEuroFilter(3.2, 0.14),
];
const rightFingerFilters = [
  new OneEuroFilter(3.2, 0.14),
  new OneEuroFilter(3.2, 0.14),
  new OneEuroFilter(3.2, 0.14),
  new OneEuroFilter(3.2, 0.14),
  new OneEuroFilter(3.2, 0.14),
];

export function resetPoseFilters(): void {
  headPosFilter.reset();
  headQuatFilter.reset();
  leftHandPosFilter.reset();
  leftHandQuatFilter.reset();
  rightHandPosFilter.reset();
  rightHandQuatFilter.reset();
  for (let i = 0; i < 5; i++) {
    leftFingerFilters[i].reset();
    rightFingerFilters[i].reset();
  }
}

/**
 * Convert a normalized MediaPipe pose landmark into avatar-local coords.
 * Respects camera perspective:
 * - In 'mirror' front view (+Z looking -Z), screen-right is +X, screen-left is -X.
 * - In 'third' behind view (-Z looking +Z), screen-right is -X, screen-left is +X.
 */
function landmarkToVec(
  lm: NormalizedLandmark,
  xSign: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const x = (lm.x - 0.5) * xSign;
  const y = 0.5 - lm.y;
  const z = -lm.z;
  return out.set(x, y, z);
}

/** Clamp hand position relative to chest center (0, 1.35, 0) so overhead/wide reaches aren't crushed. */
function clampHandOffset(v: THREE.Vector3, maxRadius: number): void {
  const dx = v.x;
  const dy = v.y - 1.35;
  const dz = v.z;
  const len = Math.hypot(dx, dy, dz);
  if (len > maxRadius) {
    const s = maxRadius / len;
    v.x = dx * s;
    v.y = 1.35 + dy * s;
    v.z = dz * s;
  }
  v.x = THREE.MathUtils.clamp(v.x, -2.55, 2.55);
  v.y = THREE.MathUtils.clamp(v.y, 0.18, 3.35);
  v.z = THREE.MathUtils.clamp(v.z, -1.65, 2.25);
}

/** Compute individual finger openness [0=fist, 1=open] from 3 consecutive hand landmarks. */
function computeFingerOpenness(
  a: NormalizedLandmark,
  b: NormalizedLandmark,
  c: NormalizedLandmark,
  wrist: NormalizedLandmark,
  isThumb: boolean,
): number {
  _fA.set(b.x - a.x, b.y - a.y, (b.z - a.z) * 0.7);
  _fB.set(c.x - b.x, c.y - b.y, (c.z - b.z) * 0.7);
  const la = _fA.length();
  const lb = _fB.length();
  if (la < 1e-4 || lb < 1e-4) return 0.7;
  const dot = (_fA.x * _fB.x + _fA.y * _fB.y + _fA.z * _fB.z) / (la * lb);
  const angleScore = THREE.MathUtils.clamp((dot + 0.35) / 1.25, 0, 1);

  if (isThumb) {
    return angleScore;
  }

  const dTip = Math.hypot(c.x - wrist.x, c.y - wrist.y);
  const dPip = Math.hypot(b.x - wrist.x, b.y - wrist.y);
  const extScore = THREE.MathUtils.clamp((dTip / Math.max(dPip, 1e-4) - 0.86) / 0.52, 0, 1);

  return THREE.MathUtils.clamp(angleScore * 0.55 + extScore * 0.45, 0, 1);
}

/** Extract all 5 individual finger openness values [thumb, index, middle, ring, pinky]. */
export function extractHandFingers(
  handLandmarks: NormalizedLandmark[],
  out: [number, number, number, number, number],
): boolean {
  if (!handLandmarks || handLandmarks.length < 21) return false;
  const w = handLandmarks[0];
  out[0] = computeFingerOpenness(handLandmarks[1], handLandmarks[2], handLandmarks[4], w, true);
  out[1] = computeFingerOpenness(handLandmarks[5], handLandmarks[6], handLandmarks[8], w, false);
  out[2] = computeFingerOpenness(handLandmarks[9], handLandmarks[10], handLandmarks[12], w, false);
  out[3] = computeFingerOpenness(handLandmarks[13], handLandmarks[14], handLandmarks[16], w, false);
  out[4] = computeFingerOpenness(handLandmarks[17], handLandmarks[18], handLandmarks[20], w, false);
  return true;
}

/**
 * Compute 3D hand orientation from wrist, index MCP, pinky MCP, and optional elbow
 * so the floating hand tilts, rolls, and aims 1-to-1 with the user.
 */
function computeHandQuaternion(
  wrist: THREE.Vector3,
  elbow: THREE.Vector3 | null,
  indexLm: THREE.Vector3,
  pinkyLm: THREE.Vector3,
  side: 'left' | 'right',
  outQuat: THREE.Quaternion,
): void {
  _axisY.subVectors(indexLm, wrist).add(pinkyLm).sub(wrist);
  if (_axisY.lengthSq() < 0.0004 && elbow) {
    _axisY.subVectors(wrist, elbow);
  }
  if (_axisY.lengthSq() < 0.0001) {
    outQuat.identity();
    return;
  }
  _axisY.normalize();

  const across =
    side === 'left'
      ? _axisX.subVectors(pinkyLm, indexLm)
      : _axisX.subVectors(indexLm, pinkyLm);
  if (across.lengthSq() < 0.0002) {
    across.set(side === 'left' ? -1 : 1, 0, 0);
  }
  _axisZ.crossVectors(across, _axisY);
  if (_axisZ.lengthSq() < 0.0002) {
    _axisZ.set(0, 0, 1);
  } else {
    _axisZ.normalize();
  }
  _axisX.crossVectors(_axisY, _axisZ).normalize();

  _mat4.makeBasis(_axisX, _axisY, _axisZ);
  outQuat.setFromRotationMatrix(_mat4);
}

/**
 * Maps all 33 MediaPipe Pose landmarks + optional 21-point MediaPipe Hands landmarks
 * into a silky One-Euro-filtered 1-to-1 Floating Head + Two Articulated Floating Hands pose.
 */
export function mapPoseLandmarksToAvatar(
  landmarks: NormalizedLandmark[],
  hands: TrackedHandFrame[] | null,
  mirror: boolean,
  cameraPreset: CameraPreset,
  movementScale: number,
  dt: number,
  target: AvatarPoseData,
): boolean {
  if (!landmarks || landmarks.length < 23) return false;

  const nose = landmarks[0];
  const eyeL = landmarks[2];
  const eyeR = landmarks[5];
  const earL = landmarks[7];
  const earR = landmarks[8];
  const shoulderL = landmarks[11];
  const shoulderR = landmarks[12];
  const elbowL = landmarks[13];
  const elbowR = landmarks[14];
  const wristL = landmarks[15];
  const wristR = landmarks[16];
  const pinkyL = landmarks[17];
  const pinkyR = landmarks[18];
  const indexL = landmarks[19];
  const indexR = landmarks[20];
  const thumbL = landmarks[21];
  const thumbR = landmarks[22];

  if (!nose || !shoulderL || !shoulderR) return false;

  // In 'mirror' front view (+Z looking -Z), mirrored webcam needs x = 0.5 - lm.x (-1).
  // In 'third'/'overview' behind view (-Z looking +Z), screen-right is -X, so x = lm.x - 0.5 (+1)
  // keeps your right hand on the right side of your screen and moving right-to-right!
  const xSign =
    cameraPreset === 'mirror' ? (mirror ? -1 : 1) : mirror ? 1 : -1;

  landmarkToVec(nose, xSign, _vNose);
  landmarkToVec(shoulderL, xSign, _vShoulderL);
  landmarkToVec(shoulderR, xSign, _vShoulderR);
  _vShoulderMid.addVectors(_vShoulderL, _vShoulderR).multiplyScalar(0.5);

  const rawSpan = Math.hypot(
    _vShoulderL.x - _vShoulderR.x,
    _vShoulderL.y - _vShoulderR.y,
  );
  const normScale =
    THREE.MathUtils.clamp(0.84 / Math.max(rawSpan, 0.11), 1.5, 5.2) * movementScale;

  // --- 1. HEAD POSITION (1-to-1 lean, duck, sway) ---
  _headPos.set(
    THREE.MathUtils.clamp(_vNose.x * 2.1 * movementScale, -1.45, 1.45),
    THREE.MathUtils.clamp(
      1.72 + (_vNose.y - _vShoulderMid.y - 0.19) * normScale * 0.95,
      0.85,
      2.75,
    ),
    THREE.MathUtils.clamp((_vNose.z - _vShoulderMid.z) * normScale * 0.65, -0.85, 0.85),
  );
  headPosFilter.filter(_headPos.x, _headPos.y, _headPos.z, dt, target.headPos);

  // --- 2. HEAD ORIENTATION ---
  const headNoseOk = (nose.visibility ?? 1) > 0.45;
  const headEarsOk = Boolean(
    earL && earR && (earL.visibility ?? 1) > 0.35 && (earR.visibility ?? 1) > 0.35,
  );
  const headEyesOk = Boolean(
    eyeL && eyeR && (eyeL.visibility ?? 1) > 0.45 && (eyeR.visibility ?? 1) > 0.45,
  );

  if (headNoseOk && headEarsOk && headEyesOk) {
    landmarkToVec(earL!, xSign, _vEarL);
    landmarkToVec(earR!, xSign, _vEarR);
    landmarkToVec(eyeL!, xSign, _vEyeL);
    landmarkToVec(eyeR!, xSign, _vEyeR);

    // Ensure +X always runs left-ear-to-right-ear in the chosen coordinate space
    if (xSign < 0) {
      _axisX.subVectors(_vEarL, _vEarR);
    } else {
      _axisX.subVectors(_vEarR, _vEarL);
    }
    if (_axisX.lengthSq() < 0.0001) _axisX.set(1, 0, 0);
    _axisX.normalize();

    const earMidX = (_vEarL.x + _vEarR.x) * 0.5;
    const earMidY = (_vEarL.y + _vEarR.y) * 0.5;
    const earMidZ = (_vEarL.z + _vEarR.z) * 0.5;
    _axisZ.set(
      (_vNose.x - earMidX) * 1.35,
      (_vNose.y - earMidY) * 1.1 + 0.04,
      Math.max(0.11, (_vNose.z - earMidZ) * 1.15),
    );
    _axisZ.normalize();

    _axisY.crossVectors(_axisZ, _axisX).normalize();
    if (_axisY.y < 0) _axisY.negate();
    _axisX.crossVectors(_axisY, _axisZ).normalize();

    _mat4.makeBasis(_axisX, _axisY, _axisZ);
    _headQuat.setFromRotationMatrix(_mat4);
  } else if (headNoseOk && headEyesOk) {
    landmarkToVec(eyeL!, xSign, _vEyeL);
    landmarkToVec(eyeR!, xSign, _vEyeR);
    if (xSign < 0) {
      _axisX.subVectors(_vEyeL, _vEyeR);
    } else {
      _axisX.subVectors(_vEyeR, _vEyeL);
    }
    if (_axisX.lengthSq() < 0.0001) _axisX.set(1, 0, 0);
    _axisX.normalize();

    const eyeMidX = (_vEyeL.x + _vEyeR.x) * 0.5;
    const eyeMidY = (_vEyeL.y + _vEyeR.y) * 0.5;
    const eyeMidZ = (_vEyeL.z + _vEyeR.z) * 0.5;
    _axisZ.set(
      (_vNose.x - eyeMidX) * 1.65,
      (_vNose.y - eyeMidY) * 1.15 + 0.08,
      Math.max(0.12, (_vNose.z - eyeMidZ) * 1.15),
    );
    _axisZ.normalize();

    _axisY.crossVectors(_axisZ, _axisX).normalize();
    if (_axisY.y < 0) _axisY.negate();
    _axisX.crossVectors(_axisY, _axisZ).normalize();

    _mat4.makeBasis(_axisX, _axisY, _axisZ);
    _headQuat.setFromRotationMatrix(_mat4);
  } else {
    _headQuat.identity();
  }
  headQuatFilter.filter(_headQuat.x, _headQuat.y, _headQuat.z, _headQuat.w, dt, target.headQuat);

  // Assign -X hand (avatar.leftHand, resting at -0.52) and +X hand (avatar.rightHand, resting at +0.52)
  // so hands NEVER cross over the torso regardless of mirror or behind camera!
  // In raw MediaPipe Pose: wristL (idx 15) has larger lm.x (~0.75 -> positive when xSign=+1, negative when xSign=-1).
  // wristR (idx 16) has smaller lm.x (~0.25 -> negative when xSign=+1, positive when xSign=-1).
  const sideNegX =
    xSign > 0
      ? { wrist: wristR, elbow: elbowR, index: indexR, pinky: pinkyR, thumb: thumbR }
      : { wrist: wristL, elbow: elbowL, index: indexL, pinky: pinkyL, thumb: thumbL };
  const sidePosX =
    xSign > 0
      ? { wrist: wristL, elbow: elbowL, index: indexL, pinky: pinkyL, thumb: thumbL }
      : { wrist: wristR, elbow: elbowR, index: indexR, pinky: pinkyR, thumb: thumbR };

  // Match optional 21-point MediaPipe Hands detections cleanly by nearest wrist or X half
  let matchedNegHand: NormalizedLandmark[] | null = null;
  let matchedPosHand: NormalizedLandmark[] | null = null;
  if (hands && hands.length > 0) {
    let bestNegDist = 0.36;
    let bestPosDist = 0.36;
    for (let i = 0; i < hands.length; i++) {
      const hLm = hands[i].landmarks;
      if (!hLm || hLm.length < 21) continue;
      const hw = hLm[0];
      const dNeg = sideNegX.wrist
        ? Math.hypot(hw.x - sideNegX.wrist.x, hw.y - sideNegX.wrist.y)
        : 99;
      const dPos = sidePosX.wrist
        ? Math.hypot(hw.x - sidePosX.wrist.x, hw.y - sidePosX.wrist.y)
        : 99;

      if (dNeg < dPos && dNeg < bestNegDist) {
        bestNegDist = dNeg;
        matchedNegHand = hLm;
      } else if (dPos <= dNeg && dPos < bestPosDist) {
        bestPosDist = dPos;
        matchedPosHand = hLm;
      } else if (!matchedNegHand && (hw.x - 0.5) * xSign < 0) {
        matchedNegHand = hLm;
      } else if (!matchedPosHand && (hw.x - 0.5) * xSign >= 0) {
        matchedPosHand = hLm;
      }
    }
  }

  // --- 3. -X HAND (leftHand mesh in avatar.ts, screen-right in Behind / screen-left in Mirror) ---
  // Always prefer Pose wrist for smooth 30Hz body-relative position so 7Hz Hands updates never snap/stutter!
  const hasNegPoseWrist = Boolean(sideNegX.wrist && (sideNegX.wrist.visibility ?? 1) > 0.08);
  const hasNegWrist = hasNegPoseWrist || Boolean(matchedNegHand);
  if (hasNegWrist) {
    const rawWrist = hasNegPoseWrist ? sideNegX.wrist! : matchedNegHand![0];
    landmarkToVec(rawWrist, xSign, _vWrist);
    _handPosL.set(
      (_vWrist.x - _vShoulderMid.x) * normScale + target.headPos.x * 0.3,
      1.32 + (_vWrist.y - _vShoulderMid.y) * normScale,
      0.32 + (_vWrist.z - _vShoulderMid.z) * normScale * 0.75,
    );
    clampHandOffset(_handPosL, 3.0);
    leftHandPosFilter.filter(_handPosL.x, _handPosL.y, _handPosL.z, dt, target.leftHandPos);

    if (matchedNegHand) {
      landmarkToVec(matchedNegHand[0], xSign, _vWrist);
      landmarkToVec(matchedNegHand[5], xSign, _vIndex);
      landmarkToVec(matchedNegHand[17], xSign, _vPinky);
      if (sideNegX.elbow) landmarkToVec(sideNegX.elbow, xSign, _vElbow);
      computeHandQuaternion(
        _vWrist,
        sideNegX.elbow ? _vElbow : null,
        _vIndex,
        _vPinky,
        'left',
        _handQuatL,
      );
      leftHandQuatFilter.filter(
        _handQuatL.x,
        _handQuatL.y,
        _handQuatL.z,
        _handQuatL.w,
        dt,
        target.leftHandQuat,
      );

      extractHandFingers(matchedNegHand, target.leftFingers);
      let sum = 0;
      for (let i = 0; i < 5; i++) {
        target.leftFingers[i] = leftFingerFilters[i].filter(target.leftFingers[i], dt);
        sum += target.leftFingers[i];
      }
      target.leftFingerOpen = sum * 0.2;
    } else if (sideNegX.elbow && sideNegX.index && sideNegX.pinky) {
      landmarkToVec(sideNegX.elbow, xSign, _vElbow);
      landmarkToVec(sideNegX.index, xSign, _vIndex);
      landmarkToVec(sideNegX.pinky, xSign, _vPinky);
      computeHandQuaternion(_vWrist, _vElbow, _vIndex, _vPinky, 'left', _handQuatL);
      leftHandQuatFilter.filter(
        _handQuatL.x,
        _handQuatL.y,
        _handQuatL.z,
        _handQuatL.w,
        dt,
        target.leftHandQuat,
      );

      if (sideNegX.thumb) {
        landmarkToVec(sideNegX.thumb, xSign, _vThumb);
        const spread = _vThumb.distanceTo(_vIndex) + _vPinky.distanceTo(_vIndex);
        const openVal = THREE.MathUtils.clamp((spread - 0.04) / 0.14, 0.15, 1.0);
        target.leftFingerOpen = openVal;
        for (let i = 0; i < 5; i++) {
          target.leftFingers[i] = leftFingerFilters[i].filter(openVal, dt);
        }
      }
    }
  }

  // --- 4. +X HAND (rightHand mesh in avatar.ts, screen-left in Behind / screen-right in Mirror) ---
  const hasPosPoseWrist = Boolean(sidePosX.wrist && (sidePosX.wrist.visibility ?? 1) > 0.08);
  const hasPosWrist = hasPosPoseWrist || Boolean(matchedPosHand);
  if (hasPosWrist) {
    const rawWrist = hasPosPoseWrist ? sidePosX.wrist! : matchedPosHand![0];
    landmarkToVec(rawWrist, xSign, _vWrist);
    _handPosR.set(
      (_vWrist.x - _vShoulderMid.x) * normScale + target.headPos.x * 0.3,
      1.32 + (_vWrist.y - _vShoulderMid.y) * normScale,
      0.32 + (_vWrist.z - _vShoulderMid.z) * normScale * 0.75,
    );
    clampHandOffset(_handPosR, 3.0);
    rightHandPosFilter.filter(_handPosR.x, _handPosR.y, _handPosR.z, dt, target.rightHandPos);

    if (matchedPosHand) {
      landmarkToVec(matchedPosHand[0], xSign, _vWrist);
      landmarkToVec(matchedPosHand[5], xSign, _vIndex);
      landmarkToVec(matchedPosHand[17], xSign, _vPinky);
      if (sidePosX.elbow) landmarkToVec(sidePosX.elbow, xSign, _vElbow);
      computeHandQuaternion(
        _vWrist,
        sidePosX.elbow ? _vElbow : null,
        _vIndex,
        _vPinky,
        'right',
        _handQuatR,
      );
      rightHandQuatFilter.filter(
        _handQuatR.x,
        _handQuatR.y,
        _handQuatR.z,
        _handQuatR.w,
        dt,
        target.rightHandQuat,
      );

      extractHandFingers(matchedPosHand, target.rightFingers);
      let sum = 0;
      for (let i = 0; i < 5; i++) {
        target.rightFingers[i] = rightFingerFilters[i].filter(target.rightFingers[i], dt);
        sum += target.rightFingers[i];
      }
      target.rightFingerOpen = sum * 0.2;
    } else if (sidePosX.elbow && sidePosX.index && sidePosX.pinky) {
      landmarkToVec(sidePosX.elbow, xSign, _vElbow);
      landmarkToVec(sidePosX.index, xSign, _vIndex);
      landmarkToVec(sidePosX.pinky, xSign, _vPinky);
      computeHandQuaternion(_vWrist, _vElbow, _vIndex, _vPinky, 'right', _handQuatR);
      rightHandQuatFilter.filter(
        _handQuatR.x,
        _handQuatR.y,
        _handQuatR.z,
        _handQuatR.w,
        dt,
        target.rightHandQuat,
      );

      if (sidePosX.thumb) {
        landmarkToVec(sidePosX.thumb, xSign, _vThumb);
        const spread = _vThumb.distanceTo(_vIndex) + _vPinky.distanceTo(_vIndex);
        const openVal = THREE.MathUtils.clamp((spread - 0.04) / 0.14, 0.15, 1.0);
        target.rightFingerOpen = openVal;
        for (let i = 0; i < 5; i++) {
          target.rightFingers[i] = rightFingerFilters[i].filter(openVal, dt);
        }
      }
    }
  }

  return true;
}

/**
 * Standalone MediaPipe Hands fallback when user is too close to the camera for full-body Pose.
 * Lets users move their hands and all 5 fingers freely in 3D space!
 */
export function mapHandsOnlyToAvatar(
  hands: TrackedHandFrame[],
  mirror: boolean,
  cameraPreset: CameraPreset,
  movementScale: number,
  dt: number,
  target: AvatarPoseData,
): void {
  const xSign =
    cameraPreset === 'mirror' ? (mirror ? -1 : 1) : mirror ? 1 : -1;

  for (let i = 0; i < hands.length; i++) {
    const hLm = hands[i].landmarks;
    if (!hLm || hLm.length < 21) continue;
    landmarkToVec(hLm[0], xSign, _vWrist);
    landmarkToVec(hLm[5], xSign, _vIndex);
    landmarkToVec(hLm[17], xSign, _vPinky);

    const isNegSide = _vWrist.x < 0;
    const scale = 2.6 * movementScale;
    const px = _vWrist.x * scale;
    const py = 1.42 + _vWrist.y * scale;
    const pz = 0.55 + _vWrist.z * scale * 0.8;

    if (isNegSide) {
      _handPosL.set(px, py, pz);
      clampHandOffset(_handPosL, 3.0);
      leftHandPosFilter.filter(_handPosL.x, _handPosL.y, _handPosL.z, dt, target.leftHandPos);
      computeHandQuaternion(_vWrist, null, _vIndex, _vPinky, 'left', _handQuatL);
      leftHandQuatFilter.filter(
        _handQuatL.x,
        _handQuatL.y,
        _handQuatL.z,
        _handQuatL.w,
        dt,
        target.leftHandQuat,
      );
      extractHandFingers(hLm, target.leftFingers);
      let sum = 0;
      for (let f = 0; f < 5; f++) {
        target.leftFingers[f] = leftFingerFilters[f].filter(target.leftFingers[f], dt);
        sum += target.leftFingers[f];
      }
      target.leftFingerOpen = sum * 0.2;
    } else {
      _handPosR.set(px, py, pz);
      clampHandOffset(_handPosR, 3.0);
      rightHandPosFilter.filter(_handPosR.x, _handPosR.y, _handPosR.z, dt, target.rightHandPos);
      computeHandQuaternion(_vWrist, null, _vIndex, _vPinky, 'right', _handQuatR);
      rightHandQuatFilter.filter(
        _handQuatR.x,
        _handQuatR.y,
        _handQuatR.z,
        _handQuatR.w,
        dt,
        target.rightHandQuat,
      );
      extractHandFingers(hLm, target.rightFingers);
      let sum = 0;
      for (let f = 0; f < 5; f++) {
        target.rightFingers[f] = rightFingerFilters[f].filter(target.rightFingers[f], dt);
        sum += target.rightFingers[f];
      }
      target.rightFingerOpen = sum * 0.2;
    }
  }
}

/**
 * Generates expressive animated poses when camera tracking is off
 * so the floating head and hands feel alive on the island.
 */
export function applyDemoPose(
  demo: DemoPose,
  elapsed: number,
  target: AvatarPoseData,
): void {
  const breath = Math.sin(elapsed * 1.9);
  const sway = Math.sin(elapsed * 0.85);

  target.headPos.x = sway * 0.05;
  target.headPos.y = 1.72 + breath * 0.045;
  target.headPos.z = Math.cos(elapsed * 0.9) * 0.03;

  _euler.set(breath * 0.06, sway * 0.18, Math.sin(elapsed * 0.65) * 0.05);
  _quat.setFromEuler(_euler);
  target.headQuat.x = _quat.x;
  target.headQuat.y = _quat.y;
  target.headQuat.z = _quat.z;
  target.headQuat.w = _quat.w;

  if (demo === 'wave') {
    target.leftHandPos.x = -0.54;
    target.leftHandPos.y = 1.15 + breath * 0.04;
    target.leftHandPos.z = 0.24;
    _euler.set(-0.25, 0.2, 0.18);
    _quat.setFromEuler(_euler);
    target.leftHandQuat.x = _quat.x;
    target.leftHandQuat.y = _quat.y;
    target.leftHandQuat.z = _quat.z;
    target.leftHandQuat.w = _quat.w;
    target.leftFingerOpen = 0.82;
    target.leftFingers[0] = 0.85;
    target.leftFingers[1] = 0.82;
    target.leftFingers[2] = 0.82;
    target.leftFingers[3] = 0.8;
    target.leftFingers[4] = 0.78;

    const waveAngle = Math.sin(elapsed * 6.5) * 0.42;
    target.rightHandPos.x = 0.72 + waveAngle * 0.16;
    target.rightHandPos.y = 1.88 + Math.cos(elapsed * 6.5) * 0.06;
    target.rightHandPos.z = 0.32;
    _euler.set(-0.08, -0.1, -0.2 + waveAngle);
    _quat.setFromEuler(_euler);
    target.rightHandQuat.x = _quat.x;
    target.rightHandQuat.y = _quat.y;
    target.rightHandQuat.z = _quat.z;
    target.rightHandQuat.w = _quat.w;
    target.rightFingerOpen = 0.96;
    for (let i = 0; i < 5; i++) target.rightFingers[i] = 0.96;
  } else if (demo === 'reach') {
    const bob = Math.sin(elapsed * 2.1) * 0.08;
    target.leftHandPos.x = -0.62;
    target.leftHandPos.y = 1.38 + bob;
    target.leftHandPos.z = 0.68;
    _euler.set(Math.PI * 0.35, 0.18, 0.08);
    _quat.setFromEuler(_euler);
    target.leftHandQuat.x = _quat.x;
    target.leftHandQuat.y = _quat.y;
    target.leftHandQuat.z = _quat.z;
    target.leftHandQuat.w = _quat.w;
    target.leftFingerOpen = 0.92;
    for (let i = 0; i < 5; i++) target.leftFingers[i] = 0.92;

    target.rightHandPos.x = 0.62;
    target.rightHandPos.y = 1.38 - bob;
    target.rightHandPos.z = 0.68;
    _euler.set(Math.PI * 0.35, -0.18, -0.08);
    _quat.setFromEuler(_euler);
    target.rightHandQuat.x = _quat.x;
    target.rightHandQuat.y = _quat.y;
    target.rightHandQuat.z = _quat.z;
    target.rightHandQuat.w = _quat.w;
    target.rightFingerOpen = 0.92;
    for (let i = 0; i < 5; i++) target.rightFingers[i] = 0.92;
  } else if (demo === 'cheer') {
    const pump = Math.sin(elapsed * 5.2) * 0.18;
    target.headPos.y = 1.82 + Math.abs(pump) * 0.25;
    target.leftHandPos.x = -0.78;
    target.leftHandPos.y = 2.15 + pump;
    target.leftHandPos.z = 0.2;
    _euler.set(-0.2, 0.25, 0.25);
    _quat.setFromEuler(_euler);
    target.leftHandQuat.x = _quat.x;
    target.leftHandQuat.y = _quat.y;
    target.leftHandQuat.z = _quat.z;
    target.leftHandQuat.w = _quat.w;
    target.leftFingerOpen = 0.2;
    for (let i = 0; i < 5; i++) target.leftFingers[i] = 0.14;

    target.rightHandPos.x = 0.78;
    target.rightHandPos.y = 2.15 - pump;
    target.rightHandPos.z = 0.2;
    _euler.set(-0.2, -0.25, -0.25);
    _quat.setFromEuler(_euler);
    target.rightHandQuat.x = _quat.x;
    target.rightHandQuat.y = _quat.y;
    target.rightHandQuat.z = _quat.z;
    target.rightHandQuat.w = _quat.w;
    target.rightFingerOpen = 0.2;
    for (let i = 0; i < 5; i++) target.rightFingers[i] = 0.14;
  } else {
    target.leftHandPos.x = -0.56 + sway * 0.04;
    target.leftHandPos.y = 1.15 - breath * 0.05;
    target.leftHandPos.z = 0.26 + Math.sin(elapsed * 1.3) * 0.04;
    _euler.set(0.32, 0.22, 0.16);
    _quat.setFromEuler(_euler);
    target.leftHandQuat.x = _quat.x;
    target.leftHandQuat.y = _quat.y;
    target.leftHandQuat.z = _quat.z;
    target.leftHandQuat.w = _quat.w;
    target.leftFingerOpen = 0.78;
    target.leftFingers[0] = 0.86;
    target.leftFingers[1] = 0.82;
    target.leftFingers[2] = 0.76;
    target.leftFingers[3] = 0.72;
    target.leftFingers[4] = 0.68;

    target.rightHandPos.x = 0.56 + sway * 0.04;
    target.rightHandPos.y = 1.15 + breath * 0.05;
    target.rightHandPos.z = 0.26 - Math.sin(elapsed * 1.3) * 0.04;
    _euler.set(0.32, -0.22, -0.16);
    _quat.setFromEuler(_euler);
    target.rightHandQuat.x = _quat.x;
    target.rightHandQuat.y = _quat.y;
    target.rightHandQuat.z = _quat.z;
    target.rightHandQuat.w = _quat.w;
    target.rightFingerOpen = 0.78;
    target.rightFingers[0] = 0.86;
    target.rightFingers[1] = 0.82;
    target.rightFingers[2] = 0.76;
    target.rightFingers[3] = 0.72;
    target.rightFingers[4] = 0.68;
  }
}
