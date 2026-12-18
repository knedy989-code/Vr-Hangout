export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number];

export type EmoteId = 'wave' | 'cheer' | 'clap' | 'point' | 'none';
export type CameraMode = 'third' | 'mirror' | 'first';
export type SkyPresetId = 'morning' | 'golden' | 'dusk';

export interface AvatarPose {
  // Root position on the island (feet/shadow anchor)
  pos: Vec3Tuple;
  // Yaw facing direction in radians
  yaw: number;
  // True when driven by live MediaPipe Pose camera
  tracked: boolean;
  // Local-space transforms relative to player root (pos + yaw)
  headPos: Vec3Tuple;
  headQuat: QuatTuple;
  leftHandPos: Vec3Tuple;
  leftHandQuat: QuatTuple;
  leftOpen: number; // 0 = fist, 1 = open palm
  rightHandPos: Vec3Tuple;
  rightHandQuat: QuatTuple;
  rightOpen: number; // 0 = fist, 1 = open palm
  emote: EmoteId;
}

export interface PlayerRecord {
  id: string;
  name: string;
  color: string;
  pose: AvatarPose;
  chatText?: string;
  chatAt?: number;
}

export interface BallState {
  pos: Vec3Tuple;
  vel: Vec3Tuple;
  lastHitBy: string | null;
}

export interface ChatMessage {
  id: string;
  playerId: string;
  name: string;
  color: string;
  text: string;
  at: number;
}

export type ClientToServerMessage =
  | { type: 'join'; name: string; color: string; pose: AvatarPose }
  | { type: 'profile'; name: string; color: string }
  | { type: 'pose'; pose: AvatarPose }
  | { type: 'action'; action: 'clap' | 'highfive' | 'emote' | 'jump'; emote?: EmoteId; pos?: Vec3Tuple; targetId?: string }
  | { type: 'chat'; text: string }
  | { type: 'ball:hit'; impulse: Vec3Tuple; ballPos: Vec3Tuple };

export type ServerToClientMessage =
  | { type: 'welcome'; selfId: string; players: PlayerRecord[]; ball: BallState }
  | { type: 'player:join'; player: PlayerRecord }
  | { type: 'player:update'; id: string; name: string; color: string }
  | { type: 'player:leave'; id: string }
  | { type: 'poses'; updates: Array<{ id: string; pose: AvatarPose }> }
  | { type: 'action'; id: string; action: 'clap' | 'highfive' | 'emote' | 'jump'; emote?: EmoteId; pos?: Vec3Tuple; targetId?: string }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'ball:state'; ball: BallState };

export interface TrackerStatus {
  mode: 'off' | 'starting' | 'active' | 'no-body' | 'error';
  message: string;
}

export interface SkyPreset {
  id: SkyPresetId;
  label: string;
  skyTop: number;
  skyMid: number;
  skyHorizon: number;
  fogColor: number;
  fogNear: number;
  fogFar: number;
  sunColor: number;
  sunIntensity: number;
  sunPos: Vec3Tuple;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  rimColor: number;
  rimIntensity: number;
  exposure: number;
  cloudColor: number;
  lanternIntensity: number;
}
