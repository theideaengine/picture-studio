// The server's routes against a stand-in ComfyUI and Ollama: no models, no graphics card, nothing outside a temporary folder.
// Run: node --test server.test.mjs
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { activeGenerators } from './helper-check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'picture-studio-test-'));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const inputs = new Map(); // what the stand-in ComfyUI holds in its own input folder
const queued = [];
const ollamaCtx = new Set();
let verdict = '{"nude":false,"sexual":false,"minor":false,"animal":false}', failJob = false, neverDone = false;
let helperText = 'a calm blue harbour at dawn', helperFails = false; // what the stand-in ComfyUI's text jobs (a card's prompt helper) write
const LOG = join(tmp, 'blocked.log'); // the studio under test writes its refusals here, never into the real blocked.log
const REAL_LOG = join(dirname(fileURLToPath(import.meta.url)), 'blocked.log');
const logState = () => (existsSync(REAL_LOG) ? `${statSync(REAL_LOG).size}:${statSync(REAL_LOG).mtimeMs}` : 'none');
const logBefore = logState();
const isTextJob = (wf) => !Object.values(wf).some((n) => /^Save/.test(n.class_type));
const body = async (req) => { const c = []; for await (const x of req) c.push(x); return Buffer.concat(c); };
const json = (res, v, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };

const comfy = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/system_stats') return json(res, { system: { argv: ['ComfyUI\\main.py'] }, devices: [] }); // portable: no folders named
  if (u.pathname === '/queue') return json(res, { queue_running: [], queue_pending: [] });
  if (u.pathname === '/object_info') return json(res, { UNETLoader: { display_name: 'Load Diffusion Model', input: { required: { unet_name: [['z_image_turbo_bf16.safetensors', 'other_model.safetensors']], weight_dtype: [['default', 'fp8_e4m3fn']] } } } });
  if (u.pathname === '/models') return json(res, ['diffusion_models', 'text_encoders', 'vae', 'custom_nodes']);
  if (u.pathname === '/models/diffusion_models') return json(res, ['sub\\z_image_turbo_bf16.safetensors']);
  if (u.pathname === '/models/text_encoders') return json(res, ['qwen_3_4b.safetensors']);
  if (u.pathname === '/models/vae') return json(res, ['ae.safetensors']);
  if (u.pathname === '/upload/image') {
    const name = /filename="([^"]+)"/.exec((await body(req)).toString('latin1'))[1];
    inputs.set(name, PNG);
    return json(res, { name, subfolder: 'studio', type: 'input' });
  }
  if (u.pathname === '/view') {
    const b = u.searchParams.get('type') === 'input' ? inputs.get(u.searchParams.get('filename')) : PNG;
    if (!b) return json(res, {}, 404);
    res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(b);
  }
  if (u.pathname === '/prompt') { queued.push(JSON.parse(await body(req)).prompt); return json(res, { prompt_id: 'job' + queued.length }); }
  if (u.pathname.startsWith('/history/')) {
    const id = u.pathname.slice(9);
    const wf = queued[Number(id.slice(3)) - 1];
    if (wf && isTextJob(wf)) return json(res, { [id]: helperFails ? { status: { status_str: 'error', messages: [] } } : { status: { status_str: 'success', completed: true }, outputs: { 'studio-helper-text': { text: [helperText] } } } });
    if (neverDone) return json(res, {});
    return json(res, { [id]: failJob ? { status: { status_str: 'error', messages: [['execution_error', { exception_message: 'out of memory' }]] } }
      : { status: { status_str: 'success', completed: true }, outputs: { 1: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] } } } });
  }
  json(res, {}, 404);
});
const ollama = createServer(async (req, res) => {
  const b = JSON.parse(await body(req));
  ollamaCtx.add(b.options?.num_ctx);
  const mark = b.format === 'json' && String(b.prompt).includes('HELPER-NG'); // a text the AI check must refuse
  if (b.format === 'json' && String(b.prompt).includes('HELPER-NOANSWER')) return json(res, { response: 'I cannot say.' });
  if (b.format !== 'json' && String(b.prompt).includes('Idea: WRITER-')) return json(res, { response: /Idea: (WRITER-\S+)/.exec(b.prompt)[1].replace('WRITER', 'HELPER') }); // the prompt writer's own text
  json(res, { response: mark ? '{"nude":true,"sexual":false,"minor":false,"animal":false}' : b.format === 'json' ? verdict : 'a red bicycle' });
});
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
let port, studio, base, token;
const pageToken = async (from) => /<meta name="studio-token" content="([0-9a-f]{64})">/.exec(await (await fetch(from + '/')).text())?.[1];
const call = async (path, b, headers = {}) => {
  const r = await fetch(base + path, b === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Studio-Token': token, ...headers }, body: Buffer.isBuffer(b) ? b : JSON.stringify(b) });
  return { code: r.status, headers: r.headers, j: await r.clone().json().catch(() => null), r };
};
const until = async (f, ms = 15000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) throw new Error('waited too long'); await new Promise((r) => setTimeout(r, 100)); } };

