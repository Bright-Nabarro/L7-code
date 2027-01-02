import {
  SpeechSynthesisError,
  type CloudSpeechSynthesisProvider,
  type SpeechSynthesisProvider,
  type SpeechSynthesisRequest,
  type SpeechSynthesisCatalog,
  type SpeechSynthesisWord,
} from "@t3tools/contracts/readAloud";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import { SettingsSecretValue, isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import {
  CloudSpeechApiKey,
  CloudSpeechError,
  CloudSpeechModel,
  CloudSpeechModelId,
  EnvironmentSpeechTranscriptionResult,
  SPEECH_SAMPLE_RATE,
  type CloudSpeechKeyProvider,
  type CloudSpeechKeys,
  type CloudSpeechProvider,
  type SpeechAudioEncoding,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts/speech";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { makeVoiceDecoder } from "@t3tools/shared/m4a";
import { splitReadAloudSpans } from "@t3tools/shared/read-aloud";
import {
  cloudSpeechLanguages,
  effectiveSpeechLanguage,
  encodeSpeechPcm16,
  encodeSpeechWav,
} from "@t3tools/shared/speech";
import * as Context from "effect/Context";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import { isEncodableFormat, MAX_SYNTHESIS_BYTES, streamingMp3Encoder } from "./synthesisAudio.ts";
import * as ServerSettings from "../serverSettings.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { applySpeechAliases, speechRecognitionWords } from "./customWords.ts";
import { removeSpeechFillerWords } from "./fillerWords.ts";
import { decodeSpeechPcm, SpeechInvalidAudioError } from "./SpeechService.ts";
import { alignedWords, mp3Duration, type CharacterAlignment } from "./synthesisTimings.ts";

const isSynthesisError = Schema.is(SpeechSynthesisError);

const readSynthesisBody = Effect.fn("CloudSpeech.readSynthesisBody")(function* (
  response: HttpClientResponse.HttpClientResponse,
  provider: SpeechSynthesisProvider,
  limit: number,
) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const unavailable = (cause?: unknown) =>
    isSynthesisError(cause)
      ? cause
      : new SpeechSynthesisError({ provider, reason: "unavailable", cause });
  yield* response.stream.pipe(
    Stream.runForEach((chunk) => {
      size += chunk.byteLength;
      if (size > limit) return Effect.fail(unavailable());
      chunks.push(chunk);
      return Effect.void;
    }),
    Effect.mapError(unavailable),
  );
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
});

const decodeXaiSynthesisCatalog = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ voices: Schema.Array(Schema.Struct({ voice_id: Schema.String })) }),
  ),
);

const decodeOpenRouterSynthesisCatalog = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.optionalKey(Schema.String),
          supported_voices: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
        }),
      ),
    }),
  ),
);

const decodeElevenLabsModels = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        model_id: Schema.String,
        name: Schema.optionalKey(Schema.String),
        can_do_text_to_speech: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
);

// `alignment` follows the request text; `normalized_alignment` follows ElevenLabs' rewrite of it.
const decodeElevenLabsTimedChunk = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      audio_base64: Schema.NullOr(Schema.String),
      alignment: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            characters: Schema.Array(Schema.String),
            character_start_times_seconds: Schema.Array(Schema.Finite),
            character_end_times_seconds: Schema.Array(Schema.Finite),
          }),
        ),
      ),
    }),
  ),
);

const decodeElevenLabsVoices = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      voices: Schema.Array(Schema.Struct({ voice_id: Schema.String, name: Schema.String })),
    }),
  ),
);

const MimoAudioPayload = Schema.Struct({
  data: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeMimoAudioChunk = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      choices: Schema.optionalKey(
        Schema.NullOr(
          Schema.Array(
            Schema.Struct({
              delta: Schema.optionalKey(
                Schema.NullOr(
                  Schema.Struct({ audio: Schema.optionalKey(Schema.NullOr(MimoAudioPayload)) }),
                ),
              ),
              message: Schema.optionalKey(
                Schema.NullOr(
                  Schema.Struct({ audio: Schema.optionalKey(Schema.NullOr(MimoAudioPayload)) }),
                ),
              ),
            }),
          ),
        ),
      ),
    }),
  ),
);

const endpoints = {
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", model: "gpt-transcribe" },
  xai: { url: "https://api.x.ai/v1/stt", model: "grok-voice-transcribe-2.0" },
  openrouter: { url: "https://openrouter.ai/api/v1/audio/transcriptions" },
  elevenlabs: { url: "https://api.elevenlabs.io/v1/speech-to-text", model: "scribe_v3" },
  deepseek: { url: "https://api.deepseek.com/v1/tools/asr" },
};
const ELEVENLABS_API = "https://api.elevenlabs.io";
// Library voices list every verified language, up to about 28 KB each, so 100 can pass 1 MiB.
const MAX_ELEVENLABS_CATALOG_BYTES = 4 * 1024 * 1024;
const ELEVENLABS_DEFAULT_MODEL = "eleven_multilingual_v2";
// George, a premade voice every account has, as in ElevenLabs' own examples.
const ELEVENLABS_DEFAULT_VOICE = "JBFqnCBsd6RMkjVDRZzb";
const DEEPSEEK_SPEECH_RATE = 24_000;
const DEEPSEEK_DEFAULT_MODEL = "deepseek-tts";
const DEEPSEEK_DEFAULT_VOICE = "stella";
const DEEPSEEK_ASR_MAX_SAMPLES = 120 * SPEECH_SAMPLE_RATE;
const DEEPSEEK_ASR_MIN_SPLIT_SAMPLES = 105 * SPEECH_SAMPLE_RATE;
const DEEPSEEK_ASR_MAX_SPLIT_SAMPLES = 119 * SPEECH_SAMPLE_RATE;
const DEEPSEEK_ASR_WINDOW_SAMPLES = Math.floor(SPEECH_SAMPLE_RATE / 10);
const MIMO_SPEECH_RATE = 24_000;
const MIMO_DEFAULT_MODEL = "mimo-v2.5-tts";
const MIMO_DEFAULT_VOICE = "mimo_default";
const MIMO_TTS_URL = "https://api.xiaomimimo.com/v1/chat/completions";
// ElevenLabs authenticates with its own header rather than a bearer token.
const authorize = (provider: CloudSpeechKeyProvider, key: string) =>
  provider === "elevenlabs"
    ? HttpClientRequest.setHeader("xi-api-key", key)
    : HttpClientRequest.bearerToken(Redacted.make(key));
