export interface VoiceControllerCallbacks {
  onListeningChange: (listening: boolean) => void;
  onTtsChange: (enabled: boolean) => void;
  onSpeechChat: (text: string) => void;
  onInterimTranscript?: (text: string) => void;
  onTagCommand: () => void;
  onExitTagCommand?: () => void;
  onVoiceError?: (msg: string | null) => void;
}

export interface VoiceController {
  startListening: () => void;
  stopListening: () => void;
  toggleTts: () => void;
  unlockTts: () => void;
  speak: (text: string, force?: boolean) => void;
  isSupported: () => boolean;
  isListening: () => boolean;
  isTtsEnabled: () => boolean;
  dispose: () => void;
}

const TARGET_SAMPLE_RATE = 16000;
const PRE_ROLL_MS = 380;
const PRE_ROLL_MAX_SAMPLES = Math.floor((TARGET_SAMPLE_RATE * PRE_ROLL_MS) / 1000);
const SILENCE_HANGOVER_MS = 340;
const MAX_CLIP_SAMPLES = Math.floor(TARGET_SAMPLE_RATE * 10);
const MIN_CLIP_SAMPLES = Math.floor(TARGET_SAMPLE_RATE * 0.14);
const PAD_BEFORE_SAMPLES = Math.floor(TARGET_SAMPLE_RATE * 0.14);
const PAD_AFTER_SAMPLES = Math.floor(TARGET_SAMPLE_RATE * 0.12);

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function normalizeForCompare(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isVoiceCommandPhrase(norm: string): boolean {
  if (!norm) return false;
  if (norm === 'voice' || norm === 'voyce') {
    return true;
  }
  return /^(turn\s+(on|off)\s+(the\s+)?(voice|tts)|(voice|tts)\s+(on|off|chat)|(toggle|mute|unmute)\s+(the\s+)?(voice|tts))$/.test(
    norm,
  );
}

function isExitTagCommandPhrase(norm: string): boolean {
  if (!norm) return false;
  if (
    norm === 'leave tag' ||
    norm === 'exit tag' ||
    norm === 'stop tag' ||
    norm === 'end tag' ||
    norm === 'quit tag' ||
    norm === 'leave tech'
  ) {
    return true;
  }
  return (
    /\b(leave|exit|stop|end|quit)\s+(the\s+)?tag(\s+(mode|game))?\b/.test(norm) ||
    /\bback\s+to\s+(the\s+)?island\b/.test(norm)
  );
}

function isTagCommandPhrase(norm: string): boolean {
  if (!norm) return false;
  if (norm === 'tag' || norm === 'tack' || norm === 'tagged') {
    return true;
  }
  if (
    /\b(play|start|join|restart|replay)\s+(a\s+|the\s+)?tag(\s+(mode|game))?\b/.test(norm) ||
    /\btag\s+(mode|game|again)\b/.test(norm)
  ) {
    return true;
  }
  const words = norm.split(' ');
  return words.length <= 3 && words.includes('tag');
}

function resampleTo16k(input: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === TARGET_SAMPLE_RATE) {
    return new Float32Array(input);
  }
  const ratio = sourceRate / TARGET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = srcIdx - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

function computeRms(samples: Float32Array): { rms: number; peak: number } {
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const abs = Math.abs(s);
    if (abs > peak) peak = abs;
    sumSq += s * s;
  }
  return {
    rms: Math.sqrt(sumSq / Math.max(1, samples.length)),
    peak,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function floatToPcm16Base64(samples: Float32Array, gain = 2.0): string {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples.length; i++) {
    const scaled = Math.max(-1, Math.min(1, samples[i] * gain));
    const int16 = scaled < 0 ? Math.round(scaled * 32768) : Math.round(scaled * 32767);
    view.setInt16(i * 2, int16, true);
  }
  return bytesToBase64(new Uint8Array(buf));
}

function encodeTrimmedWavBase64(chunks: Float32Array[], trimThreshold: number): string | null {
  let totalRaw = 0;
  for (let c = 0; c < chunks.length; c++) {
    totalRaw += chunks[c].length;
  }
  if (totalRaw < MIN_CLIP_SAMPLES) return null;

  const flat = new Float32Array(totalRaw);
  let writePos = 0;
  for (let c = 0; c < chunks.length; c++) {
    flat.set(chunks[c], writePos);
    writePos += chunks[c].length;
  }

  const windowSize = 320;
  let firstActive = -1;
  let lastActive = -1;
  for (let i = 0; i < flat.length; i += windowSize) {
    const end = Math.min(flat.length, i + windowSize);
    let sumSq = 0;
    for (let j = i; j < end; j++) {
      sumSq += flat[j] * flat[j];
    }
    const wRms = Math.sqrt(sumSq / (end - i));
    if (wRms >= trimThreshold) {
      if (firstActive === -1) firstActive = i;
      lastActive = end;
    }
  }

  if (firstActive === -1 || lastActive <= firstActive) {
    return null;
  }

  const startIdx = Math.max(0, firstActive - PAD_BEFORE_SAMPLES);
  const endIdx = Math.min(flat.length, lastActive + PAD_AFTER_SAMPLES);
  const totalSamples = endIdx - startIdx;
  if (totalSamples < MIN_CLIP_SAMPLES) {
    return null;
  }

  let clipPeak = 0;
  let sumSq = 0;
  for (let i = startIdx; i < endIdx; i++) {
    const v = flat[i];
    const abs = Math.abs(v);
    if (abs > clipPeak) clipPeak = abs;
    sumSq += v * v;
  }
  const clipRms = Math.sqrt(sumSq / totalSamples);
  if (clipPeak < 0.018 || clipRms < 0.005) {
    return null;
  }

  const gain = Math.min(4.5, Math.max(1, 0.7 / Math.max(clipPeak, 1e-4)));
  const dataByteLength = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, TARGET_SAMPLE_RATE, true);
  view.setUint32(28, TARGET_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = startIdx; i < endIdx; i++) {
    const scaled = Math.max(-1, Math.min(1, flat[i] * gain));
    const int16 = scaled < 0 ? Math.round(scaled * 32768) : Math.round(scaled * 32767);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return bytesToBase64(new Uint8Array(buffer));
}

function joinTranscriptParts(parts: string[]): string {
  let combined = '';
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (!combined) {
      combined = p;
    } else if (/^\s/.test(p) || /\s$/.test(combined) || /^[,.;!?']/.test(p)) {
      combined += p;
    } else {
      combined += ` ${p}`;
    }
  }
  return combined.replace(/\s+/g, ' ').trim();
}

/**
 * Low-latency streaming AI Voice Listener + Built-in TTS Controller.
 * - Built-in browser TTS is ON by default (0ms latency, works offline) and toggled via "voice" or the speaker button.
 * - Streams foreground-gated 16kHz PCM audio in real time over /ws/transcribe (gemini-3.5-transcribe-live)
 *   for near-instant speech-to-chat and voice commands ("tag", "leave tag", "voice").
 * - Falls back automatically to /api/transcribe if the live WebSocket disconnects.
 */
export function createVoiceController(callbacks: VoiceControllerCallbacks): VoiceController {
  let shouldListen = false;
  let listening = false;
  let ttsEnabled = true;
  let disposed = false;

  let mediaStream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let highpassNode: BiquadFilterNode | null = null;
  let processorNode: ScriptProcessorNode | null = null;
  let silentGainNode: GainNode | null = null;

  // Live streaming WebSocket state
  let liveWs: WebSocket | null = null;
  let liveReconnectTimer = 0;

  // VAD & buffering state
  let preRollQueue: Float32Array[] = [];
  let preRollSamples = 0;
  let speechChunks: Float32Array[] = [];
  let speechSamples = 0;
  let speechActive = false;
  let lastSpeechAt = 0;
  let noiseFloor = 0.0045;
  let calibrationFrames = 0;
  let consecutiveVoiceFrames = 0;
  let voicedFramesInClip = 0;
  let maxVoicedRmsInClip = 0;

  // Live utterance assembly state
  let liveTranscriptParts: string[] = [];
  let liveInterimText = '';
  let awaitingTurnFlush = false;
  let turnFlushTimer = 0;
  let commandConsumedThisTurn = false;
  let streamingActiveUtterance = false;

  // Fallback HTTP upload queue
  let pendingFallbackRequests = 0;
  let uploadChain: Promise<void> = Promise.resolve();

  // Command debounce & TTS echo guard
  let lastVoiceToggleAt = 0;
  let lastTagTriggerAt = 0;
  let lastExitTagAt = 0;
  let lastTtsNormalized = '';
  let lastTtsAt = 0;

  const unlockTts = () => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      synth.resume?.();
      if (!synth.speaking) {
        const primer = new SpeechSynthesisUtterance(' ');
        primer.volume = 0;
        primer.rate = 2;
        synth.speak(primer);
      }
    } catch {
      // ignore
    }
  };

  const speak = (text: string, force = false) => {
    if ((!ttsEnabled && !force) || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }
    const clean = text.trim();
    if (!clean) return;
    lastTtsNormalized = normalizeForCompare(clean);
    lastTtsAt = performance.now();
    try {
      const synth = window.speechSynthesis;
      synth.resume?.();
      synth.cancel();
      const utter = new SpeechSynthesisUtterance(clean);
      utter.rate = 1.05;
      utter.pitch = 1.0;
      utter.onend = () => {
        lastTtsAt = performance.now();
      };
      synth.speak(utter);
    } catch {
      // Ignore synthesis failure on unsupported devices
    }
  };

  const toggleVoiceMode = () => {
    ttsEnabled = !ttsEnabled;
    callbacks.onTtsChange(ttsEnabled);
    if (ttsEnabled) {
      speak('Voice readout enabled', true);
    } else {
      speak('Voice readout muted', true);
    }
  };

  const isSpeakerEcho = (norm: string): boolean => {
    if (!norm || !lastTtsNormalized) return false;
    if (performance.now() - lastTtsAt > 4800) return false;
    return (
      norm === lastTtsNormalized ||
      norm === 'voice readout enabled' ||
      norm === 'voice readout muted' ||
      norm === 'voice chat enabled' ||
      norm === 'voice chat disabled' ||
      (norm.length >= 6 && lastTtsNormalized.includes(norm))
    );
  };

  const tryMatchAndRunCommand = (rawText: string, allowBroadTag: boolean): boolean => {
    const norm = normalizeForCompare(rawText);
    if (!norm) return false;
    if (isSpeakerEcho(norm)) return true;

    const now = performance.now();

    if (isVoiceCommandPhrase(norm)) {
      if (now - lastVoiceToggleAt > 1200) {
        lastVoiceToggleAt = now;
        toggleVoiceMode();
      }
      return true;
    }

    if (isExitTagCommandPhrase(norm)) {
      if (now - lastExitTagAt > 1500) {
        lastExitTagAt = now;
        callbacks.onExitTagCommand?.();
      }
      return true;
    }

    const exactOrClearTag =
      norm === 'tag' ||
      norm === 'play tag' ||
      norm === 'start tag' ||
      norm === 'tag again' ||
      norm === 'tag mode';
    if (exactOrClearTag || (allowBroadTag && isTagCommandPhrase(norm))) {
      if (now - lastTagTriggerAt > 1600) {
        lastTagTriggerAt = now;
        callbacks.onTagCommand();
      }
      return true;
    }

    return false;
  };

  const handleCompletedUtterance = (rawText: string) => {
    const clean = rawText.replace(/[\r\n\t]/g, ' ').trim();
    if (!clean) return;

    const norm = normalizeForCompare(clean);
    if (!norm || isSpeakerEcho(norm)) return;

    if (tryMatchAndRunCommand(clean, true)) {
      return;
    }

    callbacks.onSpeechChat(clean.slice(0, 120));
  };

  const updateStatusLabel = () => {
    if (!listening) {
      callbacks.onInterimTranscript?.('');
      return;
    }
    const livePreview = joinTranscriptParts([
      joinTranscriptParts(liveTranscriptParts),
      liveInterimText,
    ]);
    if (livePreview && !commandConsumedThisTurn) {
      callbacks.onInterimTranscript?.(`Hearing: “${livePreview}”`);
    } else if (speechActive) {
      callbacks.onInterimTranscript?.('Hearing you…');
    } else if (awaitingTurnFlush || pendingFallbackRequests > 0) {
      callbacks.onInterimTranscript?.('Sending…');
    } else {
      callbacks.onInterimTranscript?.('');
    }
  };

  const flushLiveUtterance = () => {
    window.clearTimeout(turnFlushTimer);
    awaitingTurnFlush = false;

    const finalText = joinTranscriptParts(liveTranscriptParts);
    const fallbackInterim = liveInterimText.trim();
    const textToSend = finalText || fallbackInterim;

    const wasConsumed = commandConsumedThisTurn;
    liveTranscriptParts = [];
    liveInterimText = '';
    commandConsumedThisTurn = false;
    updateStatusLabel();

    if (!wasConsumed && textToSend) {
      handleCompletedUtterance(textToSend);
    }
  };

  const scheduleTurnFlush = (delayMs: number) => {
    window.clearTimeout(turnFlushTimer);
    turnFlushTimer = window.setTimeout(() => {
      flushLiveUtterance();
    }, delayMs);
  };

  const closeLiveSocket = () => {
    window.clearTimeout(liveReconnectTimer);
    window.clearTimeout(turnFlushTimer);
    if (liveWs) {
      liveWs.onopen = null;
      liveWs.onmessage = null;
      liveWs.onerror = null;
      liveWs.onclose = null;
      try {
        liveWs.close();
      } catch {
        // ignore
      }
      liveWs = null;
    }
  };

  const connectLiveSocket = () => {
    if (disposed || !shouldListen || typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (
      liveWs &&
      (liveWs.readyState === WebSocket.OPEN || liveWs.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/transcribe`);
    liveWs = ws;

    ws.onopen = () => {
      if (ws !== liveWs || disposed) return;
      callbacks.onVoiceError?.(null);
    };

    ws.onmessage = (event) => {
      if (ws !== liveWs || disposed) return;
      let msg: { type?: string; text?: string; error?: string };
      try {
        msg = JSON.parse(String(event.data)) as { type?: string; text?: string; error?: string };
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        callbacks.onVoiceError?.(null);
        return;
      }

      if (msg.type === 'error') {
        if (msg.error) callbacks.onVoiceError?.(msg.error);
        return;
      }

      if (msg.type === 'interim' && typeof msg.text === 'string') {
        liveInterimText = msg.text;
        const combined = joinTranscriptParts([joinTranscriptParts(liveTranscriptParts), liveInterimText]);
        if (!commandConsumedThisTurn && combined && tryMatchAndRunCommand(combined, false)) {
          commandConsumedThisTurn = true;
          liveTranscriptParts = [];
          liveInterimText = '';
          window.clearTimeout(turnFlushTimer);
          awaitingTurnFlush = false;
        }
        updateStatusLabel();
        return;
      }

      if (msg.type === 'transcript' && typeof msg.text === 'string') {
        const piece = msg.text;
        if (!commandConsumedThisTurn) {
          liveTranscriptParts.push(piece);
          liveInterimText = '';
          const combined = joinTranscriptParts(liveTranscriptParts);
          if (combined && tryMatchAndRunCommand(combined, true)) {
            commandConsumedThisTurn = true;
            liveTranscriptParts = [];
            liveInterimText = '';
            window.clearTimeout(turnFlushTimer);
            awaitingTurnFlush = false;
            updateStatusLabel();
            return;
          }
        }
        updateStatusLabel();
        if (awaitingTurnFlush && !speechActive) {
          scheduleTurnFlush(90);
        }
        return;
      }

      if (msg.type === 'turnComplete') {
        if (awaitingTurnFlush || (!speechActive && (liveTranscriptParts.length > 0 || liveInterimText))) {
          flushLiveUtterance();
        }
      }
    };

    ws.onerror = () => {
      // Handled by onclose + HTTP fallback
    };

    ws.onclose = () => {
      if (ws === liveWs) {
        liveWs = null;
      }
      if (!disposed && shouldListen) {
        window.clearTimeout(liveReconnectTimer);
        liveReconnectTimer = window.setTimeout(connectLiveSocket, 900);
      }
    };
  };

  const sendLiveAudioChunk = (samples: Float32Array) => {
    if (!liveWs || liveWs.readyState !== WebSocket.OPEN) return false;
    try {
      const b64 = floatToPcm16Base64(samples, 2.0);
      liveWs.send(JSON.stringify({ type: 'audio', data: b64 }));
      return true;
    } catch {
      return false;
    }
  };

  const enqueueHttpFallback = (chunks: Float32Array[], trimThreshold: number) => {
    const audioBase64 = encodeTrimmedWavBase64(chunks, trimThreshold);
    if (!audioBase64) {
      updateStatusLabel();
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      callbacks.onVoiceError?.('AI listening requires an internet connection.');
      updateStatusLabel();
      return;
    }

    pendingFallbackRequests += 1;
    updateStatusLabel();

    uploadChain = uploadChain
      .then(async () => {
        if (disposed) return;
        const response = await fetch('/api/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64,
            mimeType: 'audio/wav',
          }),
        });

        const payload = (await response.json().catch(() => ({}))) as {
          transcript?: string;
          error?: string;
        };

        if (!response.ok) {
          throw new Error(payload.error || 'AI listening failed.');
        }

        callbacks.onVoiceError?.(null);
        const transcript = typeof payload.transcript === 'string' ? payload.transcript.trim() : '';
        if (transcript && !disposed) {
          handleCompletedUtterance(transcript);
        }
      })
      .catch((err: unknown) => {
        if (!disposed) {
          const msg = err instanceof Error ? err.message : 'AI listening error.';
          callbacks.onVoiceError?.(msg);
        }
      })
      .finally(() => {
        pendingFallbackRequests = Math.max(0, pendingFallbackRequests - 1);
        if (!disposed) {
          updateStatusLabel();
        }
      });
  };

  const resetCaptureBuffers = () => {
    preRollQueue = [];
    preRollSamples = 0;
    speechChunks = [];
    speechSamples = 0;
    speechActive = false;
    consecutiveVoiceFrames = 0;
    voicedFramesInClip = 0;
    maxVoicedRmsInClip = 0;
    streamingActiveUtterance = false;
  };

  const pushPreRoll = (chunk: Float32Array) => {
    preRollQueue.push(chunk);
    preRollSamples += chunk.length;
    while (preRollSamples > PRE_ROLL_MAX_SAMPLES && preRollQueue.length > 1) {
      const removed = preRollQueue.shift();
      if (removed) preRollSamples -= removed.length;
    }
  };

  const cleanupAudioPipeline = () => {
    closeLiveSocket();
    if (processorNode) {
      processorNode.onaudioprocess = null;
      try {
        processorNode.disconnect();
      } catch {
        // ignore
      }
      processorNode = null;
    }
    if (highpassNode) {
      try {
        highpassNode.disconnect();
      } catch {
        // ignore
      }
      highpassNode = null;
    }
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {
        // ignore
      }
      sourceNode = null;
    }
    if (silentGainNode) {
      try {
        silentGainNode.disconnect();
      } catch {
        // ignore
      }
      silentGainNode = null;
    }
    if (audioCtx) {
      try {
        void audioCtx.close();
      } catch {
        // ignore
      }
      audioCtx = null;
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      mediaStream = null;
    }
    liveTranscriptParts = [];
    liveInterimText = '';
    awaitingTurnFlush = false;
    commandConsumedThisTurn = false;
    resetCaptureBuffers();
  };

  const startCapture = async () => {
    if (listening || disposed) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      shouldListen = false;
      callbacks.onListeningChange(false);
      callbacks.onVoiceError?.('AI voice requires an internet connection.');
      return;
    }

    const AudioCtx = getAudioContextCtor();
    if (!navigator.mediaDevices?.getUserMedia || !AudioCtx) {
      shouldListen = false;
      callbacks.onListeningChange(false);
      callbacks.onVoiceError?.('Microphone capture is not supported in this browser.');
      return;
    }

    // Open streaming Live AI WebSocket in parallel with mic startup
    connectLiveSocket();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });

      if (!shouldListen || disposed) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      mediaStream = stream;
      let ctx: AudioContext;
      try {
        ctx = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
      } catch {
        ctx = new AudioCtx();
      }
      audioCtx = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const source = ctx.createMediaStreamSource(stream);
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 105;
      highpass.Q.value = 0.707;

      const processor = ctx.createScriptProcessor(1024, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      sourceNode = source;
      highpassNode = highpass;
      processorNode = processor;
      silentGainNode = silentGain;

      noiseFloor = 0.0045;
      calibrationFrames = 0;
      resetCaptureBuffers();
      listening = true;
      callbacks.onListeningChange(true);
      callbacks.onVoiceError?.(null);
      updateStatusLabel();

      processor.onaudioprocess = (event) => {
        if (!shouldListen || !listening || disposed) return;

        // Avoid capturing our own TTS readout
        const ttsPlaying =
          typeof window !== 'undefined' &&
          'speechSynthesis' in window &&
          window.speechSynthesis.speaking;
        const justFinishedTts = lastTtsAt > 0 && performance.now() - lastTtsAt < 500;
        if (ttsPlaying || justFinishedTts) {
          if (speechActive) {
            speechActive = false;
            speechChunks = [];
            speechSamples = 0;
            consecutiveVoiceFrames = 0;
            streamingActiveUtterance = false;
            updateStatusLabel();
          }
          return;
        }

        const raw = event.inputBuffer.getChannelData(0);
        const downsampled = resampleTo16k(raw, ctx.sampleRate);
        const { rms } = computeRms(downsampled);

        // Quick ~220ms ambient calibration
        if (calibrationFrames < 7) {
          calibrationFrames += 1;
          const clampedRms = Math.min(0.032, Math.max(0.0022, rms));
          noiseFloor = noiseFloor * 0.7 + clampedRms * 0.3;
          pushPreRoll(downsampled);
          return;
        }

        const onsetThreshold = Math.max(0.011, noiseFloor * 2.85);
        const sustainThreshold = Math.max(0.0075, noiseFloor * 2.0);
        const now = performance.now();

        if (!speechActive) {
          if (rms > onsetThreshold) {
            consecutiveVoiceFrames += 1;
          } else {
            consecutiveVoiceFrames = 0;
            const boundedSample = Math.min(rms, noiseFloor * 2.0);
            noiseFloor = Math.min(0.032, Math.max(0.0025, noiseFloor * 0.96 + boundedSample * 0.04));
          }

          pushPreRoll(downsampled);

          // 2 sustained frames opens gate cleanly (~42–120ms) so short words like "tag" always pass
          if (consecutiveVoiceFrames >= 2) {
            speechActive = true;
            awaitingTurnFlush = false;
            commandConsumedThisTurn = false;
            liveTranscriptParts = [];
            liveInterimText = '';
            window.clearTimeout(turnFlushTimer);

            lastSpeechAt = now;
            speechChunks = [...preRollQueue];
            speechSamples = preRollSamples;
            voicedFramesInClip = consecutiveVoiceFrames;
            maxVoicedRmsInClip = rms;

            // Stream pre-roll immediately to Gemini Live
            let streamOk = Boolean(liveWs && liveWs.readyState === WebSocket.OPEN);
            if (streamOk) {
              for (let i = 0; i < preRollQueue.length; i++) {
                if (!sendLiveAudioChunk(preRollQueue[i])) {
                  streamOk = false;
                  break;
                }
              }
            }
            streamingActiveUtterance = streamOk;

            preRollQueue = [];
            preRollSamples = 0;
            consecutiveVoiceFrames = 0;
            updateStatusLabel();
          }
          return;
        }

        // Foreground speech active: stream live & buffer fallback
        speechChunks.push(downsampled);
        speechSamples += downsampled.length;
        if (streamingActiveUtterance) {
          if (!sendLiveAudioChunk(downsampled)) {
            streamingActiveUtterance = false;
          }
        }

        if (rms > sustainThreshold) {
          lastSpeechAt = now;
          voicedFramesInClip += 1;
          if (rms > maxVoicedRmsInClip) maxVoicedRmsInClip = rms;
        }

        const silenceExceeded = now - lastSpeechAt >= SILENCE_HANGOVER_MS;
        const maxClipReached = speechSamples >= MAX_CLIP_SAMPLES;

        if (silenceExceeded || maxClipReached) {
          const finishedChunks = speechChunks;
          const hadRealSpeech = voicedFramesInClip >= 2 && maxVoicedRmsInClip >= onsetThreshold;
          const wasStreaming = streamingActiveUtterance;

          speechActive = false;
          speechChunks = [];
          speechSamples = 0;
          voicedFramesInClip = 0;
          maxVoicedRmsInClip = 0;
          consecutiveVoiceFrames = 0;
          streamingActiveUtterance = false;

          if (!hadRealSpeech) {
            liveTranscriptParts = [];
            liveInterimText = '';
            commandConsumedThisTurn = false;
            updateStatusLabel();
            return;
          }

          if (wasStreaming && liveWs && liveWs.readyState === WebSocket.OPEN) {
            if (commandConsumedThisTurn) {
              // Already executed command on live interim — just end stream cleanly
              try {
                liveWs.send(JSON.stringify({ type: 'end' }));
              } catch {
                // ignore
              }
              commandConsumedThisTurn = false;
              liveTranscriptParts = [];
              liveInterimText = '';
              updateStatusLabel();
            } else {
              awaitingTurnFlush = true;
              updateStatusLabel();
              try {
                liveWs.send(JSON.stringify({ type: 'end' }));
              } catch {
                awaitingTurnFlush = false;
                enqueueHttpFallback(finishedChunks, sustainThreshold * 0.8);
                return;
              }
              // Flush swiftly when turnComplete/transcript arrives, or within 520ms max
              scheduleTurnFlush(520);
            }
          } else {
            enqueueHttpFallback(finishedChunks, sustainThreshold * 0.8);
          }
        }
      };

      source.connect(highpass);
      highpass.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);
    } catch (err: unknown) {
      cleanupAudioPipeline();
      shouldListen = false;
      listening = false;
      callbacks.onListeningChange(false);

      const errName = (err as { name?: string })?.name;
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        callbacks.onVoiceError?.('Microphone permission denied. Allow mic access and click AI Mic.');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        callbacks.onVoiceError?.('No microphone found on this device.');
      } else {
        callbacks.onVoiceError?.('Could not start microphone for AI listening.');
      }
    }
  };

  return {
    startListening: () => {
      unlockTts();
      shouldListen = true;
      void startCapture();
    },
    stopListening: () => {
      shouldListen = false;
      if (speechActive && speechChunks.length > 0 && voicedFramesInClip >= 2) {
        const trailingChunks = speechChunks;
        const trimThresh = Math.max(0.0065, noiseFloor * 1.8);
        const wasStreaming = streamingActiveUtterance;
        speechActive = false;
        speechChunks = [];
        speechSamples = 0;
        if (wasStreaming && liveWs && liveWs.readyState === WebSocket.OPEN) {
          try {
            liveWs.send(JSON.stringify({ type: 'end' }));
          } catch {
            // ignore
          }
          const pendingText = joinTranscriptParts([
            joinTranscriptParts(liveTranscriptParts),
            liveInterimText,
          ]);
          if (pendingText && !commandConsumedThisTurn) {
            handleCompletedUtterance(pendingText);
          }
        } else {
          enqueueHttpFallback(trailingChunks, trimThresh);
        }
      }
      cleanupAudioPipeline();
      listening = false;
      callbacks.onListeningChange(false);
      updateStatusLabel();
      callbacks.onVoiceError?.(null);
    },
    toggleTts: () => {
      unlockTts();
      toggleVoiceMode();
    },
    unlockTts,
    speak,
    isSupported: () =>
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      Boolean(getAudioContextCtor()),
    isListening: () => listening,
    isTtsEnabled: () => ttsEnabled,
    dispose: () => {
      disposed = true;
      shouldListen = false;
      listening = false;
      cleanupAudioPipeline();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
    },
  };
}
