/*
LEEWAY HEADER — DO NOT REMOVE
REGION: LEEWAY.VOICE_FABRIC.SPEECH_SKILLS
TAG: ENGINE.AGENT_LEE.SPEECH_SKILLS.V0_1
5WH:
WHAT = Provide receipt-aware Agent Lee speech planning, fact-safe prosody chunking and interruption-safe renderer streaming.
WHY = Apply the LeeWay dialect to spoken delivery without changing canonical response content or duplicating realtime session authority.
WHO = Agent Lee; LeeWay Voice Fabric; authorized LeeWay contributors.
WHERE = src/speech-skills-engine.mjs
WHEN = 2026-12-18
HOW = Validate contract, resolve profile mode, compare protected tokens, chunk clauses and delegate epoch/abort authority to RealtimeVoiceSession.
AUTHORITY = Creator/Human Authority > LeeWay Standards > Voice Fabric contracts.
*/

const MODES = new Set(['diplomatic_brief', 'chief_of_staff_cadence', 'storyteller_dispatch']);
const RECEIPT_STATES = new Set(['FACT', 'CANDIDATE', 'OPEN_GAP', 'CONFLICT']);
const DEFAULT_PROFILE = Object.freeze({
  modes: {
    diplomatic_brief: {adapter_weight: 0.15, steering_alpha: 0, cadence_lock: 'strict_prose'},
    chief_of_staff_cadence: {adapter_weight: 0.55, steering_alpha: 0.25, cadence_lock: 'measured_verse'},
    storyteller_dispatch: {adapter_weight: 0.85, steering_alpha: 0.4, cadence_lock: 'narrative_arc'},
  },
  acoustic_controls: {
    pace: {min: 0.7, max: 1.4, default: 1},
    pitch_semitones: {min: -6, max: 6, default: 0},
    exaggeration: {min: 0, max: 1, default: 0.25},
    volume: {min: 0, max: 1, default: 0.8},
  },
});