before(async () => {
  const [c, o] = [await listen(comfy), await listen(ollama)];
  const probe = createServer(); port = await listen(probe); await new Promise((r) => probe.close(r));
  base = `http://127.0.0.1:${port}`;
  mkdirSync(join(tmp, 'models', 'vae'), { recursive: true });
  mkdirSync(join(tmp, 'models', 'bin'), { recursive: true });
  writeFileSync(join(tmp, 'models', 'vae', 'mine.safetensors'), 'x');
  studio = spawn(process.execPath, ['server.mjs'], { cwd: HERE, stdio: 'ignore', env: { ...process.env, PORT: String(port), HOST: '', STUDIO_OPEN: '', STUDIO_HOSTS: '', STUDIO_CARDS: '[]', STUDIO_VIDEO_CARD: '',
    BLOCKED_LOG: LOG, WRITER_BACKEND: '', WRITER_MODEL: 'test', COMFY_URL: `http://127.0.0.1:${c}/`, OLLAMA_URL: `http://127.0.0.1:${o}/`, PICTURES_DIR: join(tmp, 'pictures'), COMFY_INPUT: join(tmp, 'no-such-input'),
    COMFY_OUTPUT: join(tmp, 'no-such-output'), MODEL_ROOTS: join(tmp, 'models'), TRASH_DIR: join(tmp, 'models', 'bin') } });
  await until(() => fetch(base + '/api/health').then((r) => r.ok).catch(() => false));
  token = await pageToken(base);
});
after(() => { studio?.kill(); comfy.close(); comfy.closeAllConnections(); ollama.close(); ollama.closeAllConnections(); rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); });

