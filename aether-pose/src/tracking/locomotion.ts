import type { NormalizedLandmark } from '../types/scene';

export interface LocomotionOutput {
  /** Forward walking/running speed (strictly 0 unless actively swinging BOTH arms in opposite directions). */
  walkSpeed: number;
  /** True on the exact pose frame the user launches into a physical jump. */
  jumpTriggered: boolean;
  /** Clean scale-invariant head turn yaw (-1 = turned left, 0 = straight, +1 = turned right). */
  headTurnYaw: number;
  /** Clean scale-invariant head tilt pitch (-1 = tilted up, 0 = level, +1 = tilted down). */
  headTurnPitch: number;
}

/**
 * Rock-solid real-body locomotion & head-turn controller.
 * Runs strictly on ACTUAL NEW MediaPipe pose frames (never 60fps duplicates)
 * so sensor jitter cannot cause phantom walking or uncontrollable camera spin.
 *
 * - Walk/Run: Requires real OPPOSING vertical displacement of BOTH visible wrists
 *   between successive MediaPipe frames. Stops INSTANTLY when arms pause, and
 *   never triggers when reaching/waving one hand freely.
 * - Jump: Tracks adaptive resting body height and fires on upward launch.
 * - Head Turn: Uses high-confidence eyes + ears + Z depth with auto-calibrated rest offset
 *   and deadzone so looking straight ahead stays 100% still.
 */
export class BodyLocomotionDetector {
  private prevWristLY = 0;
  private prevWristRY = 0;
  private hasWristPrev = false;

  // Running detection state — requires sustained alternating opposite-arm swings
  private activeStrokeScore = 0;
  private timeSinceLastStroke = 99;
  private lastStrokeDir = 0; // +1 = L up / R down, -1 = L down / R up
  private smoothSpeed = 0;

  // Jump detection state
  private bodyBaselineY = 0;
  private prevBodyY = 0;
  private hasBodyBaseline = false;
  private jumpCooldown = 0;
  private jumpArmed = true;

  // Head turn smoothing + slow rest baseline calibration (prevents tilted camera drift)
  private smoothHeadYaw = 0;
  private smoothHeadPitch = 0;
  private restYawOffset = 0;
  private restPitchOffset = 0;
  private hasHeadRest = false;

  reset(): void {
    this.hasWristPrev = false;
    this.activeStrokeScore = 0;
    this.timeSinceLastStroke = 99;
    this.lastStrokeDir = 0;
    this.smoothSpeed = 0;
    this.hasBodyBaseline = false;
    this.jumpCooldown = 0;
    this.jumpArmed = true;
    this.smoothHeadYaw = 0;
    this.smoothHeadPitch = 0;
    this.restYawOffset = 0;
    this.restPitchOffset = 0;
    this.hasHeadRest = false;
  }

