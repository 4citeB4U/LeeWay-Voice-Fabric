const test = require('node:test');
const assert = require('node:assert/strict');

async function engine() { return import('../src/speech-skills-engine.mjs'); }

test('missing receipt forces strict diplomatic prose and disables steering', async () => {
  const {resolveSpeechPlan} = await engine();
  const plan = resolveSpeechPlan({requestedMode:'storyteller_dispatch', receiptStatus:null});
  assert.equal(plan.mode, 'diplomatic_brief');
  assert.equal(plan.steeringEnabled, false);
  assert.equal(plan.steeringAlpha, 0);
});

test('conflict disables steering without silently changing receipt status', async () => {
  const {resolveSpeechPlan} = await engine();
  const plan = resolveSpeechPlan({requestedMode:'storyteller_dispatch', receiptStatus:'CONFLICT'});
  assert.equal(plan.mode, 'storyteller_dispatch');
  assert.equal(plan.receiptStatus, 'CONFLICT');
  assert.equal(plan.steeringEnabled, false);
  assert.equal(plan.steeringAlpha, 0);
});

test('open gap caps storyteller delivery at chief-of-staff cadence', async () => {
  const {resolveSpeechPlan} = await engine();
  assert.equal(resolveSpeechPlan({requestedMode:'storyteller_dispatch',receiptStatus:'OPEN_GAP'}).mode,'chief_of_staff_cadence');
});

test('numeric, version, hash and evidence-tag mismatch is rejected', async () => {
  const {assertSpeechTextIntegrity} = await engine();
  assert.throws(() => assertSpeechTextIntegrity('Build v1.2.3 at 10.5%; status OPEN_GAP; hash abcdef1234567890',
    'Build v1.2.4 at 10.5%; status FACT; hash abcdef1234567890'), {code:'SPEECH_NUMERIC_OR_TAG_MISMATCH'});
});

test('preserved identifiers must remain present in the spoken text', async () => {
  const {assertSpeechTextIntegrity} = await engine();
  assert.throws(() => assertSpeechTextIntegrity('Use build R24 now','Use build R25 now',['R24']), {code:'SPEECH_PRESERVED_TOKEN_MISSING'});
});

test('prosody chunks retain decimals, IPv4 values, hashes and version strings', async () => {
  const {chunkProsody} = await engine();
  const source = 'Runtime 1.2.3 uses 192.168.1.10. Receipt abcdef1234567890 remains OPEN_GAP.';
  const chunks = chunkProsody(source,'diplomatic_brief',7);
  assert.equal(chunks.map(chunk => chunk.text).join(' '), source);
  assert.ok(chunks.every(chunk => chunk.epoch === 7));
});

test('streaming requires receipt guard and checks generation currency around async synthesis', async () => {
  const {streamSpeechChunks} = await engine();
  const events = [];
  let current = true;
  const renderer = {async *synthesizeChunk(chunk) { yield new Float32Array([1]); current = false; yield new Float32Array([2]); }};
  const frames = [];
  for await (const frame of streamSpeechChunks({
    text:'Agent Lee reports 3 verified items.',
    contract:{requestId:'speech-1',requestedMode:'chief_of_staff_cadence',receiptStatus:'FACT',preservedTokens:['3'],controls:{}},
    renderer,epoch:2,isCurrent:() => current,signal:new AbortController().signal,
    receiptGuard:async () => ({status:'FACT'}),onTelemetry:event => events.push(event),
  })) frames.push(frame);
  assert.equal(frames.length,1);
  assert.equal(frames[0].epoch,2);
  assert.ok(events.some(event => event.type === 'chunk_dropped'));
});

test('renderer receives disabled steering for conflicts and validated acoustic controls', async () => {
  const {streamSpeechChunks} = await engine();
  let received;
  const renderer = {async *synthesizeChunk(chunk, contract) { received = contract; yield new Float32Array([0.25]); }};
  for await (const _ of streamSpeechChunks({
    text:'The finding remains disputed.',
    contract:{requestId:'speech-2',requestedMode:'storyteller_dispatch',receiptStatus:'CONFLICT',controls:{pace:1.1,pitch:1,exaggeration:0.2,volume:0.7}},
    renderer,epoch:1,isCurrent:() => true,receiptGuard:async () => ({status:'CONFLICT'}),
  })) {}
  assert.equal(received.steering.enabled,false);
  assert.equal(received.steering.alpha,0);
  assert.equal(received.controls.pace,1.1);
});

test('ONNX speaker embeddings require approved model bytes and are L2 normalized', async () => {
  const {createOnnxSpeakerEmbeddingExtractor} = await engine();
  const extract = createOnnxSpeakerEmbeddingExtractor({
    modelResolver:async id => ({approved:id==='approved',bytes:new Uint8Array([1])}),
    sessionFactory:async () => ({inputNames:['pcm'],outputNames:['embedding'],run:async () => ({embedding:{data:new Float32Array([3,4])}})}),
    tensorFactory:(data,dims) => ({data,dims}),
  });
  const result = await extract({monoPcm:new Float32Array([0.1,0.2]),modelId:'approved'});
  assert.ok(Math.abs(result[0]-0.6)<1e-6);
  assert.ok(Math.abs(result[1]-0.8)<1e-6);
  await assert.rejects(() => extract({monoPcm:new Float32Array([0.1]),modelId:'unapproved'}), /SPEAKER_MODEL_NOT_APPROVED/);
});
