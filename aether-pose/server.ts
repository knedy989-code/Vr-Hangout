import 'dotenv/config';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import {
  TAG_ARENA_CENTER_X,
  TAG_ARENA_CENTER_Z,
  TAG_ARENA_HALF_SIZE,
  type AvatarPoseData,
  type ChatBubbleMessage,
  type ClientMessage,
  type PlayerState,
  type ServerMessage,
  type TagGameState,
  type ToolId,
} from './src/types/scene.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const geminiApiKey = process.env.GEMINI_API_KEY?.trim() || '';
const audioAi = geminiApiKey
  ? new GoogleGenAI({
      apiKey: geminiApiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/wav',
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/mp3',
]);

// Allowed island walk radius so clients stay on the floating plateau
const MAX_ISLAND_RADIUS = 7.4;

const ALLOWED_COLORS = new Set([
  '#22d3ee',
  '#f59e0b',
  '#34d399',
  '#fb7185',
  '#a78bfa',
  '#60a5fa',
  '#facc15',
]);

interface ConnectedClient {
  ws: WebSocket;
  player: PlayerState;
  isAlive: boolean;
  lastChatAt: number;
  lastEmoteAt: number;
}

const clients = new Map<string, ConnectedClient>();
const recentChat: ChatBubbleMessage[] = [];
let playerCounter = 0;

const ALLOWED_TOOLS = new Set<ToolId>(['wand', 'bell', 'torch', 'racket']);

const tagState: TagGameState = {
  active: false,
  taggerId: null,
  cooldownUntil: 0,
};

function findFirstJoinedClient(): ConnectedClient | null {
  let first: ConnectedClient | null = null;
  clients.forEach((c) => {
    if (!first || c.player.joinedAt < first.player.joinedAt) {
      first = c;
    }
  });
  return first;
}

function getBaseplateSpawn(index: number, isTagger: boolean): { x: number; z: number; yaw: number } {
  if (isTagger) {
    return { x: TAG_ARENA_CENTER_X, z: TAG_ARENA_CENTER_Z, yaw: 0 };
  }
  const angle = (index * 2.399963) % (Math.PI * 2);
  const rad = 8.4 + (index % 2) * 1.6;
  const x = TAG_ARENA_CENTER_X + Math.cos(angle) * rad;
  const z = TAG_ARENA_CENTER_Z + Math.sin(angle) * rad;
  const yaw = Math.atan2(TAG_ARENA_CENTER_X - x, TAG_ARENA_CENTER_Z - z);
  return { x, z, yaw };
}

