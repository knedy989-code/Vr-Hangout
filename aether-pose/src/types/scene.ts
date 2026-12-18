export type LightingMood = 'daylight' | 'golden' | 'twilight';

export type CameraPreset = 'third' | 'mirror' | 'overview';

export type DemoPose = 'idle' | 'wave' | 'reach' | 'cheer';

export type TrackingStatus = 'off' | 'loading' | 'active' | 'error';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export type ToolId = 'wand' | 'bell' | 'torch' | 'racket';

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface QuatTuple {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** Compact 1-to-1 pose transform for floating head and two floating hands. */
export interface AvatarPoseData {
  headPos: Vec3Tuple;
  headQuat: QuatTuple;
  leftHandPos: Vec3Tuple;
  leftHandQuat: QuatTuple;
  rightHandPos: Vec3Tuple;
  rightHandQuat: QuatTuple;
  leftFingerOpen: number;
  rightFingerOpen: number;
  /** Individual finger openness [thumb, index, middle, ring, pinky] in [0..1]. */
  leftFingers: [number, number, number, number, number];
  rightFingers: [number, number, number, number, number];
  /** Physical jump height above island/baseplate surface. */
  jumpHeight: number;
  /** World ground position on the floating island or tag baseplate. */
  worldX: number;
  worldZ: number;
  /** Body facing angle on the island (radians). */
  facingYaw: number;
  /** Currently held interactive tool synced to other players. */
  equippedTool?: ToolId | null;
}

export interface PlayerState {
  id: string;
  name: string;
  color: string;
  pose: AvatarPoseData;
  joinedAt: number;
}

export interface TagGameState {
  active: boolean;
  taggerId: string | null;
  cooldownUntil: number;
}

export interface ChatBubbleMessage {
  id: string;
  playerId: string;
  name: string;
  color: string;
  text: string;
  timestamp: number;
}

export interface SceneSettings {
  mood: LightingMood;
  cameraPreset: CameraPreset;
  mirror: boolean;
  movementScale: number;
  demoPose: DemoPose;
  showTrackerPip: boolean;
}

export interface TrackingStats {
  status: TrackingStatus;
  hasPose: boolean;
  errorMessage: string | null;
}

export interface TrackedHandFrame {
  landmarks: NormalizedLandmark[];
  handedness: 'Left' | 'Right';
}

export interface NormalizedLandmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export const AVATAR_COLORS = [
  '#22d3ee', // Sky cyan
  '#f59e0b', // Warm amber
  '#34d399', // Mint emerald
  '#fb7185', // Coral rose
  '#a78bfa', // Soft lavender
  '#60a5fa', // Periwinkle
  '#facc15', // Sunburst gold
] as const;

export const TAG_ARENA_CENTER_X = 42;
export const TAG_ARENA_CENTER_Z = 0;
export const TAG_ARENA_HALF_SIZE = 12.6;

/** Default idle resting pose in local avatar space (facing +Z). */
export function createDefaultPose(
  worldX = 0,
  worldZ = 0,
  facingYaw = 0,
): AvatarPoseData {
  return {
    headPos: { x: 0, y: 1.72, z: 0 },
    headQuat: { x: 0, y: 0, z: 0, w: 1 },
    leftHandPos: { x: -0.52, y: 1.16, z: 0.24 },
    leftHandQuat: { x: 0, y: 0, z: 0, w: 1 },
    rightHandPos: { x: 0.52, y: 1.16, z: 0.24 },
    rightHandQuat: { x: 0, y: 0, z: 0, w: 1 },
    leftFingerOpen: 0.85,
    rightFingerOpen: 0.85,
    leftFingers: [0.88, 0.86, 0.84, 0.82, 0.8],
    rightFingers: [0.88, 0.86, 0.84, 0.82, 0.8],
    jumpHeight: 0,
    worldX,
    worldZ,
    facingYaw,
    equippedTool: null,
  };
}

// WebSocket protocol messages
export type ClientMessage =
  | { type: 'player:join'; name: string; color: string }
  | { type: 'player:profile'; name: string; color: string }
  | { type: 'player:pose'; pose: AvatarPoseData }
  | { type: 'player:chat'; text: string }
  | { type: 'player:emote'; emote: 'wave' | 'spark' | 'hop' }
  | { type: 'tag:activate' }
  | { type: 'tag:exit' }
  | { type: 'tool:use'; tool: ToolId };

export type ServerMessage =
  | {
      type: 'world:init';
      selfId: string;
      players: PlayerState[];
      chat: ChatBubbleMessage[];
      tagState: TagGameState;
    }
  | { type: 'player:joined'; player: PlayerState }
  | { type: 'player:left'; playerId: string }
  | { type: 'player:updated'; player: PlayerState }
  | { type: 'player:pose'; playerId: string; pose: AvatarPoseData }
  | { type: 'player:chat'; message: ChatBubbleMessage }
  | { type: 'player:emote'; playerId: string; emote: 'wave' | 'spark' | 'hop' }
  | {
      type: 'tag:state';
      tagState: TagGameState;
      teleports?: Array<{ playerId: string; worldX: number; worldZ: number; facingYaw: number }>;
      reason?: 'activated' | 'tagged' | 'left' | 'ended';
      taggerName?: string;
    }
  | { type: 'tool:use'; playerId: string; tool: ToolId };