  /**
   * Call whenever a NEW MediaPipe landmark frame arrives (pass actual seconds since previous pose frame).
   */
  onNewPoseFrame(
    landmarks: NormalizedLandmark[],
    poseDt: number,
    mirror: boolean,
  ): { jumpTriggered: boolean } {
    const dt = Math.max(0.02, Math.min(0.18, poseDt));
    let jumpTriggered = false;

    if (landmarks.length < 23) {
      this.hasWristPrev = false;
      this.activeStrokeScore = 0;
      this.smoothSpeed = 0;
      this.timeSinceLastStroke = 99;
      return { jumpTriggered: false };
    }

    const nose = landmarks[0];
    const eyeL = landmarks[2];
    const eyeR = landmarks[5];
    const earL = landmarks[7];
    const earR = landmarks[8];
    const shL = landmarks[11];
    const shR = landmarks[12];
    const wL = landmarks[15];
    const wR = landmarks[16];
    const hipL = landmarks[23];
    const hipR = landmarks[24];

    // --- 1. STABILIZED HEAD TURN (YAW LEFT/RIGHT & PITCH UP/DOWN) ---
    // Require strong landmark visibility on nose + eyes/ears so occluded ears never spike yaw
    const noseOk = Boolean(nose && (nose.visibility ?? 1) > 0.55);
    const earsOk = Boolean(
      earL && earR && (earL.visibility ?? 1) > 0.35 && (earR.visibility ?? 1) > 0.35,
    );
    const eyesOk = Boolean(
      eyeL && eyeR && (eyeL.visibility ?? 1) > 0.5 && (eyeR.visibility ?? 1) > 0.5,
    );

    if (noseOk && (earsOk || eyesOk)) {
      const nX = mirror ? 1 - nose.x : nose.x;

      let rawYaw = 0;
      let rawPitch = 0;

      if (earsOk && eyesOk) {
        const eLX = mirror ? 1 - earL.x : earL.x;
        const eRX = mirror ? 1 - earR.x : earR.x;
        const iLX = mirror ? 1 - eyeL.x : eyeL.x;
        const iRX = mirror ? 1 - eyeR.x : eyeR.x;

        const earMidX = (eLX + eRX) * 0.5;
        const eyeMidX = (iLX + iRX) * 0.5;
        const earDist = Math.hypot(eRX - eLX, earR.y - earL.y);
        const eyeDist = Math.hypot(iRX - iLX, eyeR.y - eyeL.y);
        // Use 3D/eye-anchored face width so side turns don't shrink denominator to ~0
        const faceWidth = Math.max(0.055, earDist, eyeDist * 1.95);

        const symYaw = ((nX - earMidX) * 0.72 + (nX - eyeMidX) * 0.45) / (faceWidth * 0.48);
        // MediaPipe Pose Z ear difference reliably tracks real head yaw even at larger angles
        const zDiff = mirror ? earR.z - earL.z : earL.z - earR.z;
        const zYaw = zDiff / (faceWidth * 0.85);
        rawYaw = Math.max(-1.25, Math.min(1.25, symYaw * 0.65 + zYaw * 0.35));

        const earMidY = (earL.y + earR.y) * 0.5;
        const eyeMidY = (eyeL.y + eyeR.y) * 0.5;
        rawPitch = ((nose.y - earMidY) * 0.65 + (nose.y - eyeMidY) * 0.35) / faceWidth - 0.14;
        rawPitch = Math.max(-1.0, Math.min(1.0, rawPitch * 1.65));
      } else if (eyesOk) {
        const iLX = mirror ? 1 - eyeL.x : eyeL.x;
        const iRX = mirror ? 1 - eyeR.x : eyeR.x;
        const eyeMidX = (iLX + iRX) * 0.5;
        const eyeMidY = (eyeL.y + eyeR.y) * 0.5;
        const eyeDist = Math.max(0.035, Math.hypot(iRX - iLX, eyeR.y - eyeL.y));
        rawYaw = Math.max(-1.25, Math.min(1.25, (nX - eyeMidX) / (eyeDist * 0.65)));
        rawPitch = Math.max(-1.0, Math.min(1.0, ((nose.y - eyeMidY) / eyeDist - 0.38) * 1.3));
      } else {
        const eLX = mirror ? 1 - earL.x : earL.x;
        const eRX = mirror ? 1 - earR.x : earR.x;
        const earMidX = (eLX + eRX) * 0.5;
        const earMidY = (earL.y + earR.y) * 0.5;
        const earDist = Math.max(0.055, Math.hypot(eRX - eLX, earR.y - earL.y));
        rawYaw = Math.max(-1.25, Math.min(1.25, (nX - earMidX) / (earDist * 0.52)));
        rawPitch = Math.max(-1.0, Math.min(1.0, ((nose.y - earMidY) / earDist - 0.12) * 1.55));
      }

      // Initialize & gently adapt neutral camera angle offset ONLY when head is near rest
      if (!this.hasHeadRest) {
        this.restYawOffset = Math.max(-0.22, Math.min(0.22, rawYaw));
        this.restPitchOffset = Math.max(-0.32, Math.min(0.32, rawPitch));
        this.hasHeadRest = true;
      } else {
        if (Math.abs(rawYaw - this.restYawOffset) < 0.24) {
          this.restYawOffset += (rawYaw - this.restYawOffset) * (1 - Math.exp(-0.55 * dt));
          this.restYawOffset = Math.max(-0.24, Math.min(0.24, this.restYawOffset));
        }
        if (Math.abs(rawPitch - this.restPitchOffset) < 0.28) {
          this.restPitchOffset += (rawPitch - this.restPitchOffset) * (1 - Math.exp(-0.65 * dt));
          this.restPitchOffset = Math.max(-0.34, Math.min(0.34, this.restPitchOffset));
        }
      }

      const relYaw = rawYaw - this.restYawOffset;
      const relPitch = rawPitch - this.restPitchOffset;

      const a = 1 - Math.exp(-12 * dt);
      this.smoothHeadYaw += (relYaw - this.smoothHeadYaw) * a;
      this.smoothHeadPitch += (relPitch - this.smoothHeadPitch) * a;
    } else {
      // Decay smoothly back to 0 when face landmarks lose confidence
      const decay = Math.exp(-10 * dt);
      this.smoothHeadYaw *= decay;
      this.smoothHeadPitch *= decay;
    }

    if (!shL || !shR || (shL.visibility ?? 0) < 0.45 || (shR.visibility ?? 0) < 0.45) {
      this.hasWristPrev = false;
      this.smoothSpeed = 0;
      this.activeStrokeScore = 0;
      this.timeSinceLastStroke = 99;
      return { jumpTriggered: false };
    }

    const shMidY = (shL.y + shR.y) * 0.5;
    const shSpan = Math.max(0.11, Math.hypot(shL.x - shR.x, shL.y - shR.y));

    // --- 2. STRICT OPPOSITE-ARM SWING WALK/RUN DETECTOR ---
    // Must see clear vertical travel of BOTH wrists moving in OPPOSITE directions
    // (filters out camera noise and prevents one-handed reaching/waving from walking!)
    const wristsVisible =
      wL &&
      wR &&
      (wL.visibility ?? 0) > 0.52 &&
      (wR.visibility ?? 0) > 0.52 &&
      wL.y > 0.02 &&
      wL.y < 0.98 &&
      wR.y > 0.02 &&
      wR.y < 0.98;

    if (wristsVisible) {
      const ly = (wL.y - shMidY) / shSpan;
      const ry = (wR.y - shMidY) / shSpan;

      if (this.hasWristPrev) {
        const dL = ly - this.prevWristLY;
        const dR = ry - this.prevWristRY;

        // Per-second vertical speed in shoulder-spans/sec
        const vL = dL / dt;
        const vR = dR / dt;

        // Require genuinely opposing directions AND meaningful displacement (not tiny jitter)
        const minDisp = 0.055;
        const minSpeed = 0.82;
        const oppDirections = vL * vR < -0.55;
        const strongBoth =
          oppDirections &&
          Math.abs(dL) > minDisp &&
          Math.abs(dR) > minDisp &&
          Math.abs(vL) > minSpeed &&
          Math.abs(vR) > minSpeed;

        if (strongBoth) {
          const strokeDir = vL > vR ? 1 : -1;
          const speedMag = (Math.abs(vL) + Math.abs(vR)) * 0.5;

          if (strokeDir !== this.lastStrokeDir) {
            this.lastStrokeDir = strokeDir;
            this.activeStrokeScore = Math.min(2.2, this.activeStrokeScore + 1.0);
          } else {
            this.activeStrokeScore = Math.min(2.2, this.activeStrokeScore + 0.55);
          }

          this.timeSinceLastStroke = 0;
          // Controlled comfortable walk speed
          this.smoothSpeed = Math.min(1.55, Math.max(0.85, speedMag * 0.52));
        }
      }

      this.prevWristLY = ly;
      this.prevWristRY = ry;
      this.hasWristPrev = true;
    } else {
      this.hasWristPrev = false;
      this.activeStrokeScore = 0;
      this.smoothSpeed = 0;
      this.timeSinceLastStroke = 99;
    }

    // --- 3. PHYSICAL JUMP DETECTOR ---
    const useHips =
      hipL &&
      hipR &&
      (hipL.visibility ?? 0) > 0.55 &&
      (hipR.visibility ?? 0) > 0.55 &&
      hipL.y < 0.95 &&
      hipR.y < 0.95;

    const bodyY = useHips ? 1 - (hipL.y + hipR.y) * 0.5 : 1 - shMidY;

    if (!this.hasBodyBaseline) {
      this.bodyBaselineY = bodyY;
      this.prevBodyY = bodyY;
      this.hasBodyBaseline = true;
    } else {
      const upwardVel = (bodyY - this.prevBodyY) / dt;
      const heightAboveRest = bodyY - this.bodyBaselineY;
      const jumpHeightThresh = Math.max(0.06, shSpan * 0.22);
      const jumpVelThresh = Math.max(0.5, shSpan * 1.55);

      if (
        this.jumpArmed &&
        this.jumpCooldown <= 0 &&
        heightAboveRest > jumpHeightThresh &&
        upwardVel > jumpVelThresh
      ) {
        jumpTriggered = true;
        this.jumpArmed = false;
        this.jumpCooldown = 0.7;
      }

      if (!this.jumpArmed && heightAboveRest < jumpHeightThresh * 0.4) {
        this.jumpArmed = true;
      }

      if (heightAboveRest < jumpHeightThresh * 0.55 && Math.abs(upwardVel) < jumpVelThresh * 0.6) {
        const adapt = 1 - Math.exp(-1.1 * dt);
        this.bodyBaselineY += (bodyY - this.bodyBaselineY) * adapt;
      } else if (bodyY < this.bodyBaselineY) {
        const adaptDown = 1 - Math.exp(-3.0 * dt);
        this.bodyBaselineY += (bodyY - this.bodyBaselineY) * adaptDown;
      }

      this.prevBodyY = bodyY;
    }

    return { jumpTriggered };
  }

