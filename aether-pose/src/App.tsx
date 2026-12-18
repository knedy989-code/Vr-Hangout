import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Camera,
  CameraOff,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  FlipHorizontal,
  Hand,
  Link2,
  Mic,
  MicOff,
  Moon,
  Send,
  Sparkles,
  Sun,
  Sunrise,
  Tag,
  Users,
  Video,
  Volume2,
  VolumeX,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { createHangoutScene, type HangoutSceneController } from './scene/createScene';
import { createHangoutClient, type HangoutClient } from './network/hangoutClient';
import { createPoseTracker, type PoseTrackerController } from './tracking/poseTracker';
import { createVoiceController, type VoiceController } from './voice/voiceSystem';
import { playTagAlertSound } from './audio/soundEngine';
import { PWAInstallButton } from './components/PWAInstallButton';
import { useOnlineStatus } from './pwa/usePWA';
import {
  AVATAR_COLORS,
  TAG_ARENA_CENTER_X,
  TAG_ARENA_CENTER_Z,
  type CameraPreset,
  type ConnectionStatus,
  type DemoPose,
  type LightingMood,
  type SceneSettings,
  type TagGameState,
  type ToolId,
  type TrackingStats,
} from './types/scene';

const TOOL_LABELS: Record<ToolId, string> = {
  wand: 'Wand',
  bell: 'Bell',
  torch: 'Torch',
  racket: 'Racket',
};

const DEFAULT_SETTINGS: SceneSettings = {
  mood: 'daylight',
  cameraPreset: 'third',
  mirror: true,
  movementScale: 1.15,
  demoPose: 'idle',
  showTrackerPip: true,
};

function makeDefaultName(): string {
  const saved = window.localStorage.getItem('aether_name');
  if (saved && saved.trim().length > 0) return saved;
  return `Skyfarer ${Math.floor(10 + Math.random() * 89)}`;
}