const OPENROUTER_CATALOG_URL =
  "https://openrouter.ai/api/v1/models?output_modalities=transcription&zdr=true";
const isApiKey = Schema.is(CloudSpeechApiKey);
const isModelId = Schema.is(CloudSpeechModelId);
const sameCredential = Schema.toEquivalence(SettingsSecretValue);
const OpenRouterCatalog = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) })),
});

const OPENROUTER_DEFAULT_SYNTHESIS_MODEL = "qwen/qwen-audio-3.0-tts-flash";

function synthesisErrorReason(status: number): SpeechSynthesisError["reason"] {
  return status === 401 || status === 402 || status === 403
    ? "rejected-key"
    : status === 429
      ? "rate-limit"
      : "unavailable";
}

type SynthesisBackend = {
  catalog: Omit<SpeechSynthesisCatalog, "models" | "error">;
  models: Effect.Effect<
    { models: SpeechSynthesisCatalog["models"] },
    SpeechSynthesisError | ServerSettingsError
  >;
  request: (
    input: SpeechSynthesisRequest,
  ) => Effect.Effect<
    HttpClientRequest.HttpClientRequest,
    SpeechSynthesisError | ServerSettingsError
  >;
  /** Raw PCM responses are encoded to MP3 here; MP3 responses stream through unchanged. */
  pcmFormat?: (
    response: HttpClientResponse.HttpClientResponse,
    input: SpeechSynthesisRequest,
  ) => { readonly rate: number; readonly channels: number } | undefined;
  /** Extracts raw PCM bytes from a wrapped response (such as SSE base64 chunks). */
  pcmStream?: (
    response: HttpClientResponse.HttpClientResponse,
  ) => Stream.Stream<Uint8Array, unknown>;
  errorReason: (status: number) => SpeechSynthesisError["reason"];
  /** Responses that interleave audio with timings for each character of the request text. */
  alignedAudio?: (
    response: HttpClientResponse.HttpClientResponse,
  ) => Stream.Stream<
    { readonly audio: Uint8Array; readonly alignment: CharacterAlignment | null },
    unknown
  >;
};

/**
 * MP3 audio, the words of the request text that the audio so far speaks, or the mono PCM that
 * MP3 was encoded from, starting `startSeconds` into the stream, for timing words it lacks.
 */
export type SpeechSynthesisPart =
  | Uint8Array
  | { readonly words: ReadonlyArray<SpeechSynthesisWord> }
  | {
      readonly pcm: Int16Array;
      readonly rate: number;
      readonly startSeconds: number;
      /** The request text this audio speaks, which word timing aligns it to. */
      readonly span: { readonly start: number; readonly end: number };
    };

// gpt-4o-mini-tts accepts 2,000 tokens, which Chinese or Japanese reaches near 2,000 characters,
// and OpenRouter's Seed Audio accepts 3,000 characters. Pieces stream back to back, so small is cheap.
const CLOUD_SYNTHESIS_TEXT_LIMIT = 1000;
const XAI_SPEECH_RATE = 24_000;
const SYNTHESIS_STALL_TIMEOUT = "30 seconds";

function elevenLabsAudioBody(audio: File, language: string, options: SpeechTranscriptionOptions) {
  const form = new FormData();
  form.set("model_id", endpoints.elevenlabs.model);
  if (language !== "auto") form.set("language_code", language);
  // Scribe accepts key terms of up to 50 characters and five words.
  for (const term of speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
    (term) => term.length <= 50 && term.split(/\s+/).length <= 5,
  )) {
    form.append("keyterms", term);
  }
  form.set("tag_audio_events", "false");
  form.set("file", audio);
  return HttpClientRequest.bodyFormData(form);
}

function audioBody(
  provider: "openai" | "xai",
  audio: File,
  language: string,
  options: SpeechTranscriptionOptions,
) {
  const form = new FormData();
  form.set("model", endpoints[provider].model);
  if (language !== "auto") form.set(provider === "openai" ? "languages[]" : "language", language);
  for (const term of speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
    provider === "openai" ? (term) => !/[<>\r\n]/.test(term) : undefined,
  )) {
    form.append(provider === "openai" ? "keywords[]" : "keyterm", term);
  }
  if (provider === "xai") {
    if (language !== "auto") form.set("format", "true");
    form.set(
      "filler_words",
      String(!options.speechRemoveFillerWords || Boolean(options.speechCorrectionWord)),
    );
    if (!options.speechSilenceFiltering) form.set("vad_threshold", "0");
  }
  // xAI ignores options that follow the file part.
  form.set("file", audio);
  return HttpClientRequest.bodyFormData(form);
}

function deepSeekAudioBody(audio: File) {
  const form = new FormData();
  form.set("file", audio);
  return HttpClientRequest.bodyFormData(form);
}

