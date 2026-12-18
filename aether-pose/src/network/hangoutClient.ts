import type {
  AvatarPoseData,
  ChatBubbleMessage,
  ClientMessage,
  ConnectionStatus,
  PlayerState,
  ServerMessage,
  TagGameState,
  ToolId,
} from '../types/scene';

export interface HangoutClientCallbacks {
  onStatus: (status: ConnectionStatus) => void;
  onWorldInit: (
    selfId: string,
    players: PlayerState[],
    chat: ChatBubbleMessage[],
    tagState: TagGameState,
  ) => void;
  onPlayerJoined: (player: PlayerState) => void;
  onPlayerLeft: (playerId: string) => void;
  onPlayerUpdated: (player: PlayerState) => void;
  onPlayerPose: (playerId: string, pose: AvatarPoseData) => void;
  onChat: (message: ChatBubbleMessage) => void;
  onEmote: (playerId: string, emote: 'wave' | 'spark' | 'hop') => void;
  onTagState: (
    tagState: TagGameState,
    teleports?: Array<{ playerId: string; worldX: number; worldZ: number; facingYaw: number }>,
    reason?: 'activated' | 'tagged' | 'left' | 'ended',
    taggerName?: string,
  ) => void;
  onToolUse: (playerId: string, tool: ToolId) => void;
}

export interface HangoutClient {
  connect: (name: string, color: string) => void;
  disconnect: () => void;
  updateProfile: (name: string, color: string) => void;
  sendPose: (pose: AvatarPoseData) => void;
  sendChat: (text: string) => void;
  sendEmote: (emote: 'wave' | 'spark' | 'hop') => void;
  activateTag: () => void;
  exitTag: () => void;
  sendToolUse: (tool: ToolId) => void;
}

export function createHangoutClient(callbacks: HangoutClientCallbacks): HangoutClient {
  let ws: WebSocket | null = null;
  let shouldReconnect = false;
  let reconnectTimer = 0;
  let backoffMs = 800;
  let profileName = 'Traveler';
  let profileColor = '#22d3ee';
  let lastPoseSent = 0;

  const send = (msg: ClientMessage) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  const openSocket = () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      callbacks.onStatus('disconnected');
      return;
    }
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }
    callbacks.onStatus('connecting');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;

    const socket = new WebSocket(url);
    ws = socket;

    socket.onopen = () => {
      backoffMs = 800;
      callbacks.onStatus('connected');
      send({ type: 'player:join', name: profileName, color: profileColor });
    };

    socket.onmessage = (event) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'world:init':
          callbacks.onWorldInit(msg.selfId, msg.players, msg.chat, msg.tagState);
          break;
        case 'player:joined':
          callbacks.onPlayerJoined(msg.player);
          break;
        case 'player:left':
          callbacks.onPlayerLeft(msg.playerId);
          break;
        case 'player:updated':
          callbacks.onPlayerUpdated(msg.player);
          break;
        case 'player:pose':
          callbacks.onPlayerPose(msg.playerId, msg.pose);
          break;
        case 'player:chat':
          callbacks.onChat(msg.message);
          break;
        case 'player:emote':
          callbacks.onEmote(msg.playerId, msg.emote);
          break;
        case 'tag:state':
          callbacks.onTagState(msg.tagState, msg.teleports, msg.reason, msg.taggerName);
          break;
        case 'tool:use':
          callbacks.onToolUse(msg.playerId, msg.tool);
          break;
      }
    };

    socket.onclose = () => {
      ws = null;
      callbacks.onStatus('disconnected');
      if (shouldReconnect && (typeof navigator === 'undefined' || navigator.onLine)) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = window.setTimeout(openSocket, backoffMs);
        backoffMs = Math.min(8000, backoffMs * 1.5);
      }
    };

    socket.onerror = () => {
      try {
        socket.close();
      } catch {
        // ignore
      }
    };
  };

  const handleBrowserOnline = () => {
    if (!shouldReconnect) return;
    window.clearTimeout(reconnectTimer);
    backoffMs = 800;
    openSocket();
  };

  window.addEventListener('online', handleBrowserOnline);

  return {
    connect: (name: string, color: string) => {
      profileName = name;
      profileColor = color;
      shouldReconnect = true;
      openSocket();
    },
    disconnect: () => {
      shouldReconnect = false;
      window.clearTimeout(reconnectTimer);
      window.removeEventListener('online', handleBrowserOnline);
      if (ws) {
        ws.close();
        ws = null;
      }
      callbacks.onStatus('disconnected');
    },
    updateProfile: (name: string, color: string) => {
      profileName = name;
      profileColor = color;
      send({ type: 'player:profile', name, color });
    },
    sendPose: (pose: AvatarPoseData) => {
      const now = performance.now();
      if (now - lastPoseSent < 55) return;
      lastPoseSent = now;
      send({ type: 'player:pose', pose });
    },
    sendChat: (text: string) => {
      send({ type: 'player:chat', text });
    },
    sendEmote: (emote: 'wave' | 'spark' | 'hop') => {
      send({ type: 'player:emote', emote });
    },
    activateTag: () => {
      send({ type: 'tag:activate' });
    },
    exitTag: () => {
      send({ type: 'tag:exit' });
    },
    sendToolUse: (tool: ToolId) => {
      send({ type: 'tool:use', tool });
    },
  };
}