function makeDefaultColor(): string {
  const saved = window.localStorage.getItem('aether_color');
  if (saved && (AVATAR_COLORS as readonly string[]).includes(saved)) return saved;
  return AVATAR_COLORS[0];
}

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const sceneRef = useRef<HangoutSceneController | null>(null);
  const clientRef = useRef<HangoutClient | null>(null);
  const trackerRef = useRef<PoseTrackerController | null>(null);
  const voiceRef = useRef<VoiceController | null>(null);
  const settingsRef = useRef<SceneSettings>(DEFAULT_SETTINGS);
  const joinedRef = useRef(false);
  const connStatusRef = useRef<ConnectionStatus>('disconnected');
  const selfIdRef = useRef<string | null>(null);
  const playerNamesRef = useRef<Map<string, string>>(new Map());
  const lastSpokenDictationRef = useRef<{ text: string; at: number } | null>(null);

  const [joined, setJoined] = useState(false);
  const [name, setName] = useState<string>(makeDefaultName);
  const [color, setColor] = useState<string>(makeDefaultColor);
  const [settings, setSettings] = useState<SceneSettings>(DEFAULT_SETTINGS);
  const [dockOpen, setDockOpen] = useState(true);
  const [dockTab, setDockTab] = useState<'hangout' | 'scene'>('hangout');
  const [chatText, setChatText] = useState('');

  const [connStatus, setConnStatus] = useState<ConnectionStatus>('disconnected');
  const [onlineCount, setOnlineCount] = useState(1);
  const [lobbyOnline, setLobbyOnline] = useState<number>(0);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [tracking, setTracking] = useState<TrackingStats>({
    status: 'off',
    hasPose: false,
    errorMessage: null,
  });
  const [webglError, setWebglError] = useState<string | null>(null);
  const [voiceListening, setVoiceListening] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(true);
  const [interimSpeech, setInterimSpeech] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [equippedTool, setEquippedTool] = useState<ToolId | null>(null);
  const [tagState, setTagState] = useState<TagGameState>({
    active: false,
    taggerId: null,
    cooldownUntil: 0,
  });
  const [taggerLabel, setTaggerLabel] = useState<string | null>(null);
  const isOnline = useOnlineStatus();

  settingsRef.current = settings;
  joinedRef.current = joined;
  connStatusRef.current = connStatus;

  // Initialize Three.js scene once on mount
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const controller = createHangoutScene(mount, settingsRef.current, name, color, {
      onLocalPoseTick: (pose) => {
        clientRef.current?.sendPose(pose);
      },
      onToolEquipChange: (tool) => {
        setEquippedTool(tool);
        if (tool) {
          voiceRef.current?.speak(`Equipped ${TOOL_LABELS[tool]}`);
        }
      },
      onToolUse: (tool) => {
        clientRef.current?.sendToolUse(tool);
      },
      onWebglError: (msg) => {
        setWebglError(msg || null);
      },
    });
    sceneRef.current = controller;

    // Keyboard shortcut H collapses/expands the bottom dock for unobstructed viewing
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'h' || e.key === 'H') {
        setDockOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);

    return () => {
      window.removeEventListener('keydown', onKey);
      trackerRef.current?.stop();
      voiceRef.current?.dispose();
      clientRef.current?.disconnect();
      controller.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push settings updates to the active Three.js scene without recreating the canvas
  useEffect(() => {
    sceneRef.current?.setSettings(settings);
  }, [settings]);

  // Poll the global island server count before pressing Play
  useEffect(() => {
    if (joined || !isOnline) return;
    let active = true;
    const fetchRoom = async () => {
      try {
        const res = await fetch('/api/room');
        if (!res.ok) return;
        const data = (await res.json()) as { online?: number };
        if (active && typeof data.online === 'number') {
          setLobbyOnline(data.online);
        }
      } catch {
        // ignore transient network error
      }
    };
    void fetchRoom();
    const timer = window.setInterval(fetchRoom, 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [joined, isOnline]);

  // Update local preview avatar profile live when customizing name/color before or after joining
  useEffect(() => {
    sceneRef.current?.setLocalProfile(name || 'Traveler', color);
    if (joined) {
      clientRef.current?.updateProfile(name || 'Traveler', color);
    }
  }, [name, color, joined]);

  // Prepare MediaPipe Pose tracker controller
  useEffect(() => {
    trackerRef.current = createPoseTracker({
      onStatus: (status, errorMessage) => {
        setTracking((prev) => ({
          status,
          hasPose: status === 'active' ? prev.hasPose : false,
          errorMessage,
        }));
      },
      onLandmarks: (landmarks) => {
        sceneRef.current?.setLocalLandmarks(landmarks);
        const found = Boolean(landmarks && landmarks.length >= 23);
        setTracking((prev) => (prev.hasPose === found ? prev : { ...prev, hasPose: found }));
      },
      onHands: (hands) => {
        sceneRef.current?.setLocalHands(hands);
      },
    });
    return () => {
      trackerRef.current?.stop();
      trackerRef.current = null;
    };
  }, []);

  const triggerTagMode = () => {
    if (!joinedRef.current) return;
    if (
      clientRef.current &&
      connStatusRef.current === 'connected' &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      clientRef.current.activateTag();
      return;
    }
    // Offline / solo fallback: teleport onto the Tag Baseplate locally
    const localTagState: TagGameState = {
      active: true,
      taggerId: selfIdRef.current ?? 'local',
      cooldownUntil: 0,
    };
    setTagState(localTagState);
    setTaggerLabel(window.localStorage.getItem('aether_name') || 'You');
    sceneRef.current?.setTagState(localTagState, [
      {
        playerId: selfIdRef.current ?? 'local',
        worldX: TAG_ARENA_CENTER_X,
        worldZ: TAG_ARENA_CENTER_Z,
        facingYaw: 0,
      },
    ]);
    playTagAlertSound();
    voiceRef.current?.speak('Tag mode activated on baseplate');
  };

  const exitTagMode = () => {
    if (!joinedRef.current) return;
    if (
      clientRef.current &&
      connStatusRef.current === 'connected' &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      clientRef.current.exitTag();
      return;
    }
    // Offline / solo fallback: return to floating island
    const localTagState: TagGameState = {
      active: false,
      taggerId: null,
      cooldownUntil: 0,
    };
    setTagState(localTagState);
    setTaggerLabel(null);
    sceneRef.current?.setTagState(localTagState, [
      {
        playerId: selfIdRef.current ?? 'local',
        worldX: 0,
        worldZ: 0.85,
        facingYaw: 0,
      },
    ]);
    voiceRef.current?.speak('Returned to the floating island');
  };

  // Prepare AI Voice Listener ("voice" -> TTS toggle, "tag" / "tag again" -> Tag, "leave tag" -> Exit Tag)
  useEffect(() => {
    const controller = createVoiceController({
      onListeningChange: (listening) => setVoiceListening(listening),
      onTtsChange: (enabled) => setTtsEnabled(enabled),
      onInterimTranscript: (text) => setInterimSpeech(text),
      onSpeechChat: (spokenText) => {
        if (!joinedRef.current) return;
        const trimmed = spokenText.trim();
        if (!trimmed) return;
        lastSpokenDictationRef.current = { text: trimmed, at: performance.now() };
        if (
          clientRef.current &&
          connStatusRef.current === 'connected' &&
          (typeof navigator === 'undefined' || navigator.onLine)
        ) {
          clientRef.current.sendChat(trimmed);
        } else {
          sceneRef.current?.showPlayerChat(selfIdRef.current ?? 'local', trimmed);
        }
      },
      onVoiceError: (msg) => setVoiceError(msg),
      onTagCommand: triggerTagMode,
      onExitTagCommand: exitTagMode,
    });
    voiceRef.current = controller;
    return () => {
      controller.dispose();
      voiceRef.current = null;
    };
  }, []);

  const handlePlay = (e?: FormEvent) => {
    e?.preventDefault();
    voiceRef.current?.unlockTts();
    const cleanName = name.trim() || 'Traveler';
    setName(cleanName);
    window.localStorage.setItem('aether_name', cleanName);
    window.localStorage.setItem('aether_color', color);
    setJoined(true);
    sceneRef.current?.setJoined(true, cleanName, color);

    // Connect to the global WebSocket hangout server
    if (!clientRef.current) {
      const knownIds = new Set<string>();
      clientRef.current = createHangoutClient({
        onStatus: (status) => setConnStatus(status),
        onWorldInit: (id, players, chat, serverTagState) => {
          selfIdRef.current = id;
          knownIds.clear();
          playerNamesRef.current.clear();
          players.forEach((p) => {
            knownIds.add(p.id);
            playerNamesRef.current.set(p.id, p.name);
          });
          setOnlineCount(knownIds.size);
          setTagState(serverTagState);
          setTaggerLabel(
            serverTagState.taggerId ? (playerNamesRef.current.get(serverTagState.taggerId) ?? null) : null,
          );
          sceneRef.current?.syncPlayers(id, players, serverTagState);
          const latest = chat[chat.length - 1];
          if (latest && Date.now() - latest.timestamp < 4500) {
            sceneRef.current?.showPlayerChat(latest.playerId, latest.text);
          }
        },
        onPlayerJoined: (player) => {
          knownIds.add(player.id);
          playerNamesRef.current.set(player.id, player.name);
          setOnlineCount(knownIds.size);
          sceneRef.current?.upsertPlayer(player, player.id === selfIdRef.current);
        },
        onPlayerLeft: (playerId) => {
          knownIds.delete(playerId);
          playerNamesRef.current.delete(playerId);
          setOnlineCount(Math.max(1, knownIds.size));
          sceneRef.current?.removePlayer(playerId);
        },
        onPlayerUpdated: (player) => {
          playerNamesRef.current.set(player.id, player.name);
          sceneRef.current?.upsertPlayer(player, player.id === selfIdRef.current);
          setTagState((prev) => {
            if (prev.taggerId === player.id) {
              setTaggerLabel(player.name);
            }
            return prev;
          });
        },
        onPlayerPose: (playerId, pose) => {
          sceneRef.current?.updateRemotePose(playerId, pose);
        },
        onChat: (message) => {
          sceneRef.current?.showPlayerChat(message.playerId, message.text);
          const recent = lastSpokenDictationRef.current;
          const isOwnDictation =
            message.playerId === selfIdRef.current &&
            recent &&
            recent.text === message.text &&
            performance.now() - recent.at < 4500;
          if (!isOwnDictation) {
            voiceRef.current?.speak(`${message.name} says ${message.text}`);
          }
        },
        onEmote: (playerId, emote) => {
          sceneRef.current?.triggerPlayerEmote(playerId, emote);
        },
        onTagState: (nextTagState, teleports, reason, taggerName) => {
          setTagState(nextTagState);
          const resolvedName =
            taggerName ??
            (nextTagState.taggerId ? (playerNamesRef.current.get(nextTagState.taggerId) ?? null) : null);
          setTaggerLabel(resolvedName);
          sceneRef.current?.setTagState(nextTagState, teleports);

          if (reason === 'activated') {
            playTagAlertSound();
            const isSelf = nextTagState.taggerId && nextTagState.taggerId === selfIdRef.current;
            voiceRef.current?.speak(
              isSelf
                ? 'Tag started! You joined first, so you are the tagger!'
                : `Tag started! ${resolvedName ?? 'The first player'} is the tagger!`,
            );
          } else if (reason === 'tagged') {
            playTagAlertSound();
            const isSelf = nextTagState.taggerId && nextTagState.taggerId === selfIdRef.current;
            voiceRef.current?.speak(isSelf ? 'You were tagged! You are it!' : `${resolvedName ?? 'Someone'} is now it!`);
          } else if (reason === 'left' && nextTagState.active && resolvedName) {
            voiceRef.current?.speak(`${resolvedName} is now the tagger`);
          } else if (reason === 'ended') {
            voiceRef.current?.speak('Tag ended. Back on the floating island.');
          }
        },
        onToolUse: (playerId, tool) => {
          sceneRef.current?.triggerRemoteToolUse(playerId, tool);
        },
      });
    }
    clientRef.current.connect(cleanName, color);
  };

  const toggleCamera = async () => {
    const tracker = trackerRef.current;
    const videoEl = videoRef.current;
    const canvasEl = previewCanvasRef.current;
    if (!tracker || !videoEl || !canvasEl) return;

    if (tracker.isRunning()) {
      tracker.stop();
      sceneRef.current?.setLocalLandmarks(null);
      sceneRef.current?.setLocalHands(null);
      return;
    }

    await tracker.start(
      videoEl,
      canvasEl,
      () => settingsRef.current.mirror,
      () => settingsRef.current.showTrackerPip,
    );
  };

  const handleEmote = (emote: 'wave' | 'spark' | 'hop') => {
    sceneRef.current?.triggerLocalEmote(emote);
    clientRef.current?.sendEmote(emote);
    if (tracking.status !== 'active' && emote === 'wave') {
      setSettings((s) => ({ ...s, demoPose: 'wave' }));
    } else if (tracking.status !== 'active' && emote === 'hop') {
      setSettings((s) => ({ ...s, demoPose: 'cheer' }));
    }
  };

  const handleChatSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = chatText.trim();
    if (!trimmed) return;
    if (
      clientRef.current &&
      connStatusRef.current === 'connected' &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      clientRef.current.sendChat(trimmed);
    } else {
      sceneRef.current?.showPlayerChat(selfIdRef.current ?? 'local', trimmed);
      voiceRef.current?.speak(`${name || 'You'} says ${trimmed}`);
    }
    setChatText('');
  };

  const toggleVoiceMic = () => {
    const vc = voiceRef.current;
    if (!vc) return;
    if (vc.isListening()) {
      vc.stopListening();
    } else {
      vc.startListening();
    }
  };

  const toggleTts = () => {
    voiceRef.current?.toggleTts();
  };

  const updateSetting = <K extends keyof SceneSettings>(key: K, value: SceneSettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const setMood = (mood: LightingMood) => updateSetting('mood', mood);
  const setCameraPreset = (cameraPreset: CameraPreset) => {
    updateSetting('cameraPreset', cameraPreset);
    sceneRef.current?.applyCameraPreset(cameraPreset);
  };
  const setDemoPose = (demoPose: DemoPose) => updateSetting('demoPose', demoPose);

  const handleCopyInvite = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  const isSelfTagger = Boolean(
    tagState.active &&
      tagState.taggerId &&
      (tagState.taggerId === selfIdRef.current || tagState.taggerId === 'local'),
  );

  const showPipFrame = joined && tracking.status === 'active' && settings.showTrackerPip;

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#1e293b] select-none">
      {/* Dedicated isolated WebGL mount — React HUD never forces canvas teardown */}
      <div ref={mountRef} className="fixed inset-0 w-full h-full" />

      {/* Hidden off-screen video feed used by MediaPipe (kept rendered so browser does not throttle camera decoding) */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className="fixed -top-[9999px] -left-[9999px] w-[320px] h-[240px] opacity-0 pointer-events-none -z-50"
      />

      {/* Minimal Top-Left Title Badge */}
      <div className="pointer-events-none fixed top-[max(1rem,env(safe-area-inset-top))] left-4 z-20 flex flex-col gap-1.5">
        <div
          className="flex items-center gap-3 px-4 py-2 rounded-xl border border-white/15 shadow-lg"
          style={{ backgroundColor: 'rgba(15, 23, 42, 0.78)' }}
        >
          <span
            className="text-lg font-semibold tracking-tight text-white whitespace-nowrap"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Aether Island
          </span>
          {!isOnline ? (
            <>
              <span aria-hidden="true" className="text-white/30">
                ·
              </span>
              <span className="flex items-center gap-1.5 text-xs font-medium text-amber-300 whitespace-nowrap">
                <WifiOff className="w-3.5 h-3.5" />
                Offline
              </span>
            </>
          ) : joined ? (
            <>
              <span aria-hidden="true" className="text-white/30">
                ·
              </span>
              <span className="flex items-center gap-1.5 text-xs font-medium text-slate-200 whitespace-nowrap tabular-nums">
                <Users className="w-3.5 h-3.5 text-amber-300" />
                {onlineCount} online
              </span>
              {connStatus !== 'connected' && (
                <>
                  <span aria-hidden="true" className="text-white/30">
                    ·
                  </span>
                  <span className="text-xs text-amber-300 whitespace-nowrap">
                    {connStatus === 'connecting' ? 'Joining…' : 'Reconnecting…'}
                  </span>
                </>
              )}
            </>
          ) : (
            <>
              <span aria-hidden="true" className="text-white/30">
                ·
              </span>
              <span className="flex items-center gap-1.5 text-xs font-medium text-slate-200 whitespace-nowrap tabular-nums">
                <Users className="w-3.5 h-3.5 text-amber-300" />
                {lobbyOnline} on island
              </span>
            </>
          )}
          {joined && !ttsEnabled && (
            <>
              <span aria-hidden="true" className="text-white/30">
                ·
              </span>
              <span className="flex items-center gap-1 text-xs font-medium text-slate-400 whitespace-nowrap">
                <VolumeX className="w-3.5 h-3.5" />
                Muted
              </span>
            </>
          )}
        </div>

        {joined && tagState.active && (
          <div
            className="pointer-events-auto flex items-center gap-2.5 self-start px-3.5 py-1.5 rounded-xl border shadow-lg text-xs font-semibold whitespace-nowrap"
            style={{
              backgroundColor: isSelfTagger ? 'rgba(127, 29, 29, 0.88)' : 'rgba(15, 23, 42, 0.82)',
              borderColor: isSelfTagger ? 'rgba(248, 113, 113, 0.65)' : 'rgba(248, 113, 113, 0.35)',
              color: isSelfTagger ? '#fecaca' : '#fca5a5',
            }}
          >
            <Tag className="w-3.5 h-3.5 shrink-0" />
            <span>
              {isSelfTagger
                ? 'Tag Baseplate · You are the Tagger!'
                : `Tag Baseplate · Tagger: ${taggerLabel ?? 'First Player'}`}
            </span>
            <button
              type="button"
              onClick={exitTagMode}
              className="ml-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-white/10 hover:bg-white/20 text-white cursor-pointer transition-colors"
            >
              Exit Tag
            </button>
          </div>
        )}
      </div>

      {/* MediaPipe Pose Preview Canvas (always mounted for ref stability; shown cleanly in bottom-right when tracking) */}
      <div
        className={`fixed right-4 bottom-24 z-20 transition-opacity duration-200 ${
          showPipFrame ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div
          className="rounded-xl overflow-hidden border-2 shadow-2xl"
          style={{
            borderColor: tracking.hasPose ? '#22c55e' : 'rgba(255,255,255,0.28)',
            backgroundColor: '#000',
          }}
        >
          <canvas
            ref={previewCanvasRef}
            width={320}
            height={240}
            className="block w-44 sm:w-52 h-auto"
          />
          <div
            className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-slate-100"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.92)' }}
          >
            <span>{tracking.hasPose ? 'Body locked 1:1' : 'Move hands or step back'}</span>
            <span className="font-mono text-white/60">320×240</span>
          </div>
        </div>
      </div>

      {/* Top-Right PWA Install & Error Notices */}
      <div className="fixed top-[max(1rem,env(safe-area-inset-top))] right-4 z-30 flex flex-col items-end gap-2">
        <PWAInstallButton />
        {(tracking.errorMessage || webglError || voiceError) && (
          <div
            className="max-w-xs px-4 py-2.5 rounded-xl border border-rose-400/40 text-xs text-rose-100 shadow-lg"
            style={{ backgroundColor: 'rgba(69, 10, 26, 0.88)' }}
          >
            {tracking.errorMessage || webglError || voiceError}
          </div>
        )}
      </div>

      {/* --- PRE-JOIN: Floating Start Card anchored bottom-center so the whole island shines --- */}
      {!joined && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-30 w-[min(520px,92vw)]">
          <form
            onSubmit={handlePlay}
            className="rounded-2xl border border-white/15 p-5 shadow-2xl"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.86)' }}
          >
            <div className="flex flex-col gap-1 mb-4">
              <h1
                className="text-2xl font-semibold text-white tracking-tight"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                Hang out on the floating island
              </h1>
              <p className="text-xs text-slate-300">
                Join the global island and move your floating head and hands 1-to-1 with full-body pose tracking.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 mb-4">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={18}
                placeholder="Your name"
                aria-label="Your name"
                className="flex-1 min-w-0 px-3.5 py-2.5 rounded-lg text-sm text-white placeholder-slate-400 border border-white/15 focus:outline-none focus:border-amber-400"
                style={{ backgroundColor: 'rgba(30, 41, 59, 0.85)' }}
              />
              <button
                type="submit"
                className="px-7 py-2.5 rounded-lg text-sm font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap shrink-0"
              >
                Play
              </button>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-400 whitespace-nowrap">Glow color</span>
              <div className="flex items-center gap-2">
                {AVATAR_COLORS.map((hex) => {
                  const selected = hex === color;
                  return (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setColor(hex)}
                      aria-label={`Choose color ${hex}`}
                      className={`w-6 h-6 rounded-full cursor-pointer transition-transform ${
                        selected ? 'scale-115 ring-2 ring-white ring-offset-2 ring-offset-slate-900' : 'hover:scale-110'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
              </div>
            </div>
          </form>
        </div>
      )}

      {/* --- IN-GAME: Collapsible Bottom Control Dock (Zero Mid-Screen Occlusion) --- */}
      {joined && (
        <div
          className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-30 w-[min(920px,95vw)] transition-transform duration-200 ${
            dockOpen ? 'translate-y-0' : 'translate-y-[calc(100%-34px)]'
          }`}
        >
          {/* Collapse / Expand toggle tab */}
          <div className="flex justify-center mb-1">
            <button
              type="button"
              onClick={() => setDockOpen((o) => !o)}
              className="flex items-center gap-1.5 px-3.5 py-1 rounded-t-lg text-[11px] font-medium text-slate-200 hover:text-white border border-b-0 border-white/15 cursor-pointer"
              style={{ backgroundColor: 'rgba(15, 23, 42, 0.84)' }}
            >
              {dockOpen ? (
                <>
                  <ChevronDown className="w-3.5 h-3.5" />
                  Hide Controls
                </>
              ) : (
                <>
                  <ChevronUp className="w-3.5 h-3.5" />
                  Show Controls
                </>
              )}
            </button>
          </div>

          <div
            className="rounded-2xl border border-white/15 shadow-2xl overflow-hidden"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.88)' }}
          >
            {/* Compact Tab Header + Camera Tracking Primary Action */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b border-white/10">
              <div className="flex items-center gap-1 p-0.5 rounded-lg" style={{ backgroundColor: 'rgba(30, 41, 59, 0.8)' }}>
                <button
                  type="button"
                  onClick={() => setDockTab('hangout')}
                  className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                    dockTab === 'hangout' ? 'bg-slate-700 text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Hangout
                </button>
                <button
                  type="button"
                  onClick={() => setDockTab('scene')}
                  className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                    dockTab === 'scene' ? 'bg-slate-700 text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Scene & Tracking
                </button>
              </div>

              <div className="flex items-center gap-2">
                <span className="hidden md:inline text-[11px] text-slate-400 whitespace-nowrap">
                  Swing arms to walk · Turn head to look · Tap AI Mic or Tag anytime
                </span>
                <button
                  type="button"
                  onClick={toggleTts}
                  aria-label={ttsEnabled ? 'Mute built-in TTS' : 'Unmute built-in TTS'}
                  title='Built-in TTS readout (or say "voice" to toggle)'
                  className={`flex items-center justify-center p-1.5 rounded-lg border cursor-pointer ${
                    ttsEnabled
                      ? 'bg-slate-800 border-white/10 text-cyan-300 hover:bg-slate-700'
                      : 'bg-slate-800 border-white/10 text-slate-400 hover:bg-slate-700'
                  }`}
                >
                  {ttsEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={toggleVoiceMic}
                  title='AI voice listener: speak normally to chat ("voice" toggles TTS, "tag" starts Tag)'
                  className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer whitespace-nowrap ${
                    voiceListening
                      ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-200'
                      : 'bg-slate-800 border-white/10 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {voiceListening ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                  {voiceListening ? 'AI Mic' : 'Mic Off'}
                </button>
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-200 hover:bg-slate-700 border border-white/10 cursor-pointer whitespace-nowrap"
                  style={{ backgroundColor: 'rgba(30, 41, 59, 0.7)' }}
                >
                  {copiedInvite ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Link2 className="w-3.5 h-3.5" />
                      Invite
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={toggleCamera}
                  disabled={tracking.status === 'loading'}
                  className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                    tracking.status === 'active'
                      ? 'bg-rose-500 hover:bg-rose-400 text-white'
                      : 'bg-amber-400 hover:bg-amber-300 text-slate-950'
                  }`}
                >
                  {tracking.status === 'active' ? (
                    <>
                      <CameraOff className="w-3.5 h-3.5" />
                      Stop Tracker
                    </>
                  ) : tracking.status === 'loading' ? (
                    <>
                      <Video className="w-3.5 h-3.5" />
                      Starting…
                    </>
                  ) : (
                    <>
                      <Camera className="w-3.5 h-3.5" />
                      Start Body Tracker
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Tab Content */}
            {dockTab === 'hangout' ? (
              <div className="flex flex-col gap-2 px-3.5 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  {/* Chat input -> floating 3D speech bubble */}
                  <form onSubmit={handleChatSubmit} className="flex items-center gap-2 flex-1 min-w-[200px]">
                    <input
                      type="text"
                      value={chatText}
                      onChange={(e) => setChatText(e.target.value)}
                      maxLength={120}
                      placeholder={
                        voiceListening
                          ? interimSpeech
                            ? interimSpeech
                            : 'AI Mic on — speak naturally to chat…'
                          : 'Say hi on the island…'
                      }
                      aria-label="Send floating chat bubble"
                      className="flex-1 min-w-0 px-3 py-1.5 rounded-lg text-xs text-white placeholder-slate-400 border border-white/15 focus:outline-none focus:border-amber-400"
                      style={{ backgroundColor: 'rgba(30, 41, 59, 0.85)' }}
                    />
                    <button
                      type="submit"
                      aria-label="Send message"
                      className="p-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-white cursor-pointer shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </form>

                  {/* Quick Emote & Tag Triggers */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleEmote('wave')}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-100 hover:bg-slate-700 border border-white/10 cursor-pointer whitespace-nowrap"
                      style={{ backgroundColor: 'rgba(30, 41, 59, 0.7)' }}
                    >
                      <Hand className="w-3.5 h-3.5 text-amber-300" />
                      Wave
                    </button>
                    <button
                      type="button"
                      onClick={() => handleEmote('hop')}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-100 hover:bg-slate-700 border border-white/10 cursor-pointer whitespace-nowrap"
                      style={{ backgroundColor: 'rgba(30, 41, 59, 0.7)' }}
                    >
                      Hop
                    </button>
                    <button
                      type="button"
                      onClick={() => handleEmote('spark')}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-100 hover:bg-slate-700 border border-white/10 cursor-pointer whitespace-nowrap"
                      style={{ backgroundColor: 'rgba(30, 41, 59, 0.7)' }}
                    >
                      <Sparkles className="w-3.5 h-3.5 text-cyan-300" />
                      Pulse
                    </button>
                    <button
                      type="button"
                      onClick={triggerTagMode}
                      className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer whitespace-nowrap ${
                        tagState.active
                          ? 'bg-rose-500/25 border-rose-400/55 text-rose-200 hover:bg-rose-500/35'
                          : 'text-slate-100 hover:bg-slate-700 border-white/10'
                      }`}
                      style={tagState.active ? undefined : { backgroundColor: 'rgba(30, 41, 59, 0.7)' }}
                    >
                      <Tag className="w-3.5 h-3.5 text-rose-400" />
                      {tagState.active ? 'Tag Again' : 'Tag'}
                    </button>
                  </div>

                  {/* Camera View Switcher */}
                  <div className="flex items-center gap-1 p-0.5 rounded-lg" style={{ backgroundColor: 'rgba(30, 41, 59, 0.8)' }}>
                    {(
                      [
                        ['third', 'Behind'],
                        ['mirror', 'Mirror'],
                        ['overview', 'Island'],
                      ] as Array<[CameraPreset, string]>
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setCameraPreset(id)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                          settings.cameraPreset === id
                            ? 'bg-slate-700 text-white'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Held Tool & Quick Tool Rack */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-white/10">
                  <div className="flex items-center gap-1.5">
                    <span className="flex items-center gap-1 text-[11px] font-medium text-slate-400 mr-1">
                      <Wrench className="w-3 h-3" />
                      Tools:
                    </span>
                    {(['wand', 'bell', 'torch', 'racket'] as ToolId[]).map((toolId) => {
                      const active = equippedTool === toolId;
                      return (
                        <button
                          key={toolId}
                          type="button"
                          onClick={() => sceneRef.current?.equipTool(active ? null : toolId)}
                          className={`px-2 py-1 rounded-md text-[11px] font-medium border cursor-pointer whitespace-nowrap ${
                            active
                              ? 'bg-amber-400/20 border-amber-400/60 text-amber-200'
                              : 'bg-slate-800/80 border-white/10 text-slate-300 hover:text-white'
                          }`}
                        >
                          {TOOL_LABELS[toolId]}
                        </button>
                      );
                    })}
                  </div>
                  {equippedTool ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => sceneRef.current?.useEquippedTool()}
                        className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-cyan-400 hover:bg-cyan-300 text-slate-950 cursor-pointer whitespace-nowrap"
                      >
                        Use {TOOL_LABELS[equippedTool]} [F]
                      </button>
                      <button
                        type="button"
                        onClick={() => sceneRef.current?.equipTool(null)}
                        className="px-2 py-1 rounded-md text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 border border-white/10 cursor-pointer whitespace-nowrap"
                      >
                        Drop [Q]
                      </button>
                    </div>
                  ) : (
                    <span className="text-[11px] text-slate-400 whitespace-nowrap">
                      Touch props or Shift+Drag hands to move freely
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-4 px-3.5 py-2.5">
                {/* Lighting mood presets */}
                <div className="flex items-center gap-1 p-0.5 rounded-lg" style={{ backgroundColor: 'rgba(30, 41, 59, 0.8)' }}>
                  {(
                    [
                      ['daylight', 'Day', Sun],
                      ['golden', 'Golden', Sunrise],
                      ['twilight', 'Night', Moon],
                    ] as const
                  ).map(([id, label, Icon]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setMood(id)}
                      className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                        settings.mood === id ? 'bg-slate-700 text-white' : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {label}
                    </button>
                  ))}
                </div>

                {/* Mirror & Preview Canvas toggles */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => updateSetting('mirror', !settings.mirror)}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border cursor-pointer whitespace-nowrap ${
                      settings.mirror
                        ? 'bg-amber-400/20 border-amber-400/50 text-amber-200'
                        : 'bg-slate-800 border-white/10 text-slate-300'
                    }`}
                  >
                    <FlipHorizontal className="w-3.5 h-3.5" />
                    Mirror
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSetting('showTrackerPip', !settings.showTrackerPip)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-white/10 text-slate-200 cursor-pointer whitespace-nowrap"
                  >
                    {settings.showTrackerPip ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5" />
                    )}
                    Skeleton
                  </button>
                </div>

                {/* 1-to-1 Movement Range Calibration */}
                <label className="flex items-center gap-2 text-xs text-slate-300 whitespace-nowrap">
                  <span>1:1 Scale</span>
                  <input
                    type="range"
                    min={0.7}
                    max={1.8}
                    step={0.05}
                    value={settings.movementScale}
                    onChange={(e) => updateSetting('movementScale', parseFloat(e.target.value))}
                    className="dock-slider w-24"
                  />
                  <span className="font-mono tabular-nums text-white w-8">
                    {settings.movementScale.toFixed(1)}x
                  </span>
                </label>

                {/* Idle preview gesture switcher (used when camera is off) */}
                {tracking.status !== 'active' && (
                  <div className="flex items-center gap-1">
                    {(['idle', 'wave', 'reach', 'cheer'] as DemoPose[]).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setDemoPose(p)}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium capitalize cursor-pointer ${
                          settings.demoPose === p
                            ? 'bg-slate-700 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