function assertRecord(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(name + '_MUST_BE_OBJECT');
}
function assertText(value, name) {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(name + '_MUST_BE_NONEMPTY_TEXT');
}
function bounded(value, range, name) {
  const n = value === undefined ? range.default : value;
  if (!Number.isFinite(n) || n < range.min || n > range.max) throw new RangeError('INVALID_' + name.toUpperCase());
  return n;
}
function protectedTokens(text) {
  const matches = text.match(/(?:\b(?:\d{4}-\d{2}-\d{2}|\d{1,3}(?:\.\d{1,3}){3}|v?\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?|[0-9a-f]{7,64})\b|\b\d+(?:\.\d+)?%?\b|\b(?:FACT|CANDIDATE|OPEN_GAP|CONFLICT)\b)/gi) ?? [];
  return matches.map(value => value.toUpperCase());
}
export function assertSpeechTextIntegrity(canonicalText, spokenText, preservedTokens = []) {
  assertText(canonicalText, 'CANONICAL_TEXT');
  assertText(spokenText, 'SPOKEN_TEXT');
  const canonical = protectedTokens(canonicalText);
  const spoken = protectedTokens(spokenText);
  if (JSON.stringify(canonical) !== JSON.stringify(spoken)) {
    const error = new Error('SPEECH_NUMERIC_OR_TAG_MISMATCH');
    error.code = 'SPEECH_NUMERIC_OR_TAG_MISMATCH';
    throw error;
  }
  for (const token of preservedTokens) {
    if (typeof token !== 'string' || token.length === 0 || !spokenText.includes(token)) {
      const error = new Error('SPEECH_PRESERVED_TOKEN_MISSING');
      error.code = 'SPEECH_PRESERVED_TOKEN_MISSING';
      throw error;
    }
  }
  return {valid: true, protectedTokenCount: spoken.length};
}
export function resolveSpeechPlan(contract, profile = DEFAULT_PROFILE) {
  assertRecord(contract, 'SPEECH_CONTRACT');
  if (!MODES.has(contract.requestedMode)) throw new TypeError('UNKNOWN_SPEECH_MODE');
  const receiptStatus = contract.receiptStatus ?? null;
  if (receiptStatus !== null && !RECEIPT_STATES.has(receiptStatus)) throw new TypeError('UNKNOWN_RECEIPT_STATUS');
  let mode = contract.requestedMode;
  let steeringEnabled = true;
  let fallbackReason;
  if (receiptStatus === null) {
    mode = 'diplomatic_brief';
    steeringEnabled = false;
    fallbackReason = 'missing_receipt';
  } else if (receiptStatus === 'CONFLICT') {
    steeringEnabled = false;
    fallbackReason = 'conflict_status_steering_disabled';
  } else if (receiptStatus === 'OPEN_GAP' && mode === 'storyteller_dispatch') {
    mode = 'chief_of_staff_cadence';
    fallbackReason = 'open_gap_caps_storyteller';
  }
  const configured = profile.modes?.[mode];
  if (!configured) throw new Error('SPEECH_MODE_PROFILE_MISSING');
  return Object.freeze({
    mode,
    cadenceLock: configured.cadence_lock,
    adapterWeight: configured.adapter_weight,
    steeringAlpha: steeringEnabled ? configured.steering_alpha : 0,
    steeringEnabled,
    receiptStatus,
    fallbackReason,
  });
}
export function resolveAcousticControls(controls = {}, profile = DEFAULT_PROFILE) {
  assertRecord(controls, 'ACOUSTIC_CONTROLS');
  const ranges = profile.acoustic_controls;
  return Object.freeze({
    pace: bounded(controls.pace, ranges.pace, 'pace'),
    pitch: bounded(controls.pitch, ranges.pitch_semitones, 'pitch'),
    exaggeration: bounded(controls.exaggeration, ranges.exaggeration, 'exaggeration'),
    volume: bounded(controls.volume, ranges.volume, 'volume'),
  });
}
export function chunkProsody(text, mode, epoch, {maxChars = 220} = {}) {
  assertText(text, 'SPEECH_TEXT');
  if (!MODES.has(mode)) throw new TypeError('UNKNOWN_SPEECH_MODE');
  if (!Number.isInteger(epoch) || epoch < 0) throw new TypeError('INVALID_SESSION_EPOCH');
  if (!Number.isInteger(maxChars) || maxChars < 32 || maxChars > 1000) throw new RangeError('INVALID_MAX_CHARS');
  const normalized = text.replace(/\s+/g, ' ').trim();
  const abbreviationSafe = normalized.replace(/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc)\.|\b(?:e\.g|i\.e)\./gi, value => value.replace(/\./g, '\uE000'));
  const sentences = abbreviationSafe.split(/(?<=[.!?])\s+(?=[A-Z“"'(])/u).map(value => value.replace(/\uE000/g, '.'));
  const segments = [];
  for (const sentence of sentences) {
    const value = sentence.trim();
    if (!value) continue;
    if (value.length <= maxChars) { segments.push(value); continue; }
    const clauses = value.split(/(?<=[,;:—])\s+/u);
    let current = '';
    for (const clause of clauses) {
      if (clause.length > maxChars) {
        if (current) { segments.push(current); current = ''; }
        const words = clause.split(/\s+/);
        let part = '';
        for (const word of words) {
          if (part && (part + ' ' + word).length > maxChars) { segments.push(part); part = word; }
          else part = part ? part + ' ' + word : word;
        }
        if (part) current = part;
      } else if (!current) current = clause;
      else if ((current + ' ' + clause).length <= maxChars) current += ' ' + clause;
      else { segments.push(current); current = clause; }
    }
    if (current) segments.push(current);
  }
  return segments.map((segment, index) => ({
    index, epoch, text: segment,
    pauseAfterMs: /[.!?]$/.test(segment) ? (mode === 'storyteller_dispatch' ? 240 : mode === 'chief_of_staff_cadence' ? 190 : 150) : 90,
    mode,
  }));
}
export async function* streamSpeechChunks({
  text, contract, renderer, signal, epoch, isCurrent, receiptGuard,
  profile = DEFAULT_PROFILE, onTelemetry = () => {},
} = {}) {
  assertText(text, 'SPEECH_TEXT');
  assertRecord(contract, 'SPEECH_CONTRACT');
  if (!renderer || typeof renderer.synthesizeChunk !== 'function') throw new TypeError('SPEECH_RENDERER_REQUIRED');
  if (typeof isCurrent !== 'function') throw new TypeError('SESSION_CURRENT_PREDICATE_REQUIRED');
  if (typeof receiptGuard !== 'function') throw new TypeError('RECEIPT_GUARD_REQUIRED');
  if (!Number.isInteger(epoch) || epoch < 0) throw new TypeError('SESSION_EPOCH_REQUIRED');
  const receipt = await receiptGuard({requestId: contract.requestId, preservedTokens: contract.preservedTokens ?? []});
  if (signal?.aborted || !isCurrent(epoch)) return;
  const resolvedContract = {...contract, receiptStatus: receipt?.status ?? contract.receiptStatus ?? null};
  const plan = resolveSpeechPlan(resolvedContract, profile);
  const canonicalText = contract.canonicalText ?? text;
  assertSpeechTextIntegrity(canonicalText, text, contract.preservedTokens ?? []);
  const controls = resolveAcousticControls(contract.controls ?? {}, profile);
  if (plan.fallbackReason) onTelemetry({type: 'mode_fallback', epoch, mode: plan.mode, reason: plan.fallbackReason});
  const chunks = chunkProsody(text, plan.mode, epoch);
  for (const chunk of chunks) {
    if (signal?.aborted || !isCurrent(epoch)) {
      onTelemetry({type: 'chunk_dropped', epoch, mode: plan.mode, reason: 'stale_or_aborted'});
      return;
    }
    const rendererContract = {...resolvedContract, controls, mode: plan, steering: {
      enabled: plan.steeringEnabled, adapterWeight: plan.adapterWeight, alpha: plan.steeringAlpha,
    }};
    for await (const pcm of renderer.synthesizeChunk(chunk, rendererContract, signal)) {
      if (signal?.aborted || !isCurrent(epoch)) {
        onTelemetry({type: 'chunk_dropped', epoch, mode: plan.mode, reason: 'midstream_stale_or_aborted'});
        return;
      }
      onTelemetry({type: 'chunk_emitted', epoch, mode: plan.mode, chunkIndex: chunk.index});
      yield {epoch, chunkIndex: chunk.index, pcm, sampleRate: contract.sampleRate ?? 24000,
        pauseAfterMs: chunk.pauseAfterMs, isFinal: chunk.index === chunks.length - 1};
    }
  }
}
export function createOnnxSpeakerEmbeddingExtractor({sessionFactory, modelResolver, tensorFactory, maxSamples = 480000} = {}) {
  if (typeof sessionFactory !== 'function' || typeof modelResolver !== 'function' || typeof tensorFactory !== 'function') {
    throw new TypeError('APPROVED_ONNX_SESSION_AND_MODEL_RESOLVER_REQUIRED');
  }
  return async function extractSpeakerEmbedding({monoPcm, modelId, executionProviders = ['wasm']} = {}) {
    if (!(monoPcm instanceof Float32Array) || monoPcm.length < 1 || monoPcm.length > maxSamples) {
      throw new RangeError('SPEAKER_PCM_BOUNDS_INVALID');
    }
    if (typeof modelId !== 'string' || !modelId) throw new TypeError('APPROVED_SPEAKER_MODEL_ID_REQUIRED');
    if (!Array.isArray(executionProviders) || executionProviders.some(x => !['webgpu', 'wasm'].includes(x))) {
      throw new TypeError('UNSUPPORTED_ONNX_EXECUTION_PROVIDER');
    }
    const model = await modelResolver(modelId);
    if (!model || model.approved !== true || !model.bytes) throw new Error('SPEAKER_MODEL_NOT_APPROVED');
    const session = await sessionFactory(model.bytes, {executionProviders});
    const inputName = session.inputNames?.[0];
    if (!inputName) throw new Error('ONNX_MODEL_INPUT_MISSING');
    const tensor = tensorFactory(monoPcm, [1, monoPcm.length]);
    const output = await session.run({[inputName]: tensor});
    const outputName = session.outputNames?.[0];
    const raw = output?.[outputName]?.data;
    if (!raw || typeof raw.length !== 'number' || raw.length < 1) throw new Error('SPEAKER_EMBEDDING_OUTPUT_MISSING');
    let normSq = 0;
    for (let i = 0; i < raw.length; i++) {
      if (!Number.isFinite(raw[i])) throw new Error('SPEAKER_EMBEDDING_NONFINITE');
      normSq += raw[i] * raw[i];
    }
    if (normSq === 0) throw new Error('SPEAKER_EMBEDDING_ZERO_NORM');
    const scale = 1 / Math.sqrt(normSq);
    const embedding = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) embedding[i] = raw[i] * scale;
    return embedding;
  };
}