/**
 * Splits 16 kHz mono PCM16 audio into <= 120 s segments for DeepSeek ASR, preferring the quietest
 * 100 ms window inside [105 s, 119 s] so cuts land on pauses rather than mid-word.
 */
function splitDeepSeekPcm16Segments(s16le: Uint8Array): ReadonlyArray<Uint8Array> {
  const totalSamples = Math.floor(s16le.byteLength / Int16Array.BYTES_PER_ELEMENT);
  if (totalSamples <= DEEPSEEK_ASR_MAX_SAMPLES) return [s16le];
  const view = new DataView(s16le.buffer, s16le.byteOffset, totalSamples * 2);
  const segments: Uint8Array[] = [];
  let start = 0;
  while (start < totalSamples) {
    const remaining = totalSamples - start;
    if (remaining <= DEEPSEEK_ASR_MAX_SAMPLES) {
      segments.push(s16le.subarray(start * 2, totalSamples * 2));
      break;
    }
    const searchStart = start + DEEPSEEK_ASR_MIN_SPLIT_SAMPLES;
    const searchEnd = Math.min(start + DEEPSEEK_ASR_MAX_SPLIT_SAMPLES, totalSamples);
    let bestCut = Math.min(start + 115 * SPEECH_SAMPLE_RATE, searchEnd);
    let bestEnergy = Number.POSITIVE_INFINITY;
    for (
      let frame = searchStart;
      frame + DEEPSEEK_ASR_WINDOW_SAMPLES <= searchEnd;
      frame += DEEPSEEK_ASR_WINDOW_SAMPLES
    ) {
      let energy = 0;
      for (let i = 0; i < DEEPSEEK_ASR_WINDOW_SAMPLES; i += 4) {
        const sample = view.getInt16((frame + i) * 2, true);
        energy += sample * sample;
      }
      if (energy < bestEnergy) {
        bestEnergy = energy;
        bestCut = frame + Math.floor(DEEPSEEK_ASR_WINDOW_SAMPLES / 2);
      }
    }
    segments.push(s16le.subarray(start * 2, bestCut * 2));
    start = bestCut;
  }
  return segments;
}

const CJK_CHAR =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF00-\uFFEF]/u;

function joinTranscriptSegments(parts: ReadonlyArray<string>): string {
  let combined = "";
  for (const raw of parts) {
    const piece = raw.trim();
    if (!piece) continue;
    if (!combined) {
      combined = piece;
      continue;
    }
    const prev = combined.at(-1) ?? "";
    const next = piece.at(0) ?? "";
    const separator = CJK_CHAR.test(prev) && CJK_CHAR.test(next) ? "" : " ";
    combined = `${combined}${separator}${piece}`;
  }
  return combined;
}

function decodeMimoBase64Chunk(payload: string) {
  return decodeMimoAudioChunk(payload).pipe(
    Effect.map((decoded) => {
      const choice = decoded.choices?.[0];
      const base64 = choice?.delta?.audio?.data ?? choice?.message?.audio?.data;
      if (!base64) return new Uint8Array(0);
      return Uint8Array.from(Buffer.from(base64, "base64"));
    }),
  );
}

// Base64 plus SSE JSON framing adds ~40% overhead over raw PCM bytes.
const MAX_MIMO_SSE_BYTES = MAX_SYNTHESIS_BYTES * 2;

function mimoPcmStream(
  response: HttpClientResponse.HttpClientResponse,
): Stream.Stream<Uint8Array, unknown> {
  const contentType = response.headers["content-type"] ?? "";
  if (/application\/json\b/i.test(contentType)) {
    return Stream.fromEffect(
      readSynthesisBody(response, "mimo", MAX_SYNTHESIS_BYTES).pipe(
        Effect.flatMap((bytes) => decodeMimoBase64Chunk(new TextDecoder().decode(bytes))),
      ),
    ).pipe(Stream.filter((chunk) => chunk.byteLength > 0));
  }
  let rawBytes = 0;
  return response.stream.pipe(
    Stream.mapEffect((chunk) =>
      (rawBytes += chunk.byteLength) > MAX_MIMO_SSE_BYTES
        ? Effect.fail(new SpeechSynthesisError({ provider: "mimo", reason: "unavailable" }))
        : Effect.succeed(chunk),
    ),
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map((line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return "";
      const data = trimmed.slice(5).trim();
      return data === "[DONE]" ? "" : data;
    }),
    Stream.filter((data) => data.length > 0),
    Stream.mapEffect(decodeMimoBase64Chunk),
    Stream.filter((chunk) => chunk.byteLength > 0),
  );
}

function openRouterBody(model: string, audio: Uint8Array, language: string, format: "wav" | "m4a") {
  return HttpClientRequest.bodyJsonUnsafe({
    model,
    input_audio: {
      data: Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength).toString("base64"),
      format,
    },
    ...(language !== "auto" ? { language } : {}),
    provider: { zdr: true },
  });
}

export class CloudSpeech extends Context.Service<
  CloudSpeech,
  {
    readonly synthesisModels: (
      provider: CloudSpeechSynthesisProvider,
    ) => Effect.Effect<SpeechSynthesisCatalog, SpeechSynthesisError | ServerSettingsError>;
    /** MP3 that streams through as the provider produces it, with word timings where it has them. */
    readonly stream: (
      provider: CloudSpeechSynthesisProvider,
      request: SpeechSynthesisRequest,
    ) => Stream.Stream<SpeechSynthesisPart, SpeechSynthesisError | ServerSettingsError>;
    readonly configured: (
      warm?: CloudSpeechProvider,
    ) => Effect.Effect<CloudSpeechKeys, ServerSettingsError>;
    /** OpenRouter's public transcription catalog, cached briefly on this server. */
    readonly models: Effect.Effect<ReadonlyArray<CloudSpeechModel>, CloudSpeechError>;
    readonly setKey: (
      provider: CloudSpeechKeyProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) => Effect.Effect<void, ServerSettingsError>;
    readonly transcribe: (
      provider: CloudSpeechProvider,
      pcm: Uint8Array,
      options: SpeechTranscriptionOptions,
      model?: string | undefined,
      encoding?: SpeechAudioEncoding | "m4a",
    ) => Effect.Effect<string, CloudSpeechError | SpeechInvalidAudioError | ServerSettingsError>;
  }
