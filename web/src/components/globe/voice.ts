/** Browser voice helpers: MediaRecorder capture + Web Speech API live transcript + PCM16 export for Amazon Transcribe. */

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

export function speechRecognitionSupported(): boolean {
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export interface VoiceSession {
  stop: () => Promise<{ transcript: string; audioBase64?: string; mimeType?: string }>;
  cancel: () => void;
}

export async function startVoiceSession(onTranscript: (text: string) => void): Promise<VoiceSession> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream);
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  recorder.start(250);

  let finalText = '';
  let interim = '';
  let recognition: SpeechRecognitionLike | null = null;
  const w = window as unknown as Record<string, new () => SpeechRecognitionLike>;
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  let stopped = false;
  if (Ctor) {
    recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    recognition.onresult = (ev) => {
      interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const r = ev.results[i];
        if (r.isFinal) finalText += `${r[0].transcript.trim()}. `;
        else interim += r[0].transcript;
      }
      onTranscript(`${finalText}${interim}`.trim());
    };
    recognition.onerror = () => {};
    recognition.onend = () => {
      if (!stopped) {
        try {
          recognition?.start();
        } catch {
          /* already running */
        }
      }
    };
    try {
      recognition.start();
    } catch {
      recognition = null;
    }
  }

  const cleanup = () => {
    stopped = true;
    try {
      recognition?.stop();
    } catch {
      /* ignore */
    }
    stream.getTracks().forEach((t) => t.stop());
  };

  return {
    cancel: () => {
      cleanup();
      if (recorder.state !== 'inactive') recorder.stop();
    },
    stop: () =>
      new Promise((resolve) => {
        recorder.onstop = async () => {
          cleanup();
          const transcript = `${finalText}${interim}`.trim();
          try {
            const blob = new Blob(chunks, { type: recorder.mimeType });
            const pcm = await toPcm16(blob);
            resolve({ transcript, audioBase64: pcm, mimeType: 'audio/pcm;rate=16000' });
          } catch {
            resolve({ transcript });
          }
        };
        if (recorder.state !== 'inactive') recorder.stop();
        else resolve({ transcript: `${finalText}${interim}`.trim() });
      }),
  };
}

/** Decodes the recording and resamples it to 16 kHz mono signed 16-bit PCM (base64), which Transcribe streaming accepts. */
async function toPcm16(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const ac = new AudioContext();
  const decoded = await ac.decodeAudioData(buf);
  void ac.close();
  const targetRate = 16000;
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * targetRate), targetRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start();
  const rendered = await offline.startRendering();
  const data = rendered.getChannelData(0);
  const out = new Int16Array(data.length);
  for (let i = 0; i < data.length; i += 1) {
    const s = Math.max(-1, Math.min(1, data[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(out.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Reads text aloud: Amazon Polly (via /api/globe/speak) when live, else the browser's speechSynthesis. */
export async function speakText(text: string, signal: { cancelled: boolean }, onAudio?: (a: HTMLAudioElement | null) => void): Promise<'polly' | 'browser'> {
  try {
    const res = await fetch('/api/globe/speak', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (res.ok && (res.headers.get('content-type') ?? '').includes('audio')) {
      const url = URL.createObjectURL(await res.blob());
      const audio = new Audio(url);
      onAudio?.(audio);
      await new Promise<void>((resolve) => {
        audio.onended = () => resolve();
        audio.onerror = () => resolve();
        void audio.play().catch(() => resolve());
      });
      URL.revokeObjectURL(url);
      onAudio?.(null);
      return 'polly';
    }
  } catch {
    /* fall through to browser voice */
  }
  if (signal.cancelled || !('speechSynthesis' in window)) return 'browser';
  await new Promise<void>((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    const voices = window.speechSynthesis.getVoices();
    const preferred =
      voices.find((v) => /Samantha|Google US English|Aria|Jenny|Ava/i.test(v.name)) ?? voices.find((v) => v.lang.startsWith('en'));
    if (preferred) u.voice = preferred;
    u.rate = 0.98;
    u.pitch = 1.02;
    u.onend = () => resolve();
    u.onerror = () => resolve();
    window.speechSynthesis.speak(u);
  });
  return 'browser';
}