  /**
   * Call every render frame (dt = render frame delta) to advance stop gate and read smooth outputs.
   */
  tick(dt: number, hasTracking: boolean): LocomotionOutput {
    if (this.jumpCooldown > 0) this.jumpCooldown -= dt;

    if (!hasTracking) {
      this.smoothSpeed = 0;
      this.activeStrokeScore = 0;
      this.timeSinceLastStroke = 99;
      this.smoothHeadYaw = 0;
      this.smoothHeadPitch = 0;
      return {
        walkSpeed: 0,
        jumpTriggered: false,
        headTurnYaw: 0,
        headTurnPitch: 0,
      };
    }

    this.timeSinceLastStroke += dt;

    // Instant stop the moment opposite-arm swinging pauses (> 0.16s)
    if (this.timeSinceLastStroke > 0.16) {
      this.smoothSpeed = 0;
      this.activeStrokeScore = 0;
      this.lastStrokeDir = 0;
    }

    // Require genuine active swinging (score >= 1.1 ensures a single jitter frame NEVER walks)
    const walkSpeed =
      this.timeSinceLastStroke <= 0.16 && this.activeStrokeScore >= 1.1
        ? this.smoothSpeed
        : 0;

    return {
      walkSpeed,
      jumpTriggered: false,
      headTurnYaw: this.smoothHeadYaw,
      headTurnPitch: this.smoothHeadPitch,
    };
  }
}