>()("t3/speech/CloudSpeech") {}

export const layer = Layer.effect(
  CloudSpeech,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = yield* HttpClient.HttpClient;
    const decodeVoice = yield* makeVoiceDecoder;
    const scope = yield* Effect.scope;
    const credentials = settings.getSettings.pipe(
      Effect.map((value) => value.cloudSpeechCredentials),
    );
    const resolveKey = Effect.fn("CloudSpeech.resolveKey")(function* <E>(
      source: SettingsSecretValue | undefined,
      failure: (reason: "missing-key" | "unreadable-key", cause?: unknown) => E,
    ) {
      if (!source) return yield* Effect.fail(failure("missing-key"));
      if (isSecretReference(source)) yield* resolver.invalidate([source]);
      const key = yield* requireSettingsSecret(resolver, source).pipe(
        Effect.mapError((cause) => failure("unreadable-key", cause)),
      );
      if (!isApiKey(key)) return yield* Effect.fail(failure("unreadable-key"));
      return key;
    });
    const execute = (request: HttpClientRequest.HttpClientRequest) =>
      http
        .execute(request)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        );
    const fetchCatalog = Effect.fn("CloudSpeech.catalog")(function* () {
      const unavailable = () =>
        new CloudSpeechError({ provider: "openrouter", reason: "unavailable" });
      const response = yield* execute(HttpClientRequest.get(OPENROUTER_CATALOG_URL)).pipe(
        Effect.mapError(unavailable),
      );
      if (response.status < 200 || response.status >= 300) return yield* unavailable();
      const { data } = yield* HttpClientResponse.schemaBodyJson(OpenRouterCatalog)(response).pipe(
        Effect.mapError(unavailable),
      );
      return data.flatMap(({ id, name }) =>
        isModelId(id) ? [{ id, name: name?.trim() || id }] : [],
      );
    });
    // The catalog is public, so the cache holds no credential or consent state.
    const models = yield* Effect.cachedWithTTL(
      fetchCatalog().pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () =>
            Effect.fail(new CloudSpeechError({ provider: "openrouter", reason: "unavailable" })),
        }),
      ),
      (exit) => (Exit.isSuccess(exit) ? "10 minutes" : 0),
    );
    const configured = Effect.fn("CloudSpeech.configured")(function* (warm?: CloudSpeechProvider) {
      const { openai, xai, openrouter, elevenlabs, deepseek, mimo } = yield* credentials;
      const keys: CloudSpeechKeys = {
        openai: Boolean(openai),
        xai: Boolean(xai),
        openrouter: Boolean(openrouter),
        elevenlabs: Boolean(elevenlabs),
        deepseek: Boolean(deepseek),
        mimo: Boolean(mimo),
      };
      // Warm the public ZDR catalog while the user records so stopping does not wait on a cold fetch.
      if (warm === "openrouter" && keys.openrouter) {
        yield* models.pipe(Effect.ignore, Effect.forkIn(scope));
      }
      return keys;
    });
    const loadSynthesisModels = Effect.fn("CloudSpeech.synthesisModels")(
      function* (provider: CloudSpeechSynthesisProvider) {
        if (provider === "xai" || provider === "elevenlabs") {
          const source = (yield* credentials)[provider];
          const key = yield* resolveKey(
            source,
            (reason, cause) => new SpeechSynthesisError({ provider, reason, cause }),
          );
          const current = (yield* credentials)[provider];
          if (!source || !current || !sameCredential(source, current))
            return yield* new SpeechSynthesisError({ provider, reason: "key-changed" });
          const unavailable = (cause?: unknown) =>
            isSynthesisError(cause)
              ? cause
              : new SpeechSynthesisError({ provider, reason: "unavailable", cause });
          const get = Effect.fn("CloudSpeech.catalogRequest")(function* (url: string) {
            const response = yield* execute(
              HttpClientRequest.get(url).pipe(authorize(provider, key)),
            ).pipe(Effect.mapError(unavailable));
            if (response.status !== 200)
              return yield* new SpeechSynthesisError({
                provider,
                reason: synthesisErrorReason(response.status),
              });
            return new TextDecoder().decode(
              yield* readSynthesisBody(response, provider, MAX_ELEVENLABS_CATALOG_BYTES),
            );
          });
          if (provider === "elevenlabs") {
            const [models, { voices }] = yield* Effect.all([
              get(`${ELEVENLABS_API}/v1/models`).pipe(
                Effect.flatMap(decodeElevenLabsModels),
                Effect.mapError(unavailable),
              ),
              get(`${ELEVENLABS_API}/v2/voices?page_size=100`).pipe(
                Effect.flatMap(decodeElevenLabsVoices),
                Effect.mapError(unavailable),
              ),
            ]);
            const voiceIds = voices.map((voice) => voice.voice_id);
            const voiceNames = Object.fromEntries(
              voices.map((voice) => [voice.voice_id, voice.name]),
            );
            return {
              models: models
                .filter((model) => model.can_do_text_to_speech !== false)
                .map((model) => ({
                  id: model.model_id,
                  name: model.name || model.model_id,
                  voices: voiceIds,
                  voiceNames,
                })),
            };
          }
          const response = yield* execute(
            HttpClientRequest.get("https://api.x.ai/v1/tts/voices").pipe(
              HttpClientRequest.bearerToken(Redacted.make(key)),
            ),
          ).pipe(Effect.mapError(unavailable));
          if (response.status !== 200)
            return yield* new SpeechSynthesisError({
              provider,
              // xAI returns HTTP 400 for an invalid API key on this parameterless endpoint.
              reason:
                response.status === 400 ? "rejected-key" : synthesisErrorReason(response.status),
            });
          const catalog = yield* decodeXaiSynthesisCatalog(
            new TextDecoder().decode(yield* readSynthesisBody(response, provider, 1024 * 1024)),
          ).pipe(Effect.mapError(unavailable));
          return {
            models: [
              {
                id: "grok-tts",
                name: "Grok TTS",
                voices: catalog.voices.map((voice) => voice.voice_id),
              },
            ],
          };
        }
        const unavailable = (cause?: unknown) =>
          isSynthesisError(cause)
            ? cause
            : new SpeechSynthesisError({ provider, reason: "unavailable", cause });
        const response = yield* execute(
          HttpClientRequest.get("https://openrouter.ai/api/v1/models?output_modalities=speech"),
        ).pipe(Effect.mapError(unavailable));
        if (response.status !== 200) return yield* unavailable();
        const catalog = yield* decodeOpenRouterSynthesisCatalog(
          new TextDecoder().decode(yield* readSynthesisBody(response, provider, 1024 * 1024)),
        ).pipe(Effect.mapError(unavailable));
        return {
          models: catalog.data.map((model) => ({
            id: model.id,
            name: model.name || model.id,
            voices: model.supported_voices ?? [],
          })),
        };
      },
      (effect, provider) =>
        effect.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(1024 * 1024)),
          Effect.timeoutOrElse({
            duration: "10 seconds",
            orElse: () =>
              Effect.fail(new SpeechSynthesisError({ provider, reason: "unavailable" })),
          }),
        ),
    );
    const openRouterSpeechModels = yield* Effect.cachedWithTTL(
      loadSynthesisModels("openrouter"),
      (exit) => (Exit.isSuccess(exit) ? "10 minutes" : 0),
    );
    const synthesisBackends = {
      xai: {
        catalog: {
          defaultModel: "grok-tts",
          apiKeyProvider: "xai",
          supportsModelSelection: true,
          supportsVoiceSelection: true,
          speedAppliedByProvider: true,
        },
        models: loadSynthesisModels("xai"),
        request: (input) =>
          Effect.succeed(
            HttpClientRequest.post("https://api.x.ai/v1/tts").pipe(
              HttpClientRequest.bodyJsonUnsafe({
                text: input.text,
                voice_id: input.voice || "eve",
                language: input.language,
                speed: input.speed,
                // PCM, so the words can be timed from it; encoded to MP3 here.
                output_format: { codec: "pcm", sample_rate: XAI_SPEECH_RATE },
              }),
            ),
          ),
        pcmFormat: () => ({ rate: XAI_SPEECH_RATE, channels: 1 }),
        errorReason: synthesisErrorReason,
      },
      openrouter: {
        catalog: {
          defaultModel: "",
          apiKeyProvider: "openrouter",
          supportsModelSelection: true,
          supportsVoiceSelection: true,
          speedAppliedByProvider: false,
        },
        models: openRouterSpeechModels,
        request: Effect.fn("CloudSpeech.openRouterSpeechRequest")(function* (
          input: SpeechSynthesisRequest,
        ) {
          if (!input.model)
            return yield* new SpeechSynthesisError({
              provider: "openrouter",
              reason: "model-unavailable",
            });
          const voice =
            input.voice ||
            (yield* openRouterSpeechModels).models.find((model) => model.id === input.model)
              ?.voices[0];
          return HttpClientRequest.post("https://openrouter.ai/api/v1/audio/speech").pipe(
            HttpClientRequest.bodyJsonUnsafe({
              input: input.text,
              model: input.model,
              ...(voice ? { voice } : {}),
              // Raw audio for every model, so the environment can time each word; the
              // response's content type names its rate.
              response_format: "pcm",
            }),
          );
        }),
        pcmFormat: (response) => {
          const contentType = response.headers["content-type"] ?? "";
          // A model that answers with encoded audio anyway plays as it is, without word timings.
          if (!/^audio\/(?:pcm|l16)\b/i.test(contentType)) return undefined;
          const rate = Number(/(?:^|;)\s*rate\s*=([^;]*)/i.exec(contentType)?.[1] ?? "24000");
          const channels = Number(/(?:^|;)\s*channels\s*=([^;]*)/i.exec(contentType)?.[1] ?? "1");
          return { rate, channels };
        },
        errorReason: synthesisErrorReason,
      },
      elevenlabs: {
        catalog: {
          defaultModel: ELEVENLABS_DEFAULT_MODEL,
          apiKeyProvider: "elevenlabs",
          supportsModelSelection: true,
          supportsVoiceSelection: true,
          // Eleven v4 has no speed setting, so players speed up every model alike.
          speedAppliedByProvider: false,
          wordTimings: "provider",
        },
        models: loadSynthesisModels("elevenlabs"),
        request: (input) =>
          Effect.succeed(
            HttpClientRequest.post(
              `${ELEVENLABS_API}/v1/text-to-speech/${encodeURIComponent(
                input.voice || ELEVENLABS_DEFAULT_VOICE,
              )}/stream/with-timestamps?output_format=mp3_44100_64`,
            ).pipe(
              HttpClientRequest.bodyJsonUnsafe({
                text: input.text,
                model_id: input.model || ELEVENLABS_DEFAULT_MODEL,
              }),
            ),
          ),
        errorReason: synthesisErrorReason,
        // One JSON object per line; the alignment of a chunk arrives with or before its audio.
        alignedAudio: (response) =>
          response.stream.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.filter((line) => line.trim() !== ""),
            Stream.mapEffect((line) => decodeElevenLabsTimedChunk(line)),
            Stream.map((chunk) => ({
              audio: chunk.audio_base64
                ? Buffer.from(chunk.audio_base64, "base64")
                : new Uint8Array(0),
              alignment: chunk.alignment ?? null,
            })),
          ),
      },
      deepseek: {
        catalog: {
          defaultModel: DEEPSEEK_DEFAULT_MODEL,
          apiKeyProvider: "deepseek",
          supportsModelSelection: false,
          supportsVoiceSelection: true,
          speedAppliedByProvider: false,
        },
        models: Effect.succeed({
          models: [
            {
              id: DEEPSEEK_DEFAULT_MODEL,
              name: "DeepSeek TTS",
              voices: ["stella", "tide"],
              voiceNames: {
                stella: "Stella",
                tide: "Tide",
              },
            },
          ],
        }),
        request: (input) =>
          Effect.succeed(
            HttpClientRequest.post("https://api.deepseek.com/v1/tools/tts").pipe(
              HttpClientRequest.bodyJsonUnsafe({
                text: input.text,
                voice_id: input.voice || DEEPSEEK_DEFAULT_VOICE,
                format: "pcm",
                filter_markdown: false,
              }),
            ),
          ),
        pcmFormat: () => ({ rate: DEEPSEEK_SPEECH_RATE, channels: 1 }),
        errorReason: synthesisErrorReason,
      },
      mimo: {
        catalog: {
          defaultModel: MIMO_DEFAULT_MODEL,
          apiKeyProvider: "mimo",
          supportsModelSelection: true,
          supportsVoiceSelection: true,
          speedAppliedByProvider: false,
        },
        models: Effect.succeed({
          models: [
            {
              id: "mimo-v2.5-tts",
              name: "MiMo-V2.5-TTS",
              voices: [
                "mimo_default",
                "冰糖",
                "茉莉",
                "苏打",
                "白桦",
                "Mia",
                "Chloe",
                "Milo",
                "Dean",
              ],
              voiceNames: {
                mimo_default: "MiMo Default",
              },
            },
            {
              id: "mimo-v2-tts",
              name: "MiMo-V2-TTS",
              voices: ["mimo_default", "default_zh", "default_en"],
              voiceNames: {
                mimo_default: "MiMo Default",
                default_zh: "Chinese (Default)",
                default_en: "English (Default)",
              },
            },
          ],
        }),
        request: (input) =>
          Effect.succeed(
            HttpClientRequest.post(MIMO_TTS_URL).pipe(
              HttpClientRequest.bodyJsonUnsafe({
                model: input.model || MIMO_DEFAULT_MODEL,
                messages: [{ role: "assistant", content: input.text }],
                audio: {
                  format: "pcm16",
                  voice: input.voice || MIMO_DEFAULT_VOICE,
                },
                stream: true,
              }),
            ),
          ),
        pcmFormat: () => ({ rate: MIMO_SPEECH_RATE, channels: 1 }),
        pcmStream: mimoPcmStream,
        errorReason: synthesisErrorReason,
      },
    } satisfies Record<CloudSpeechSynthesisProvider, SynthesisBackend>;
    const synthesisModels = Effect.fn("CloudSpeech.synthesisCatalog")(function* (
      provider: CloudSpeechSynthesisProvider,
    ) {
      const backend: SynthesisBackend = synthesisBackends[provider];
      return yield* backend.models.pipe(
        Effect.map(({ models }) => ({
          ...backend.catalog,
          defaultModel:
            provider === "openrouter" &&
            models.some((model) => model.id === OPENROUTER_DEFAULT_SYNTHESIS_MODEL)
              ? OPENROUTER_DEFAULT_SYNTHESIS_MODEL
              : backend.catalog.defaultModel || models[0]?.id || "",
          models,
        })),
        Effect.catchTags({
          SpeechSynthesisError: (error) =>
            Effect.succeed({ ...backend.catalog, models: [], error: error.message }),
        }),
      );
    });
    const synthesizePiece = Effect.fn("CloudSpeech.synthesizePiece")(
      function* (provider: CloudSpeechSynthesisProvider, input: SpeechSynthesisRequest) {
        const unavailable = (cause?: unknown) =>
          isSynthesisError(cause)
            ? cause
            : new SpeechSynthesisError({ provider, reason: "unavailable", cause });
        const source = (yield* credentials)[provider];
        const backend: SynthesisBackend = synthesisBackends[provider];
        const synthesisRequest = yield* backend.request(input);
        // Resolved per piece and after building, which may fetch a catalog, so the key sent is
        // never older than the vault's state at send time.
        const key = yield* resolveKey(
          source,
          (reason, cause) => new SpeechSynthesisError({ provider, reason, cause }),
        );
        const current = (yield* credentials)[provider];
        if (!current || !source || !sameCredential(source, current))
          return yield* new SpeechSynthesisError({ provider, reason: "key-changed" });
        const response = yield* execute(synthesisRequest.pipe(authorize(provider, key))).pipe(
          Effect.mapError(unavailable),
        );
        if (response.status < 200 || response.status >= 300)
          return yield* new SpeechSynthesisError({
            provider,
            reason: backend.errorReason(response.status),
          });
        const format = backend.pcmFormat?.(response, input);
        let size = 0;
        const limited = <A extends Uint8Array>(chunks: Stream.Stream<A, unknown>) =>
          chunks.pipe(
            Stream.mapError(unavailable),
            Stream.mapEffect((chunk) =>
              (size += chunk.byteLength) > MAX_SYNTHESIS_BYTES
                ? Effect.fail(unavailable())
                : Effect.succeed(chunk),
            ),
            // The request timeout ends at the headers; a body that stalls must fail too.
            Stream.timeoutOrElse({
              duration: SYNTHESIS_STALL_TIMEOUT,
              orElse: () => Stream.fail(unavailable()),
            }),
          );
        if (format) {
          if (!isEncodableFormat(format.rate, format.channels)) return yield* unavailable();
          // Encoded as it arrives, so reading starts with the first chunk, not the whole reply.
          const encoder = yield* Effect.promise(() =>
            streamingMp3Encoder(format.rate, format.channels),
          );
          let seconds = 0;
          const pcmSource = backend.pcmStream ? backend.pcmStream(response) : response.stream;
          return limited(pcmSource).pipe(
            Stream.flatMap((chunk) => {
              const { pcm, mp3 } = encoder.push(chunk);
              const parts: SpeechSynthesisPart[] = [];
              if (pcm.length) {
                parts.push({
                  pcm,
                  rate: format.rate,
                  startSeconds: seconds,
                  span: { start: 0, end: input.text.length },
                });
                seconds += pcm.length / format.rate;
              }
              if (mp3.length) parts.push(mp3);
              return Stream.fromIterable(parts);
            }),
            Stream.concat(
              Stream.suspend(() => {
                const tail = encoder.flush();
                return Stream.fromIterable<SpeechSynthesisPart>(tail.length ? [tail] : []);
              }),
            ),
          );
        }
        const words = alignedWords(input.text);
        const parts: Stream.Stream<SpeechSynthesisPart, unknown> = backend.alignedAudio
          ? backend.alignedAudio(response).pipe(
              Stream.flatMap(({ audio, alignment }) => {
                const spoken = alignment ? words.push(alignment) : [];
                return Stream.fromIterable<SpeechSynthesisPart>(
                  spoken.length ? [{ words: spoken }, audio] : [audio],
                );
              }),
              Stream.concat(
                Stream.suspend(() => {
                  const last = words.end();
                  return Stream.fromIterable<SpeechSynthesisPart>(
                    last.length ? [{ words: last }] : [],
                  );
                }),
              ),
            )
          : response.stream;
        return parts.pipe(
          Stream.mapError(unavailable),
          Stream.mapEffect((part) =>
            part instanceof Uint8Array && (size += part.byteLength) > MAX_SYNTHESIS_BYTES
              ? Effect.fail(unavailable())
              : Effect.succeed(part),
          ),
          // The request timeout ends at the headers; a body that stalls must fail too.
          Stream.timeoutOrElse({
            duration: SYNTHESIS_STALL_TIMEOUT,
            orElse: () => Stream.fail(unavailable()),
          }),
        );
      },
      (effect, provider) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () =>
              Effect.fail(new SpeechSynthesisError({ provider, reason: "unavailable" })),
          }),
        ),
    );
    // Pieces play back to back as one stream; each is requested once the last one ends. A piece's
    // words move to its place in the request text and to where its audio starts.
    const stream = (provider: CloudSpeechSynthesisProvider, request: SpeechSynthesisRequest) =>
      Stream.suspend(() => {
        let elapsed = 0;
        return Stream.fromIterable(
          splitReadAloudSpans(request.text, CLOUD_SYNTHESIS_TEXT_LIMIT),
        ).pipe(
          // Some providers return audio only once a whole piece is spoken, so the next piece is
          // requested while this one plays.
          Stream.mapEffect(
            (span) =>
              synthesizePiece(provider, { ...request, text: span.text }).pipe(
                Effect.map((parts) => ({ span, parts })),
              ),
            { concurrency: 2 },
          ),
          Stream.flatMap(({ span, parts }) =>
            Stream.suspend(() => {
              const offset = elapsed;
              const duration = mp3Duration();
              return parts.pipe(
                Stream.map((part): SpeechSynthesisPart => {
                  if (part instanceof Uint8Array) {
                    duration.push(part);
                    return part;
                  }
                  if ("pcm" in part)
                    return {
                      ...part,
                      startSeconds: part.startSeconds + offset,
                      span: {
                        start: part.span.start + span.start,
                        end: part.span.end + span.start,
                      },
                    };
                  return {
                    words: part.words.map((word) => ({
                      start: word.start + span.start,
                      end: word.end + span.start,
                      startSeconds: word.startSeconds + offset,
                      endSeconds: word.endSeconds + offset,
                    })),
                  };
                }),
                Stream.onEnd(
                  Effect.sync(() => {
                    elapsed = offset + duration.seconds;
                  }),
                ),
              );
            }),
          ),
          Stream.withSpan("CloudSpeech.stream"),
        );
      });
    const setKey = Effect.fn("CloudSpeech.setKey")(function* (
      provider: CloudSpeechKeyProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) {
      yield* settings.updateSettings({
        cloudSpeechCredentials: {
          [provider]: Redacted.isRedacted(key) ? Redacted.value(key) : (key ?? ""),
        },
      });
    });
    const transcribe = Effect.fn("CloudSpeech.transcribe")(function* (
      provider: CloudSpeechProvider,
      pcm: Uint8Array,
      options: SpeechTranscriptionOptions,
      model?: string,
      encoding: SpeechAudioEncoding | "m4a" = "float32",
    ) {
      const source = (yield* credentials)[provider];
      if (!source) return yield* new CloudSpeechError({ provider, reason: "missing-key" });
      if (provider === "openrouter" && (!model || !isModelId(model)))
        return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
      const unavailable = (cause?: unknown) =>
        new CloudSpeechError({ provider, reason: "unavailable", cause });
      const format = provider === "deepseek" || encoding !== "m4a" ? "wav" : "m4a";
      let segments: ReadonlyArray<Uint8Array>;
      if (provider === "deepseek") {
        // DeepSeek ASR accepts 16-bit PCM WAV (<= 120 s / 8 MiB) or Ogg Opus, not M4A.
        let s16le: Uint8Array;
        if (encoding === "m4a") {
          const decoded = yield* decodeVoice(pcm, 512 * 1024 * 1024);
          if (Option.isNone(decoded))
            return yield* new SpeechInvalidAudioError({
              byteLength: pcm.byteLength,
              message: "Invalid M4A audio.",
            });
          s16le = decoded.value;
        } else if (encoding === "pcm16") {
          if (pcm.byteLength === 0 || pcm.byteLength % Int16Array.BYTES_PER_ELEMENT !== 0)
            return yield* new SpeechInvalidAudioError({
              byteLength: pcm.byteLength,
              message: "Invalid PCM audio.",
            });
          s16le = pcm;
        } else {
          s16le = yield* Effect.try({
            try: () => encodeSpeechPcm16(decodeSpeechPcm(pcm)),
            catch: () =>
              new SpeechInvalidAudioError({
                byteLength: pcm.byteLength,
                message: "Invalid PCM audio.",
              }),
          });
        }
        segments = splitDeepSeekPcm16Segments(s16le).map((chunk) =>
          encodeSpeechWav({ s16le: chunk }),
        );
      } else {
        // PCM16 goes straight into the WAV container without a Float32 widening round-trip.
        const audio =
          encoding === "m4a"
            ? pcm
            : yield* Effect.try({
                try: () => {
                  if (encoding === "pcm16") {
                    if (pcm.byteLength === 0 || pcm.byteLength % Int16Array.BYTES_PER_ELEMENT !== 0)
                      throw new Error("Invalid PCM16 audio.");
                    return encodeSpeechWav({ s16le: pcm });
                  }
                  return encodeSpeechWav(decodeSpeechPcm(pcm));
                },
                catch: () =>
                  new SpeechInvalidAudioError({
                    byteLength: pcm.byteLength,
                    message: "Invalid PCM audio.",
                  }),
              });
        segments = [audio];
      }
      const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
      if (provider === "openrouter" && !(yield* models).some((entry) => entry.id === model))
        return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
      const key = yield* resolveKey(
        source,
        (reason, cause) => new CloudSpeechError({ provider, reason, cause }),
      );
      const makeFile = (audio: Uint8Array) =>
        new File(
          [
            audio.buffer instanceof ArrayBuffer
              ? new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength)
              : Uint8Array.from(audio),
          ],
          `dictation.${format}`,
          { type: format === "m4a" ? "audio/mp4" : "audio/wav" },
        );
      const sendSegment = Effect.fn("CloudSpeech.transcribeSegment")(function* (audio: Uint8Array) {
        // A catalog fetch, vault lookup, or earlier segment may have outlived the credential.
        const current = (yield* credentials)[provider];
        if (!source || !current || !sameCredential(source, current))
          return yield* new CloudSpeechError({
            provider,
            reason: current ? "key-changed" : "missing-key",
          });
        const request = HttpClientRequest.post(endpoints[provider].url).pipe(
          authorize(provider, key),
          provider === "openrouter"
            ? openRouterBody(model!, audio, language, format)
            : provider === "elevenlabs"
              ? elevenLabsAudioBody(makeFile(audio), language, options)
              : provider === "deepseek"
                ? deepSeekAudioBody(makeFile(audio))
                : audioBody(provider, makeFile(audio), language, options),
        );
        return yield* Effect.gen(function* () {
          const response = yield* execute(request);
          // The error body is read after the deadline below, so it cannot cost the reason.
          if (response.status < 200 || response.status >= 300)
            return {
              rejected: response,
              reason:
                response.status === 429
                  ? "rate-limit"
                  : [401, 402, 403].includes(response.status)
                    ? "rejected-key"
                    : response.status === 404 && provider === "openrouter"
                      ? "model-unavailable"
                      : "unavailable",
            } as const;
          const { text } = yield* HttpClientResponse.schemaBodyJson(
            EnvironmentSpeechTranscriptionResult,
          )(response);
          return text;
        }).pipe(
          Effect.mapError(unavailable),
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () => Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
          }),
          Effect.filterOrElse(
            (result) => typeof result === "string",
            ({ rejected, reason }) =>
              rejected.text.pipe(
                Effect.timeout("2 seconds"),
                Effect.orElseSucceed(() => ""),
                Effect.flatMap((body) =>
                  Effect.fail(
                    new CloudSpeechError({
                      provider,
                      reason,
                      cause: new Error(`HTTP ${rejected.status}: ${body.slice(0, 2000)}`),
                    }),
                  ),
                ),
              ),
          ),
        );
      });
      const transcripts = yield* Effect.forEach(segments, sendSegment);
      const text = segments.length === 1 ? transcripts[0]! : joinTranscriptSegments(transcripts);
      const corrected = applySpeechAliases(text, options.speechCustomWords);
      return (
        options.speechRemoveFillerWords
          ? removeSpeechFillerWords(corrected, language, options.speechCorrectionWord)
          : corrected
      ).trim();
    });
    return CloudSpeech.of({ configured, models, setKey, transcribe, synthesisModels, stream });
  }),
);