test('models are found through ComfyUI, without the right model folder', async () => {
  const { j } = await call('/api/templates');
  assert.deepEqual(j.find((t) => t.id === 'image_z_image_turbo').missing, []);
  assert.ok(j.find((t) => t.id === 'flux_schnell').missing.length > 0);
});
test('with ComfyUI closed and no model folder nothing is called "not installed"', async () => {
  const probe = createServer(); const p2 = await listen(probe); await new Promise((r) => probe.close(r));
  const s = spawn(process.execPath, ['server.mjs'], { cwd: HERE, stdio: 'ignore', env: { ...process.env, PORT: String(p2), HOST: '', STUDIO_OPEN: '', STUDIO_CARDS: '[]', COMFY_URL: 'http://127.0.0.1:9', OLLAMA_URL: 'http://127.0.0.1:9', BLOCKED_LOG: LOG,
    PICTURES_DIR: join(tmp, 'pictures2'), MODEL_ROOTS: join(tmp, 'none') } });
  try {
    const list = await until(() => fetch(`http://127.0.0.1:${p2}/api/templates`).then((r) => r.json()).catch(() => null));
    assert.ok(list.every((t) => t.missing.length === 0));
    const adv = await fetch(`http://127.0.0.1:${p2}/api/advanced/flux_schnell`);
    assert.equal(adv.status, 503); assert.match((await adv.json()).error, /ComfyUI is not open/);
  } finally { s.kill(); await new Promise((r) => s.once('exit', r)); }
});
test('a picture card works when ComfyUI\'s input folder is not known, whatever the file is called', async () => {
  const up = await call('/api/upload?name=' + encodeURIComponent('my..photo (1).jfif'), PNG);
  assert.equal(up.code, 200);
  assert.match(up.j.name, /^studio\/picture-studio-\d+-[\w-]+\.png$/);
  const seen = await call('/api/input?name=' + encodeURIComponent(up.j.name));
  assert.equal(seen.code, 200); assert.equal(seen.headers.get('content-type'), 'image/png');
  const g = await call('/api/generate', { template: 'utility_z_image_turbo_2k_upscaler.app', images: { 77: up.j.name } });
  assert.equal(g.code, 200, JSON.stringify(g.j));
  const gone = await call('/api/generate', { template: 'utility_z_image_turbo_2k_upscaler.app', images: { 77: 'studio/gone.png' } });
  assert.equal(gone.code, 400); assert.match(gone.j.error, /no longer there/);
});
test('only pictures are taken, and only through the studio folder', async () => {
  assert.equal((await call('/api/upload?name=a.png', Buffer.from('<html>not a picture</html>'))).code, 400);
  for (const n of ['../x.png', 'studio/../x.png', 'studio/a.png [output]', 'C:/x.png']) assert.equal((await call('/api/input?name=' + encodeURIComponent(n))).code, 404, n);
});
test('a job runs, lands in the gallery and can be deleted', async () => {
  const g = await call('/api/generate', { template: 'image_z_image_turbo', prompt: 'a red bicycle', seed: 7 });
  assert.equal(g.code, 200, JSON.stringify(g.j));
  const p = await until(async () => (await call('/api/pictures')).j.find((x) => x.seed === 7));
  assert.equal(p.prompt, 'a red bicycle');
  assert.equal((await call('/api/pictures/delete', { file: p.file })).code, 200);
  assert.ok(!readdirSync(join(tmp, 'pictures')).some((f) => f.startsWith(p.file)));
});
test('word check, AI check and an unreadable answer all refuse before ComfyUI gets the job', async () => {
  const n = queued.length;
  assert.equal((await call('/api/generate', { template: 'image_z_image_turbo', prompt: 'a nude statue' })).code, 400);
  verdict = '{"nude":true,"sexual":false,"minor":false,"animal":false}';
  assert.equal((await call('/api/generate', { template: 'image_z_image_turbo', prompt: 'words only the model understands' })).code, 400);
  verdict = '{"nude":false,"sexual":false,"minor":false,"animal":false}';
  assert.equal((await call('/api/generate', { template: 'image_z_image_turbo', prompt: 'a lamp', advanced: { '57:27|text': 'naked' } })).code, 400);
  assert.equal(queued.length, n);
});
test('every Ollama call uses one context size (another one loads the model again)', async () => {
  assert.equal((await call('/api/write-prompt', { idea: 'a red bicycle', template: 'image_z_image_turbo' })).code, 200);
  assert.deepEqual([...ollamaCtx], [8192]);
});
test('what the prompt writer writes goes through the AI check too', async () => {
  const write = (idea) => call('/api/write-prompt', { idea, template: 'image_z_image_turbo' });
  const refused = await write('WRITER-NG');
  assert.equal(refused.code, 400); assert.equal(refused.j.text, undefined);
  assert.match(readFileSync(LOG, 'utf8'), /writer-ai-check/);
});
test('a failed job is shown with its reason', async () => {
  failJob = true;
  const g = await call('/api/generate', { template: 'image_z_image_turbo', prompt: 'a blue door', seed: 8 });
  const j = await until(async () => (await call('/api/jobs')).j.find((x) => x.id === g.j.id && x.status === 'error'));
  failJob = false;
  assert.match(j.error, /out of memory/);
});
test('a job ends with a reason when ComfyUI closes or crashes under it', async () => {
  neverDone = true;
  const at = comfy.address().port;
  const g = await call('/api/generate', { template: 'image_z_image_turbo', prompt: 'a green gate', seed: 9 });
  assert.equal(g.code, 200, JSON.stringify(g.j));
  await new Promise((r) => { comfy.close(r); comfy.closeAllConnections(); });
  try {
    const j = await until(async () => (await call('/api/jobs')).j.find((x) => x.id === g.j.id && x.status === 'error'), 20000);
    assert.match(j.error, /closed or crashed/);
  } finally {
    neverDone = false;
    await new Promise((r) => comfy.listen(at, '127.0.0.1', r));
  }
});
test('other sites cannot post, rebind or frame the page', async () => {
  assert.equal((await call('/api/models/empty-trash', { confirm: 'EMPTY' }, { Origin: 'https://evil.example' })).code, 403);
  const code = await new Promise((r) => request({ port, host: '127.0.0.1', path: '/api/pictures', headers: { Host: 'evil.example' } }, (x) => { x.resume(); r(x.statusCode); }).end());
  assert.equal(code, 421);
  const page = await call('/');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
});
test('a change needs the token of this start, with or without an Origin header', async () => {
  const path = join(tmp, 'models', 'vae', 'token.safetensors');
  writeFileSync(path, 'x');
  const post = (headers) => fetch(base + '/api/models/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ path }) }).then((r) => r.status);
  for (const headers of [{}, { 'X-Studio-Token': '' }, { 'X-Studio-Token': '0'.repeat(64) }, { Origin: base }]) assert.equal(await post(headers), 403, JSON.stringify(headers));
  assert.ok(existsSync(path), 'nothing was deleted');
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.ok(!(await (await fetch(base + '/')).text()).includes('__STUDIO_TOKEN__'));
  const script = await (await fetch(base + '/app.js')).text();
  assert.equal([...script.matchAll(/method: 'POST'/g)].length, [...script.matchAll(/method: 'POST', headers: (JSON_)?AUTH/g)].length, 'every POST of the page sends the token');
  rmSync(path);
});
test('model files: trash, put back, nothing outside the folders', async () => {
  const path = join(tmp, 'models', 'vae', 'mine.safetensors');
  writeFileSync(join(tmp, 'outside.safetensors'), 'x');
  assert.notEqual((await call('/api/models/delete', { path: join(tmp, 'outside.safetensors') })).code, 200);
  assert.ok(existsSync(join(tmp, 'outside.safetensors')));
  assert.equal((await call('/api/models/delete', { path })).code, 200);
  const m = (await call('/api/models')).j;
  assert.equal(m.models.length, 0); // a trash folder inside the model folder is not listed as models
  assert.equal(m.trash.length, 1);
  assert.equal((await call('/api/models/restore', { trashPath: m.trash[0].trashPath })).code, 200);
  assert.ok(existsSync(path));
});
test('bad requests get an answer, not a crash', async () => {
  for (const b of [null, [], 5]) assert.equal((await call('/api/generate', b)).code, 400);
  assert.equal((await call('/pictures/%E0%A4%A')).code >= 400, true);
  assert.equal((await call('/api/health')).code, 200);
});

const H3 = 'image_minimax_h3_image_t2i';
const textJobs = () => queued.filter(isTextJob).length;
test('text a prompt helper writes is checked, then queued as fixed text', async () => {
  helperText = 'a calm blue harbour at dawn, fishing boats, soft light';
  const n = queued.length;
  const g = await call('/api/generate', { template: H3, prompt: 'a red bicycle', seed: 11 });
  assert.equal(g.code, 200, JSON.stringify(g.j));
  assert.equal(queued.length, n + 2); // the helper's own job first, then the card's job
  assert.ok(isTextJob(queued[n]) && !isTextJob(queued[n + 1]));
  const main = queued[n + 1];
  assert.equal(main['23:22'].class_type, 'PrimitiveStringMultiline');
  assert.equal(main['23:22'].inputs.value, helperText);
  assert.deepEqual(activeGenerators(main), []); // nothing writes text inside ComfyUI any more
});
test('helper text that the word check refuses never reaches ComfyUI as a picture job', async () => {
  helperText = 'a nude statue in a park';
  const n = queued.length;
  const g = await call('/api/generate', { template: H3, prompt: 'a red bicycle', seed: 12 });
  assert.equal(g.code, 400); assert.match(g.j.error, /prompt helper/);
  assert.equal(queued.length, n + 1); // only the helper's job; no picture job
  assert.ok(isTextJob(queued[n]));
});
test('helper text that only the AI check refuses is refused too', async () => {
  helperText = 'HELPER-NG a quiet street at night';
  const n = queued.length;
  const g = await call('/api/generate', { template: H3, prompt: 'a red bicycle', seed: 13 });
  assert.equal(g.code, 400); assert.match(g.j.error, /prompt helper/);
  assert.equal(queued.filter((w) => !isTextJob(w)).length, queued.slice(0, n).filter((w) => !isTextJob(w)).length);
});
test('when the AI check cannot answer for helper text, the job is refused', async () => {
  helperText = 'HELPER-NOANSWER a quiet street at night'; // the stand-in model gives no readable verdict for this one
  const before = queued.filter((w) => !isTextJob(w)).length;
  const g = await call('/api/generate', { template: H3, prompt: 'a red bicycle', seed: 14 });
  assert.equal(g.code, 503); assert.match(g.j.error, /safety check could not run/);
  assert.equal(queued.filter((w) => !isTextJob(w)).length, before);
});
test('when the helper cannot write its text, nothing is queued', async () => {
  helperFails = true; helperText = 'a quiet street';
  const before = queued.filter((w) => !isTextJob(w)).length;
  const g = await call('/api/generate', { template: H3, prompt: 'a red bicycle', seed: 15 });
  helperFails = false;
  assert.equal(g.code, 503); assert.match(g.j.error, /could not write/);
  assert.equal(queued.filter((w) => !isTextJob(w)).length, before);
});
test('a card without a helper queues one job', async () => {
  const n = queued.length, t = textJobs();
  assert.equal((await call('/api/generate', { template: 'image_z_image_turbo', prompt: 'a red bicycle', seed: 16 })).code, 200);
  assert.equal(queued.length, n + 1); assert.equal(textJobs(), t);
});
test('Advanced cannot swap in a model file the card does not ship with', async () => {
  const Z = 'image_z_image_turbo';
  const before = queued.length;
  for (const adv of [{ '57:28|unet_name': 'other_model.safetensors' }, { '57:30|clip_name': 'some_checkpoint.safetensors' }, { '57:29|vae_name': 'sub/dir/other.safetensors' }]) {
    const g = await call('/api/generate', { template: Z, prompt: 'a lamp', advanced: adv });
    assert.equal(g.code, 400, JSON.stringify(adv)); assert.match(g.j.error, /own model files/);
  }
  assert.equal(queued.length, before);
  // its own file, with another folder in front, and a setting that is not a file, still work
  assert.equal((await call('/api/generate', { template: Z, prompt: 'a lamp', seed: 17, advanced: { '57:28|unet_name': 'sub\\z_image_turbo_bf16.safetensors', '57:28|weight_dtype': 'fp8_e4m3fn' } })).code, 200);
  const wf = queued.at(-1);
  assert.equal(wf['57:28'].inputs.weight_dtype, 'fp8_e4m3fn');
});
test('the Advanced list offers only the shipped model file', async () => {
  const { j } = await call('/api/advanced/image_z_image_turbo');
  const unet = j.find((f) => f.id === '57:28|unet_name');
  assert.equal(unet.locked, true);
  assert.deepEqual(unet.options, ['z_image_turbo_bf16.safetensors']);
  assert.ok(!j.find((f) => f.id === '57:28|weight_dtype').locked);
});
test('refusals go to the log file named by BLOCKED_LOG, not into the real one', async () => {
  assert.ok(existsSync(LOG) && /generate|ai-check|helper/.test(readFileSync(LOG, 'utf8')));
  assert.equal(logState(), logBefore);
});
