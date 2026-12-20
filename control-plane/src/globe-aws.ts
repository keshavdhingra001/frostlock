/**
 * Snow Globe — live AWS adapters (Amazon Transcribe, Bedrock Converse, Polly).
 * Every function throws on failure; callers fall back to the deterministic path and
 * report which path actually ran.
 */

export function globeLiveEnabled(): boolean {
  if (process.env.FROSTLOCK_AWS_LIVE !== 'true') return false;
  return Boolean(
    (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) ||
      process.env.AWS_PROFILE ||
      process.env.AWS_WEB_IDENTITY_TOKEN_FILE ||
      process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI ||
      process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI,
  );
}

export function globeRegion(): string {
  return process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1';
}

export function bedrockModelId(): string {
  return process.env.FROSTLOCK_BEDROCK_MODEL_ID ?? 'us.amazon.nova-pro-v1:0';
}

/** Bedrock Converse with a single user turn; returns the model's text. */
export async function bedrockConverse(system: string, user: string, maxTokens = 1200): Promise<string> {
  const { BedrockRuntimeClient, ConverseCommand } = await import('@aws-sdk/client-bedrock-runtime');
  const client = new BedrockRuntimeClient({ region: globeRegion() });
  const out = await client.send(
    new ConverseCommand({
      modelId: bedrockModelId(),
      system: [{ text: system }],
      messages: [{ role: 'user', content: [{ text: user }] }],
      inferenceConfig: { maxTokens, temperature: 0.2 },
    }),
    { abortSignal: AbortSignal.timeout(20_000) },
  );
  const text = (out.output?.message?.content ?? [])
    .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
    .join('');
  if (!text.trim()) throw new Error('Bedrock returned empty content');
  return text;
}

/** Extracts the first JSON object from model text (tolerates ```json fences). */
export function extractJson<T>(text: string): T {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('No JSON object in model output');
  return JSON.parse(text.slice(start, end + 1)) as T;
}

/** Amazon Polly neural TTS -> MP3 bytes. */
export async function pollySpeak(text: string): Promise<Buffer> {
  const { PollyClient, SynthesizeSpeechCommand } = await import('@aws-sdk/client-polly');
  const client = new PollyClient({ region: globeRegion() });
  const out = await client.send(
    new SynthesizeSpeechCommand({
      Text: text.slice(0, 2900),
      OutputFormat: 'mp3',
      VoiceId: (process.env.FROSTLOCK_POLLY_VOICE ?? 'Ruth') as never,
      Engine: 'neural',
    }),
    { abortSignal: AbortSignal.timeout(20_000) },
  );
  if (!out.AudioStream) throw new Error('Polly returned no audio');
  const bytes = await out.AudioStream.transformToByteArray();
  return Buffer.from(bytes);
}

/**
 * Amazon Transcribe streaming. Accepts 16 kHz mono PCM16 (the browser downsamples the
 * MediaRecorder capture) or ogg-opus / flac.
 */
export async function transcribeAudio(audio: Buffer, mimeType: string): Promise<string> {
  const { TranscribeStreamingClient, StartStreamTranscriptionCommand } = await import(
    '@aws-sdk/client-transcribe-streaming'
  );
  const lower = mimeType.toLowerCase();
  const encoding = lower.includes('ogg') ? 'ogg-opus' : lower.includes('flac') ? 'flac' : lower.includes('pcm') || lower.includes('l16') ? 'pcm' : null;
  if (!encoding) throw new Error(`Unsupported audio encoding for Transcribe streaming: ${mimeType}`);
  const rateMatch = lower.match(/rate=(\d+)/);
  const sampleRate = rateMatch ? Number(rateMatch[1]) : encoding === 'ogg-opus' ? 48000 : 16000;
  const client = new TranscribeStreamingClient({ region: globeRegion() });
  const chunkSize = encoding === 'pcm' ? 3200 : 8192;
  async function* audioStream() {
    for (let i = 0; i < audio.length; i += chunkSize) {
      yield { AudioEvent: { AudioChunk: new Uint8Array(audio.subarray(i, i + chunkSize)) } };
    }
  }
  const resp = await client.send(
    new StartStreamTranscriptionCommand({
      LanguageCode: 'en-US',
      MediaEncoding: encoding,
      MediaSampleRateHertz: sampleRate,
      AudioStream: audioStream(),
    }),
    { abortSignal: AbortSignal.timeout(45_000) },
  );
  const finals: string[] = [];
  for await (const event of resp.TranscriptResultStream ?? []) {
    const results = event.TranscriptEvent?.Transcript?.Results ?? [];
    for (const r of results) {
      if (!r.IsPartial && r.Alternatives?.[0]?.Transcript) finals.push(r.Alternatives[0].Transcript);
    }
  }
  const transcript = finals.join(' ').trim();
  if (!transcript) throw new Error('Transcribe returned an empty transcript');
  return transcript;
}