function makeId(prefix: string): string {
  playerCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${playerCounter.toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Traveler';
  const cleaned = raw.replace(/[\r\n\t<>]/g, '').trim().slice(0, 18);
  return cleaned.length > 0 ? cleaned : 'Traveler';
}

function sanitizeColor(raw: unknown): string {
  if (typeof raw === 'string' && ALLOWED_COLORS.has(raw)) return raw;
  const fallbackList = Array.from(ALLOWED_COLORS);
  return fallbackList[playerCounter % fallbackList.length];
}

function sanitizeQuat(q: unknown): { x: number; y: number; z: number; w: number } {
  if (!q || typeof q !== 'object') return { x: 0, y: 0, z: 0, w: 1 };
  const obj = q as Record<string, unknown>;
  const x = clampNum(obj.x, -1.01, 1.01, 0);
  const y = clampNum(obj.y, -1.01, 1.01, 0);
  const z = clampNum(obj.z, -1.01, 1.01, 0);
  const w = clampNum(obj.w, -1.01, 1.01, 1);
  const len = Math.hypot(x, y, z, w);
  if (len < 1e-4) return { x: 0, y: 0, z: 0, w: 1 };
  return { x: x / len, y: y / len, z: z / len, w: w / len };
}

function sanitizeFingers(
  raw: unknown,
  fallback: [number, number, number, number, number],
): [number, number, number, number, number] {
  if (!Array.isArray(raw) || raw.length < 5) return fallback;
  return [
    clampNum(raw[0], 0, 1, fallback[0]),
    clampNum(raw[1], 0, 1, fallback[1]),
    clampNum(raw[2], 0, 1, fallback[2]),
    clampNum(raw[3], 0, 1, fallback[3]),
    clampNum(raw[4], 0, 1, fallback[4]),
  ];
}

function sanitizeTool(raw: unknown): ToolId | null {
  if (typeof raw === 'string' && ALLOWED_TOOLS.has(raw as ToolId)) {
    return raw as ToolId;
  }
  return null;
}

function sanitizePose(raw: unknown, current: AvatarPoseData): AvatarPoseData {
  if (!raw || typeof raw !== 'object') return current;
  const obj = raw as Record<string, unknown>;
  const hp = (obj.headPos as Record<string, unknown>) || {};
  const lp = (obj.leftHandPos as Record<string, unknown>) || {};
  const rp = (obj.rightHandPos as Record<string, unknown>) || {};

  let worldX = clampNum(
    obj.worldX,
    tagState.active ? TAG_ARENA_CENTER_X - TAG_ARENA_HALF_SIZE : -MAX_ISLAND_RADIUS,
    tagState.active ? TAG_ARENA_CENTER_X + TAG_ARENA_HALF_SIZE : MAX_ISLAND_RADIUS,
    current.worldX,
  );
  let worldZ = clampNum(
    obj.worldZ,
    tagState.active ? TAG_ARENA_CENTER_Z - TAG_ARENA_HALF_SIZE : -MAX_ISLAND_RADIUS,
    tagState.active ? TAG_ARENA_CENTER_Z + TAG_ARENA_HALF_SIZE : MAX_ISLAND_RADIUS,
    current.worldZ,
  );

  if (!tagState.active) {
    const dist = Math.hypot(worldX, worldZ);
    if (dist > MAX_ISLAND_RADIUS) {
      const scale = MAX_ISLAND_RADIUS / dist;
      worldX *= scale;
      worldZ *= scale;
    }
  }

  return {
    headPos: {
      x: clampNum(hp.x, -2.5, 2.5, current.headPos.x),
      y: clampNum(hp.y, 0.45, 3.6, current.headPos.y),
      z: clampNum(hp.z, -2.0, 2.0, current.headPos.z),
    },
    headQuat: sanitizeQuat(obj.headQuat),
    leftHandPos: {
      x: clampNum(lp.x, -3.2, 3.2, current.leftHandPos.x),
      y: clampNum(lp.y, 0.15, 4.2, current.leftHandPos.y),
      z: clampNum(lp.z, -2.4, 2.4, current.leftHandPos.z),
    },
    leftHandQuat: sanitizeQuat(obj.leftHandQuat),
    rightHandPos: {
      x: clampNum(rp.x, -3.2, 3.2, current.rightHandPos.x),
      y: clampNum(rp.y, 0.15, 4.2, current.rightHandPos.y),
      z: clampNum(rp.z, -2.4, 2.4, current.rightHandPos.z),
    },
    rightHandQuat: sanitizeQuat(obj.rightHandQuat),
    leftFingerOpen: clampNum(obj.leftFingerOpen, 0, 1, current.leftFingerOpen),
    rightFingerOpen: clampNum(obj.rightFingerOpen, 0, 1, current.rightFingerOpen),
    leftFingers: sanitizeFingers(obj.leftFingers, current.leftFingers),
    rightFingers: sanitizeFingers(obj.rightFingers, current.rightFingers),
    jumpHeight: clampNum(obj.jumpHeight, 0, 3.6, current.jumpHeight),
    worldX,
    worldZ,
    facingYaw: clampNum(obj.facingYaw, -Math.PI * 100, Math.PI * 100, current.facingYaw),
    equippedTool: sanitizeTool(obj.equippedTool),
  };
}

function getSpawnPosition(index: number): { x: number; z: number; yaw: number } {
  const ringRadius = 3.2;
  const angle = (index * 2.399963) % (Math.PI * 2); // Golden angle spacing around dais
  const jitter = (index % 3) * 0.42;
  const r = ringRadius + jitter;
  const x = Math.cos(angle) * r;
  const z = Math.sin(angle) * r;
  // Face toward the center sanctuary dais
  const yaw = Math.atan2(-x, -z);
  return { x, z, yaw };
}

function sendJson(ws: WebSocket, msg: ServerMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcast(msg: ServerMessage, excludeId?: string) {
  const payload = JSON.stringify(msg);
  clients.forEach((client, id) => {
    if (excludeId && id === excludeId) return;
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(payload);
    }
  });
}

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  app.use(express.json({ limit: '4mb' }));

  // Simple health / global room count endpoint
  app.get('/api/room', (_req, res) => {
    res.json({
      room: 'global-island',
      online: clients.size,
      players: Array.from(clients.values()).map((c) => ({
        id: c.player.id,
        name: c.player.name,
        color: c.player.color,
      })),
    });
  });

  // Server-side AI speech transcription using Gemini 3.5 Transcribe
  app.post('/api/transcribe', async (req, res) => {
    if (!audioAi) {
      res.status(503).json({ error: 'AI listening requires GEMINI_API_KEY on the server.' });
      return;
    }

    const body = req.body as { audioBase64?: unknown; mimeType?: unknown } | undefined;
    const rawAudio = typeof body?.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const rawMime = typeof body?.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : 'audio/wav';

    if (!rawAudio || rawAudio.length > 3_500_000) {
      res.status(400).json({ error: 'Invalid or oversized audio clip.' });
      return;
    }
    if (!ALLOWED_AUDIO_MIMES.has(rawMime)) {
      res.status(400).json({ error: 'Unsupported audio MIME type.' });
      return;
    }

    try {
      const interaction = await audioAi.interactions.create({
        model: 'gemini-3.5-transcribe',
        input: [
          { type: 'audio', data: rawAudio, mime_type: rawMime },
          {
            type: 'text',
            text: 'Transcribe only clear foreground human speech verbatim in plain text. Ignore background noise, fans, breathing, music, or faint unintelligible sounds. If there is no clear spoken speech, output an empty string and do not guess or invent words.',
          },
        ],
        store: false,
      });

      const rawText = typeof interaction.output_text === 'string' ? interaction.output_text.trim() : '';
      const stripped = rawText
        .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      res.json({ transcript: stripped });
    } catch (err: unknown) {
      console.error('/api/transcribe error:', err);
      const errObj = err as { status?: number; message?: string };
      const status =
        typeof errObj?.status === 'number' && errObj.status >= 400 && errObj.status < 600
          ? errObj.status
          : 502;
      const message =
        typeof errObj?.message === 'string' && errObj.message.trim().length > 0
          ? errObj.message
          : 'AI transcription request failed.';
      res.status(status).json({ error: message });
    }
  });

  // WebSocket servers mounted strictly on /ws and /ws/transcribe via noServer so Vite HMR upgrades are never aborted
  const wss = new WebSocketServer({ noServer: true });
  const transcribeWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const pathname = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`).pathname;
    if (pathname === '/ws' || pathname === '/ws/') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
      return;
    }
    if (pathname === '/ws/transcribe' || pathname === '/ws/transcribe/') {
      transcribeWss.handleUpgrade(request, socket, head, (ws) => {
        transcribeWss.emit('connection', ws, request);
      });
    }
  });

  transcribeWss.on('connection', (clientWs) => {
    if (!audioAi) {
      sendJson(clientWs, { type: 'error', error: 'AI listening requires GEMINI_API_KEY on the server.' } as unknown as ServerMessage);
      clientWs.close();
      return;
    }

    type LiveSession = Awaited<ReturnType<typeof audioAi.live.connect>>;
    let session: LiveSession | null = null;
    let closed = false;
    const queued: Array<{ type: 'audio'; data: string } | { type: 'end' }> = [];

    const stripMarkers = (s: string) =>
      s
        .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const forwardToLive = (item: { type: 'audio'; data: string } | { type: 'end' }) => {
      if (!session || closed) return;
      try {
        if (item.type === 'audio') {
          session.sendRealtimeInput({
            audio: { data: item.data, mimeType: 'audio/pcm;rate=16000' },
          });
        } else {
          session.sendRealtimeInput({ audioStreamEnd: true });
        }
      } catch {
        // Ignore send errors on closing session
      }
    };

    clientWs.on('message', (raw) => {
      if (closed) return;
      let parsed: { type?: unknown; data?: unknown };
      try {
        parsed = JSON.parse(String(raw)) as { type?: unknown; data?: unknown };
      } catch {
        return;
      }
      if (parsed.type === 'audio' && typeof parsed.data === 'string' && parsed.data.length > 0 && parsed.data.length < 250_000) {
        const msg = { type: 'audio' as const, data: parsed.data };
        if (session) {
          forwardToLive(msg);
        } else if (queued.length < 80) {
          queued.push(msg);
        }
      } else if (parsed.type === 'end') {
        const msg = { type: 'end' as const };
        if (session) {
          forwardToLive(msg);
        } else if (queued.length < 80) {
          queued.push(msg);
        }
      }
    });

    const closeAll = () => {
      if (closed) return;
      closed = true;
      queued.length = 0;
      if (session) {
        try {
          session.close();
        } catch {
          // ignore
        }
        session = null;
      }
    };

    clientWs.on('close', closeAll);
    clientWs.on('error', closeAll);

    void audioAi.live
      .connect({
        model: 'gemini-3.5-transcribe-live',
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            languageCodes: [],
          },
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            if (closed || clientWs.readyState !== WebSocket.OPEN) return;
            const content = message.serverContent;
            if (content?.interimInputTranscription?.text) {
              const cleanInterim = stripMarkers(content.interimInputTranscription.text);
              if (cleanInterim) {
                clientWs.send(JSON.stringify({ type: 'interim', text: cleanInterim }));
              }
            }
            if (content?.inputTranscription?.text) {
              const cleanFinal = stripMarkers(content.inputTranscription.text);
              if (cleanFinal) {
                clientWs.send(JSON.stringify({ type: 'transcript', text: cleanFinal }));
              }
            }
            if (content?.turnComplete || content?.generationComplete) {
              clientWs.send(JSON.stringify({ type: 'turnComplete' }));
            }
          },
          onerror: (err: unknown) => {
            if (closed || clientWs.readyState !== WebSocket.OPEN) return;
            const msg = err instanceof Error ? err.message : 'Live AI transcription error.';
            clientWs.send(JSON.stringify({ type: 'error', error: msg }));
          },
          onclose: () => {
            if (!closed && clientWs.readyState === WebSocket.OPEN) {
              clientWs.close();
            }
            closeAll();
          },
        },
      })
      .then((connectedSession) => {
        if (closed || clientWs.readyState !== WebSocket.OPEN) {
          try {
            connectedSession.close();
          } catch {
            // ignore
          }
          return;
        }
        session = connectedSession;
        while (queued.length > 0) {
          const item = queued.shift();
          if (item) forwardToLive(item);
        }
        clientWs.send(JSON.stringify({ type: 'ready' }));
      })
      .catch((err: unknown) => {
        console.error('/ws/transcribe connect error:', err);
        if (!closed && clientWs.readyState === WebSocket.OPEN) {
          const msg = err instanceof Error ? err.message : 'Could not connect to Live AI transcription.';
          clientWs.send(JSON.stringify({ type: 'error', error: msg }));
          clientWs.close();
        }
        closeAll();
      });
  });

  wss.on('connection', (ws) => {
    const id = makeId('p');
    const spawn = tagState.active
      ? getBaseplateSpawn(clients.size, false)
      : getSpawnPosition(clients.size);
    const defaultColor = sanitizeColor(undefined);
    const player: PlayerState = {
      id,
      name: 'Traveler',
      color: defaultColor,
      joinedAt: Date.now(),
      pose: {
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
        worldX: spawn.x,
        worldZ: spawn.z,
        facingYaw: spawn.yaw,
        equippedTool: null,
      },
    };

    const entry: ConnectedClient = {
      ws,
      player,
      isAlive: true,
      lastChatAt: 0,
      lastEmoteAt: 0,
    };
    clients.set(id, entry);

    // Send initial authoritative world snapshot to the newly connected client
    sendJson(ws, {
      type: 'world:init',
      selfId: id,
      players: Array.from(clients.values()).map((c) => c.player),
      chat: recentChat.slice(-12),
      tagState: { ...tagState },
    });

    // Notify everyone else
    broadcast({ type: 'player:joined', player }, id);

    ws.on('pong', () => {
      entry.isAlive = true;
    });

    ws.on('message', (data) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(data)) as ClientMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'player:join':
        case 'player:profile': {
          entry.player.name = sanitizeName(msg.name);
          entry.player.color = sanitizeColor(msg.color);
          broadcast({ type: 'player:updated', player: entry.player });
          break;
        }
        case 'player:pose': {
          const cleanPose = sanitizePose(msg.pose, entry.player.pose);
          entry.player.pose = cleanPose;
          broadcast({ type: 'player:pose', playerId: id, pose: cleanPose }, id);

          // Authoritative Tag collision check on the Baseplate
          if (tagState.active && tagState.taggerId && Date.now() > tagState.cooldownUntil) {
            const tagger = clients.get(tagState.taggerId);
            if (tagger) {
              let newlyTagged: ConnectedClient | null = null;
              clients.forEach((other, otherId) => {
                if (newlyTagged || otherId === tagger.player.id) return;
                const d = Math.hypot(
                  tagger.player.pose.worldX - other.player.pose.worldX,
                  tagger.player.pose.worldZ - other.player.pose.worldZ,
                );
                const dy = Math.abs(
                  tagger.player.pose.jumpHeight - other.player.pose.jumpHeight,
                );
                if (d < 1.45 && dy < 1.75) {
                  newlyTagged = other;
                }
              });

              if (newlyTagged) {
                const target = newlyTagged as ConnectedClient;
                tagState.taggerId = target.player.id;
                tagState.cooldownUntil = Date.now() + 2500;
                broadcast({
                  type: 'tag:state',
                  tagState: { ...tagState },
                  reason: 'tagged',
                  taggerName: target.player.name,
                });
              }
            }
          }
          break;
        }
        case 'tag:activate': {
          const first = findFirstJoinedClient();
          if (!first) break;
          // Start Tag or start Tag Again if requester is already on Baseplate
          if (!tagState.active || entry.player.pose.worldX >= 22) {
            tagState.active = true;
            tagState.taggerId = first.player.id;
            tagState.cooldownUntil = Date.now() + 2200;

            const teleports: Array<{
              playerId: string;
              worldX: number;
              worldZ: number;
              facingYaw: number;
            }> = [];
            let runnerIdx = 0;
            clients.forEach((c) => {
              const isFirst = c.player.id === first.player.id;
              const sp = getBaseplateSpawn(isFirst ? 0 : runnerIdx++, isFirst);
              c.player.pose.worldX = sp.x;
              c.player.pose.worldZ = sp.z;
              c.player.pose.facingYaw = sp.yaw;
              c.player.pose.jumpHeight = 0;
              teleports.push({
                playerId: c.player.id,
                worldX: sp.x,
                worldZ: sp.z,
                facingYaw: sp.yaw,
              });
            });

            broadcast({
              type: 'tag:state',
              tagState: { ...tagState },
              teleports,
              reason: 'activated',
              taggerName: first.player.name,
            });
          } else {
            // Match already active — join requesting client from main island onto Baseplate
            const isTagger = entry.player.id === tagState.taggerId;
            const sp = getBaseplateSpawn(clients.size, isTagger);
            entry.player.pose.worldX = sp.x;
            entry.player.pose.worldZ = sp.z;
            entry.player.pose.facingYaw = sp.yaw;
            entry.player.pose.jumpHeight = 0;
            sendJson(ws, {
              type: 'tag:state',
              tagState: { ...tagState },
              teleports: [
                {
                  playerId: entry.player.id,
                  worldX: sp.x,
                  worldZ: sp.z,
                  facingYaw: sp.yaw,
                },
              ],
              reason: 'activated',
              taggerName: clients.get(tagState.taggerId ?? '')?.player.name,
            });
          }
          break;
        }
        case 'tag:exit': {
          if (!tagState.active && entry.player.pose.worldX < 22) break;
          tagState.active = false;
          tagState.taggerId = null;
          tagState.cooldownUntil = 0;

          const teleports: Array<{
            playerId: string;
            worldX: number;
            worldZ: number;
            facingYaw: number;
          }> = [];
          let idx = 0;
          clients.forEach((c) => {
            const sp = getSpawnPosition(idx++);
            c.player.pose.worldX = sp.x;
            c.player.pose.worldZ = sp.z;
            c.player.pose.facingYaw = sp.yaw;
            c.player.pose.jumpHeight = 0;
            teleports.push({
              playerId: c.player.id,
              worldX: sp.x,
              worldZ: sp.z,
              facingYaw: sp.yaw,
            });
          });

          broadcast({
            type: 'tag:state',
            tagState: { ...tagState },
            teleports,
            reason: 'ended',
          });
          break;
        }
        case 'tool:use': {
          const tool = sanitizeTool(msg.tool);
          if (!tool) return;
          broadcast({ type: 'tool:use', playerId: id, tool }, id);
          break;
        }
        case 'player:chat': {
          const now = Date.now();
          if (now - entry.lastChatAt < 450) return;
          if (typeof msg.text !== 'string') return;
          const text = msg.text.replace(/[\r\n\t]/g, ' ').trim().slice(0, 120);
          if (!text) return;
          entry.lastChatAt = now;
          const bubble: ChatBubbleMessage = {
            id: makeId('m'),
            playerId: id,
            name: entry.player.name,
            color: entry.player.color,
            text,
            timestamp: now,
          };
          recentChat.push(bubble);
          if (recentChat.length > 30) recentChat.shift();
          broadcast({ type: 'player:chat', message: bubble });
          break;
        }
        case 'player:emote': {
          const now = Date.now();
          if (now - entry.lastEmoteAt < 600) return;
          if (msg.emote !== 'wave' && msg.emote !== 'spark' && msg.emote !== 'hop') return;
          entry.lastEmoteAt = now;
          broadcast({ type: 'player:emote', playerId: id, emote: msg.emote });
          break;
        }
        default:
          break;
      }
    });

    const handleDisconnect = () => {
      clients.delete(id);
      broadcast({ type: 'player:left', playerId: id });
      if (clients.size === 0) {
        tagState.active = false;
        tagState.taggerId = null;
        tagState.cooldownUntil = 0;
      } else if (tagState.active && tagState.taggerId === id) {
        const nextFirst = findFirstJoinedClient();
        tagState.taggerId = nextFirst ? nextFirst.player.id : null;
        tagState.cooldownUntil = Date.now() + 2000;
        broadcast({
          type: 'tag:state',
          tagState: { ...tagState },
          reason: 'left',
          taggerName: nextFirst?.player.name,
        });
      }
    };

    ws.on('close', handleDisconnect);
    ws.on('error', handleDisconnect);
  });

  // Heartbeat cleanup so dropped tabs never leave ghost heads floating around
  const heartbeat = setInterval(() => {
    clients.forEach((client, id) => {
      if (!client.isAlive) {
        client.ws.terminate();
        clients.delete(id);
        broadcast({ type: 'player:left', playerId: id });
        return;
      }
      client.isAlive = false;
      client.ws.ping();
    });
  }, 15000);

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  if (IS_PROD) {
    const staticDir =
      path.basename(__dirname) === 'dist' ? __dirname : path.resolve(__dirname, 'dist');
    app.use(
      express.static(staticDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json');
          } else if (filePath.endsWith(`${path.sep}sw.js`)) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
        ws: { server, path: '/__vite_hmr' },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Aether Island listening on http://localhost:${PORT} (ws path /ws)`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
