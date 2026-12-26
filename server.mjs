#!/usr/bin/env node
// Picture Studio: pick a model/template, type, get a picture or video. Plus a Models tab to see and delete model files.
// Runs on a ComfyUI that is already open (Comfy Desktop or any ComfyUI, default :8188). No npm install.
// Start: node server.mjs   → http://127.0.0.1:7810
// Settings come from environment variables, see README.md.
// Pictures/videos + their prompts: ./pictures/ (one .json next to every file).
// Deleted models go to the trash folder first (restore possible); "Empty trash" removes them for good.

import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, statSync, renameSync, rmSync, createReadStream, openSync, readSync, closeSync, appendFileSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { copyFileSync, rmdirSync, unlinkSync, realpathSync } from 'node:fs';
import { pipeline } from 'node:stream';
import { homedir } from 'node:os';
import { FAMILY_OF, RULES, PLATFORM } from './writer-rules.mjs';
import { safetyCheck, BLOCK_MESSAGE } from './safety.mjs';
import { askOllama, askComfy, runComfyText, refuses, expand, MAX_CHECK_CHARS, OLLAMA_CTX, AI_BLOCK_MESSAGE, AI_DOWN_MESSAGE } from './ai-check.mjs';
import { helperSwitches, activeGenerators, writerJob, freeze, windows } from './helper-check.mjs';
import { join, dirname, basename, relative, resolve, sep, extname, delimiter, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// Every refusal is logged (time, where, matched words — never the prompt) so a pattern shows up.
// BLOCKED_LOG names another file (the tests use it, so they never write into the real log).
const logBlock = (where, words) => { try { appendFileSync(process.env.BLOCKED_LOG?.trim() || join(HERE, 'blocked.log'), `${new Date().toISOString()} ${where} ${words.join(', ')}\n`); } catch { /* ignore */ } };

// ---------- settings (environment variables; defaults suit a standard ComfyUI Desktop install) ----------
const env = (k, d) => (process.env[k] ?? '').trim() || d;
const PORT = Number(env('PORT', '7810'));
const BIND = env('HOST', '127.0.0.1');
const COMFY = env('COMFY_URL', 'http://127.0.0.1:8188').replace(/\/+$/, '');
const OLLAMA = env('OLLAMA_URL', 'http://127.0.0.1:11434').replace(/\/+$/, '');
const WRITER_MODEL = env('WRITER_MODEL', 'gemma4:12b');
const COMFY_HOME = join(homedir(), 'Documents', 'ComfyUI');
// ComfyUI's input folder: Picture Studio's own upload copies live in its studio/ subfolder.
let COMFY_INPUT = resolve(env('COMFY_INPUT', join(COMFY_HOME, 'input')));
// Where ComfyUI writes its own copy of every result; deleting a picture here also removes that copy.
let COMFY_OUTPUT = resolve(env('COMFY_OUTPUT', join(COMFY_HOME, 'output')));
// Without COMFY_INPUT / COMFY_OUTPUT the folders are read from ComfyUI itself (its --input-directory / --output-directory),
// so Comfy Desktop's own folders are found without any setup.
let comfyDirsRead = false;
async function readComfyDirs() {
  if (comfyDirsRead) return;
  try {
    const st = await (await fetch(`${COMFY}/system_stats`, { signal: AbortSignal.timeout(3000) })).json();
    const argv = st.system?.argv ?? [];
    const arg = (flag) => { const i = argv.indexOf(flag); return i >= 0 && typeof argv[i + 1] === 'string' ? argv[i + 1] : null; };
    // Picture Studio deletes files in these folders, so they are taken over only from a ComfyUI on this machine, and only
    // when they are existing folders; a remote ComfyUI never chooses a folder here (set COMFY_INPUT / COMFY_OUTPUT instead).
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(COMFY).hostname);
    const usable = (d) => { try { return local && typeof d === 'string' && isAbsolute(d) && statSync(d).isDirectory(); } catch { return false; } };
    const base = arg('--base-directory');
    const inDir = arg('--input-directory') ?? (base && join(base, 'input'));
    const outDir = arg('--output-directory') ?? (base && join(base, 'output'));
    if (!process.env.COMFY_INPUT?.trim() && usable(inDir)) COMFY_INPUT = resolve(inDir);
    if (!process.env.COMFY_OUTPUT?.trim() && usable(outDir)) COMFY_OUTPUT = resolve(outDir);
    comfyDirsRead = true;
  } catch { /* ComfyUI not up yet: asked again on the next status check */ }
}
const OUT_ROOT = resolve(env('PICTURES_DIR', join(HERE, 'pictures')));
// Model folders the Models page reads: MODEL_ROOTS = folders separated by ";" (Windows) or ":" (Linux/macOS), optionally "Label=folder".
const ROOTS = env('MODEL_ROOTS', join(COMFY_HOME, 'models')).split(delimiter).map((s) => s.trim()).filter(Boolean).map((s, i) => {
  const m = /^([^=\\/]+)=(.+)$/.exec(s);
  const path = resolve(m ? m[2] : s);
  return { id: 'root' + i, label: m ? m[1] : (basename(path) || path), path };
}).filter((r) => existsSync(r.path));
const TRASH = resolve(env('TRASH_DIR', join(ROOTS[0]?.path ?? join(COMFY_HOME, 'models'), '_trash')));
const MODEL_EXT = new Set(['.safetensors', '.gguf', '.ckpt', '.pt', '.pth', '.bin', '.sft']);
mkdirSync(OUT_ROOT, { recursive: true });

// Only these host names reach the server, and anything that changes state must come from our own page. A web page open
// in the browser could otherwise POST to this port (e.g. to empty the model trash), and a DNS-rebinding page could read the gallery.
const HOST_NAMES = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`, ...env('STUDIO_HOSTS', '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)]);
const ORIGINS = new Set([...HOST_NAMES].flatMap((h) => [`http://${h}`, `https://${h}`]));
// One token per start, written into the served page. Every request that changes something must send it back, so a
// blind request (a script, an add-on, a page elsewhere) is refused even without an Origin header.
const PAGE_TOKEN = randomBytes(32).toString('hex');
const tokenOk = (given) => {
  const a = Buffer.from(String(given ?? '')), b = Buffer.from(PAGE_TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
};
// A picture handed to a model must be one this studio uploaded. ComfyUI reads "name [output]" as "take it from the
// output folder": so no brackets, no paths.
const okInput = (name) => typeof name === 'string' && !name.includes('..') && /^studio\/[\w.-]+$/.test(name);
/** The picture type by its first bytes ('.png', '.jpg', '.webp'), or null. */
const pictureExt = (buf) => (buf.length <= 12 ? null : buf.readUInt32BE(0) === 0x89504e47 ? '.png' : buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff ? '.jpg'
  : buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP' ? '.webp' : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- templates ----------
const SHAPES = {
  wide: { w: 1344, h: 768, aspect: '16:9 (Widescreen)' },
  square: { w: 1024, h: 1024, aspect: '1:1 (Square)' },
  tall: { w: 768, h: 1344, aspect: '9:16 (Portrait Widescreen)' },
  feed: { w: 1024, h: 1280, aspect: '3:4 (Portrait Standard)' }, // Instagram post (4:5; templates with a ratio picker use 3:4)
};

// Built-in quick H3 card: MiniMax H3 Image without the prompt helper (fast, ~20 s warm).
const H3_QUICK = {
  id: 'builtin_h3_quick', group: 'Pictures', title: 'MiniMax H3 (quick)', kind: 'image', thumb: 'image_minimax_h3_image_t2i-1.webp',
  note: 'Good for places and objects. No prompt helper, so describe everything yourself.',
  example: 'luxury villa terrace with infinity pool overlooking the sea at sunset, palm trees, warm bronze tones',
  prompt: ['cond', 'prompt'], images: [], duration: null, seeds: [['ks', 'seed']], shape: ['cond'],
  workflow: {
    m: { class_type: 'UNETLoader', inputs: { unet_name: 'minimax_h3_image_pruned_int8_convrot.safetensors', weight_dtype: 'default' } },
    c: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', type: 'minimax', device: 'default' } },
    v: { class_type: 'VAELoader', inputs: { vae_name: 'minimax_h3_image_vae_fp16.safetensors' } },
    cond: { class_type: 'MiniMaxH3ImageConditioning', inputs: { clip: ['c', 0], vae: ['v', 0], prompt: '', width: 1344, height: 768 } },
    neg: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['cond', 0] } },
    ks: { class_type: 'KSampler', inputs: { model: ['m', 0], positive: ['cond', 0], negative: ['neg', 0], latent_image: ['cond', 1],
      seed: 0, steps: 6, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    dec: { class_type: 'VAEDecode', inputs: { samples: ['ks', 0], vae: ['v', 0] } },
    save: { class_type: 'SaveImage', inputs: { filename_prefix: 'picture-studio', images: ['dec', 0] } },
  },
};

const TEMPLATES = [H3_QUICK, ...JSON.parse(readFileSync(join(HERE, 'templates.json'), 'utf8'))];
TEMPLATES.splice(0, 2, TEMPLATES[1], TEMPLATES[0]); // Z-Image Turbo first, then the quick H3 card
// Video templates pick their frame with a ResolutionSelector (LTX: fixed 16:9). Hand it the Shape choice, so a tall
// picture becomes a tall video instead of being cropped to wide.
for (const t of TEMPLATES) {
  if (t.kind === 'video' && !t.shape?.length) t.shape = Object.entries(t.workflow).filter(([, n]) => n.class_type === 'ResolutionSelector').map(([k]) => k);
}
// Prompt helper inside a template = a large text model that can write thousands of tokens, mostly on the CPU: an H3 edit
// sat 18 minutes in "Expanding the prompt". H3 Image Edit has a switch for it: off by default (Picture
// Studio's own writer does that job in seconds); it is still in Advanced. Cards without a switch are marked slow.
// Whatever a helper writes is written and checked before the job is queued (see /api/generate).
{
  const edit = TEMPLATES.find((t) => t.id === 'image_minimax_h3_image_edit');
  if (edit?.workflow['61']?.class_type === 'PrimitiveBoolean') edit.workflow['61'].inputs.value = false;
  // The H3 prompt-expander's own model card recommends at most 4096 new tokens (thinking + answer); the template asks for 8192 or more.
  for (const t of TEMPLATES) for (const n of Object.values(t.workflow)) if (/TextGenerate/.test(n.class_type) && n.inputs.max_length > 4096) n.inputs.max_length = 4096;
  // LTX picture-to-video changed the person's face during the clip. Lightricks: the start picture is a first-frame
  // guide, not an identity lock; raise the strength when the subject drifts (LTX-2 issue #255). The template's second pass uses 0.7.
  const ltx = TEMPLATES.find((t) => t.id === 'video_ltx2_5_i2v');
  for (const n of Object.values(ltx?.workflow ?? {})) if (n.class_type === 'LTXVImgToVideoInplace' && n.inputs.strength < 1) n.inputs.strength = 1;
  for (const t of TEMPLATES) {
    const gens = Object.values(t.workflow).filter((n) => /TextGenerate/.test(n.class_type) && (n.inputs.max_length ?? 0) > 2000);
    const switchedOff = t.id === 'image_minimax_h3_image_edit';
    if (gens.length && !switchedOff) t.slow = 'Rewrites your prompt first with a large text model: several minutes at high CPU load.';
  }
}
const byId = new Map(TEMPLATES.map((t) => [t.id, t]));

function modelNames(wf) {
  const names = new Set();
  for (const n of Object.values(wf)) for (const v of Object.values(n.inputs)) {
    if (typeof v === 'string' && MODEL_EXT.has(extname(v).toLowerCase())) names.add(basename(v.replace(/\\/g, '/')).toLowerCase());
  }
  return names;
}
const TEMPLATE_MODELS = TEMPLATES.map((t) => ({ title: t.title, names: modelNames(t.workflow) }));

// The model files a card ships with. The Advanced panel may pick among these only: another checkpoint or LoRA would change what
// the card draws without the text checks seeing it, so any other file is refused.
const shippedModels = new Map();
const allowedModels = (t) => { if (!shippedModels.has(t.id)) shippedModels.set(t.id, modelNames(t.workflow)); return shippedModels.get(t.id); };
const LOADER = /Loader|Lora|Checkpoint/i;
const LOADER_SETTINGS = new Set(['type', 'device', 'weight_dtype']); // how a loader reads its file, not which file
const isModelField = (cls, key, cur) => typeof cur === 'string' && (MODEL_EXT.has(extname(cur).toLowerCase()) || (LOADER.test(cls) && !LOADER_SETTINGS.has(key)));
const modelAllowed = (t, v) => { const n = String(v).trim(); return n.toLowerCase() === 'none' || allowedModels(t).has(basename(n.replace(/\\/g, '/')).toLowerCase()); };

function buildJob(t, b) {
  const wf = structuredClone(t.workflow);
  const set = (ref, value) => { wf[ref[0]].inputs[ref[1]] = value; };
  if (t.prompt) {
    const p = String(b.prompt ?? '').trim();
    if (!p) throw new Error('Write what you want first.');
    set(t.prompt, p);
  }
  for (const slot of t.images) {
    const name = b.images?.[slot.node];
    if (!name) throw new Error(`Add a picture for "${slot.label}".`);
    if (!okInput(name)) throw new Error(`Add the picture for "${slot.label}" again.`);
    wf[slot.node].inputs.image = name;
  }
  if (t.duration) {
    const d = Math.max(1, Math.min(20, Number(b.duration) || t.durationDefault || 5));
    set(t.duration, Number.isInteger(t.durationDefault) ? Math.round(d) : d);
  }
  const seed = Number.isInteger(b.seed) && b.seed >= 0 ? b.seed : Math.floor(Math.random() * 1e12);
  for (const ref of t.seeds) set(ref, seed);
  const shapeKey = Object.hasOwn(SHAPES, b.shape) ? b.shape : 'wide';
  const shape = SHAPES[shapeKey];
  for (const nid of t.shape ?? []) {
    const n = wf[nid];
    if (n.class_type === 'ResolutionSelector') n.inputs.aspect_ratio = shape.aspect;
    else { n.inputs.width = shape.w; n.inputs.height = shape.h; }
  }
  // Advanced panel: { "node|input": value } — only scalar inputs that exist in this template
  const seedKeys = new Set(t.seeds.map((r) => r.join('|')));
  for (const [k, v] of Object.entries(b.advanced ?? {})) {
    const [nid, key] = k.split('|');
    if (seedKeys.has(k)) continue; // the seed comes from the Seed field only
    if (!Object.hasOwn(wf, nid) || wf[nid].class_type === 'LoadImage' || !Object.hasOwn(wf[nid].inputs, key)) continue; // pictures only through the picture slots
    if (key === 'batch_size' || key === 'filename_prefix') continue; // one result per job ("How many" queues more jobs); the file name is Studio's
    const cur = wf[nid].inputs[key];
    if (cur === undefined || Array.isArray(cur) || Array.isArray(v) || (v !== null && typeof v === 'object')) continue;
    if (isModelField(wf[nid].class_type, key, cur) && !modelAllowed(t, v)) throw new Error(`${t.title} works only with its own model files. "${String(v).slice(0, 80)}" is not one of them.`);
    if (typeof cur === 'number') { const n = Number(v); if (Number.isFinite(n)) wf[nid].inputs[key] = n; }
    else if (typeof cur === 'boolean') wf[nid].inputs[key] = v === true || v === 'true';
    else wf[nid].inputs[key] = String(v);
  }
  for (const n of Object.values(wf)) if (/^Save/.test(n.class_type) && Object.hasOwn(n.inputs, 'filename_prefix')) n.inputs.filename_prefix = 'picture-studio/' + t.id; // every Save* node, also SaveImageAdvanced
  return { wf, seed };
}

// An uploaded picture, read from ComfyUI's input folder or, when that folder is not known here (portable ComfyUI, another
// computer), from ComfyUI itself.
const inputUrl = (name) => `/view?${new URLSearchParams({ filename: basename(name), subfolder: 'studio', type: 'input' })}`;
async function inputThere(name) {
  if (existsSync(join(COMFY_INPUT, name))) return true;
  try { const r = await comfy(inputUrl(name)); await r.body?.cancel(); return true; } catch (e) { return !/answered 4\d\d/.test(e.message); } // ComfyUI away: the job itself reports that
}

// Every text this request put into the job (prompt with its prefix, changed Advanced fields), for the word check. Text that
// only feeds a sampler's NEGATIVE input is left out: "child, teen" there is a precaution, and it cannot add anything to a picture.
// That holds only while cfg >= 1: below 1 the sampler draws TOWARD the negative text so then it is checked too.
function userTexts(t, wf) {
  const lowCfg = Object.values(wf).some((n) => Object.entries(n.inputs).some(([k, v]) => /cfg/i.test(k) && typeof v === 'number' && v < 1));
  const neg = new Set(), other = new Set();
  for (const n of Object.values(wf)) for (const [k, v] of Object.entries(n.inputs)) if (Array.isArray(v)) (/^negative/.test(k) ? neg : other).add(String(v[0]));
  const out = [];
  for (const [nid, n] of Object.entries(wf)) {
    if (!lowCfg && neg.has(nid) && !other.has(nid) && /TextEncode/.test(n.class_type)) continue;
    for (const [k, v] of Object.entries(n.inputs)) if (k !== 'filename_prefix' && typeof v === 'string' && v !== t.workflow[nid]?.inputs?.[k]) out.push(v); // filename_prefix = set by Studio, not the user
  }
  return out;
}

// ---------- advanced settings (read from ComfyUI's node definitions) ----------
let objectInfo = null;
async function nodeInfo() {
  if (!objectInfo) objectInfo = await (await comfy('/object_info')).json();
  return objectInfo;
}
const HIDDEN_KEYS = new Set(['filename_prefix', 'format', 'format.codec', 'codec', 'control_after_generate', 'device', 'batch_size']);
const SECTION = (cls) =>
  /Loader|LoraLoader/.test(cls) ? 'Model files' :
  /KSampler|Sampler|Scheduler|Sigmas|Guider|Noise|ModelSampling|CFG/.test(cls) ? 'Sampling' :
  /Latent|Resolution|Primitive(Int|Float)|Math/.test(cls) ? 'Size & length' :
  /CLIPTextEncode|String|Prompt|Text/.test(cls) ? 'Text' : 'Other';

async function advanced(t) {
  const info = await nodeInfo();
  const skip = new Set([t.prompt, t.duration, ...t.seeds].filter(Boolean).map((r) => r.join('|')));
  for (const s of t.images) skip.add(`${s.node}|image`);
  const fields = [];
  for (const [nid, n] of Object.entries(t.workflow)) {
    const def = info[n.class_type];
    if (!def || /^Save|^Preview|^LoadImage$|^CreateVideo$/.test(n.class_type)) continue;
    const specs = { ...(def.input?.required ?? {}), ...(def.input?.optional ?? {}) };
    for (const [key, value] of Object.entries(n.inputs)) {
      if (Array.isArray(value) || HIDDEN_KEYS.has(key) || skip.has(`${nid}|${key}`)) continue;
      const spec = specs[key];
      let type = typeof value === 'boolean' ? 'bool' : typeof value === 'number' ? 'number' : 'text';
      let options = null, min, max, step;
      if (spec) {
        if (Array.isArray(spec[0])) { type = 'choice'; options = spec[0]; }
        else if (spec[0] === 'COMBO') { type = 'choice'; options = spec[1]?.options ?? null; }
        else if (spec[0] === 'INT' || spec[0] === 'FLOAT') { ({ min, max, step } = spec[1] ?? {}); if (spec[0] === 'INT') step = step ?? 1; }
        else if (spec[0] === 'STRING' && (spec[1]?.multiline || String(value).length > 60)) type = 'longtext';
      }
      if (type === 'choice' && options && !options.includes(value)) options = [value, ...options];
      const locked = isModelField(n.class_type, key, value); // model files: only the ones this card ships with
      if (locked && type === 'choice' && options) options = options.filter((o) => modelAllowed(t, o) || o === value);
      fields.push({ id: `${nid}|${key}`, node: nid, nodeTitle: def.display_name || n.class_type, cls: n.class_type, key,
        value, type, options, min, max, step, locked, section: SECTION(n.class_type) });
    }
  }
  const order = ['Sampling', 'Size & length', 'Text', 'Model files', 'Other'];
  return fields.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section));
}
// ---------- graphics card switch (optional: only with two or more NVIDIA cards and Comfy Desktop's installations.json) ----------
// Comfy Desktop uses ONE card, fixed by `--cuda-device <UUID>` in its launchArgs (installations.json).
// Switching = rewrite that argument (backup first) and restart Comfy Desktop.
// The cards come from `nvidia-smi -L`, or from STUDIO_CARDS = JSON list [{"id":"big","label":"GPU 2 · 24 GB","uuid":"GPU-…","name":"<name nvidia-smi shows>"}].
// STUDIO_VIDEO_CARD = card id (gpu0, gpu1 … or your own id) that suits video and upscaling best; with STUDIO_VIDEO_CARD_ONLY=1 video jobs
// are refused while ComfyUI runs on another card. Without two cards or without installations.json the whole feature is off.
const INSTALLS = resolve(env('COMFY_INSTALLATIONS', join(process.env.APPDATA ?? join(homedir(), '.config'), 'Comfy Desktop', 'installations.json')));
const COMFY_EXE = env('COMFY_DESKTOP_EXE', 'C:/Program Files/Comfy Desktop/Comfy Desktop.exe');
function discoverCards() {
  let list = [];
  if (process.env.STUDIO_CARDS) {
    try { list = JSON.parse(process.env.STUDIO_CARDS).filter((c) => c?.id && c?.uuid).map((c) => ({ id: String(c.id), uuid: String(c.uuid), name: String(c.name ?? c.label ?? c.id), label: String(c.label ?? c.name ?? c.id) })); }
    catch { console.error('STUDIO_CARDS is not valid JSON: ignored.'); }
  } else {
    try {
      const out = execFileSync('nvidia-smi', ['-L'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
      for (const m of out.matchAll(/^GPU (\d+): (.+?) \(UUID: (GPU-[0-9a-f-]+)\)/gim)) {
        // Shown as "GPU 1", "GPU 2"; the model name is used only to tell which card ComfyUI reports, and is never shown.
        list.push({ id: 'gpu' + m[1], uuid: m[3], name: m[2].replace(/^NVIDIA\s+(GeForce\s+)?/i, ''), label: `GPU ${Number(m[1]) + 1}` });
      }
    } catch { /* no nvidia-smi: no card switch */ }
  }
  return list;
}
const CARD_LIST = discoverCards();
const CARD_SWITCH = CARD_LIST.length >= 2 && existsSync(INSTALLS) && existsSync(COMFY_EXE);
const CARDS = Object.fromEntries(CARD_SWITCH ? CARD_LIST.map((c) => [c.id, { uuid: c.uuid, label: c.label, short: c.label, name: c.name }]) : []);
const cardByDevice = (device = '') => { // the card ComfyUI reports (null when two cards share a name)
  const hits = Object.entries(CARDS).filter(([, c]) => c.name && device.toLowerCase().includes(c.name.toLowerCase()));
  return hits.length === 1 ? hits[0][0] : null;
};
const VIDEO_CARD = Object.hasOwn(CARDS, env('STUDIO_VIDEO_CARD', '')) ? env('STUDIO_VIDEO_CARD', '') : null;
const VIDEO_CARD_ONLY = VIDEO_CARD && /^(1|true|yes)$/i.test(env('STUDIO_VIDEO_CARD_ONLY', ''));
const CARD_FOR = (t) => {
  if (!VIDEO_CARD) return null;
  const video = t.kind === 'video', upscale = /seedvr2|upscal/.test(t.id);
  if (!video && !upscale) return null;
  const c = CARDS[VIDEO_CARD];
  return { card: VIDEO_CARD, short: c.short, only: Boolean(video && VIDEO_CARD_ONLY),
    why: `${video ? 'Video' : 'Upscaling'} is set to run on the ${c.label} (STUDIO_VIDEO_CARD).` };
};
let switching = null; // { to, since, error }

function configuredCard() {
  try {
    const data = JSON.parse(readFileSync(INSTALLS, 'utf8'));
    const args = data.map((i) => i.launchArgs ?? '').find((a) => a.includes('--cuda-device')) ?? '';
    const uuid = /--cuda-device[=\s]+(\S+)/.exec(args)?.[1];
    return Object.keys(CARDS).find((k) => CARDS[k].uuid === uuid) ?? null;
  } catch { return null; }
}
function writeCard(to) {
  const data = JSON.parse(readFileSync(INSTALLS, 'utf8'));
  const inst = data.find((i) => (i.launchArgs ?? '').includes('--cuda-device'));
  if (!inst) throw new Error('Comfy Desktop has no --cuda-device setting to change.');
  const args = inst.launchArgs.split(/\s+/);
  const at = args.findIndex((a) => a === '--cuda-device' || a.startsWith('--cuda-device='));
  if (at < 0) throw new Error('Comfy Desktop has no --cuda-device setting to change.');
  if (args[at] === '--cuda-device') args[at + 1] = CARDS[to].uuid; else args[at] = '--cuda-device=' + CARDS[to].uuid;
  inst.launchArgs = args.join(' ');
  const text = JSON.stringify(data, null, 2); // built before anything is written
  const keep = INSTALLS.replace(/\.json$/, `.json.pre-card-switch-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.bak`);
  copyFileSync(INSTALLS, keep);
  try { // only the newest backup stays
    for (const f of readdirSync(dirname(INSTALLS))) {
      const old = join(dirname(INSTALLS), f);
      if (old !== keep && f.startsWith(basename(INSTALLS).replace(/\.json$/, '.json.pre-card-switch-')) && f.endsWith('.bak')) rmSync(old, { force: true });
    }
  } catch { /* an old backup that stays is harmless */ }
  writeFileSync(INSTALLS + '.tmp', text);
  renameSync(INSTALLS + '.tmp', INSTALLS);
}
const killComfyDesktop = () => new Promise((res) => execFile('taskkill', ['/IM', basename(COMFY_EXE), '/T', '/F'], () => res()));
async function switchCard(to) {
  switching = { to, since: Date.now(), error: null };
  try {
    // The prompt writer (a model in Ollama) may sit on the card: unload it first so a big model does not share the memory with it.
    await fetch(`${OLLAMA}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: WRITER_MODEL, keep_alive: 0 }), signal: AbortSignal.timeout(8000) }).catch(() => {});
    writeCard(to);
    await killComfyDesktop();
    for (const j of jobs.values()) if (j.status === 'running') { j.status = 'cancelled'; j.preview = null; } // only now are they really gone
    await sleep(3000);
    spawn(COMFY_EXE, [], { detached: true, stdio: 'ignore' }).unref();
    for (let i = 0; i < 150; i++) { // up to 5 minutes for ComfyUI to answer on the new card
      await sleep(2000);
      // Comfy Desktop sometimes opens without launching ComfyUI: no answer after 75 s = close and open it once more.
      if (i === 37) {
        const up = await comfy('/system_stats').then(() => true).catch(() => false);
        if (!up) {
          switching.retry = true;
          await killComfyDesktop();
          await sleep(5000);
          spawn(COMFY_EXE, [], { detached: true, stdio: 'ignore' }).unref();
        }
      }
      try {
        const st = await (await comfy('/system_stats')).json();
        const name = (st.devices ?? []).find((d) => d.type === 'cuda')?.name ?? '';
        if (cardByDevice(name) === to) { objectInfo = null; switching = null; return; }
        if (name) throw new Error(`ComfyUI came back on ${name.replace(/^cuda:\d+\s*/, '').split(' : ')[0]}, not on the ${CARDS[to].short}.`);
      } catch (e) { if (/came back on/.test(e.message)) throw e; }
    }
    throw new Error('Comfy Desktop was restarted twice but ComfyUI did not answer within 5 minutes. If its window shows a Start button, press it.');
  } catch (e) { switching = { to, since: switching?.since ?? Date.now(), error: String(e.message) }; }
}
const cardInfo = (active) => (CARD_SWITCH ? { active, configured: configuredCard(), switching, cards: Object.fromEntries(Object.entries(CARDS).map(([k, c]) => [k, { label: c.label, short: c.short }])) } : null);

// ---------- ComfyUI ----------
async function comfy(path, init) {
  const r = await fetch(COMFY + path, { ...init, signal: AbortSignal.timeout(init?.body ? 120000 : 15000) });
  if (!r.ok) throw new Error(`ComfyUI ${path} answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r;
}

const jobs = new Map();

// Live progress: ComfyUI pushes step counts and preview frames over a websocket to the client that queued the job.
const CLIENT_ID = 'studio-' + Math.random().toString(36).slice(2);
let runningId = null;
const STAGE = (cls = '') =>
  /TextGenerate/.test(cls) ? 'Expanding the prompt' : /Loader/.test(cls) ? 'Loading the model' :
  /Sampler/.test(cls) ? 'Drawing' : /Decode/.test(cls) ? 'Finishing' : /^Save|CreateVideo/.test(cls) ? 'Saving' :
  /Encode|Conditioning/.test(cls) ? 'Reading the prompt' : /Upscale|SeedVR|VSR/.test(cls) ? 'Upscaling' : null;
function connectWs() {
  let ws;
  try { ws = new WebSocket(COMFY.replace(/^http/, 'ws') + '/ws?clientId=' + CLIENT_ID); } catch { setTimeout(connectWs, 5000); return; }
  ws.binaryType = 'arraybuffer';
  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      const d = m.data ?? {};
      const job = jobs.get(d.prompt_id ?? runningId);
      if (m.type === 'execution_start') { runningId = d.prompt_id; if (job) job.began = Date.now(); }
      else if (m.type === 'executing' && d.node && job) { runningId = d.prompt_id ?? runningId; job.stage = STAGE(job.classes?.[d.node]) ?? job.stage; job.step = job.steps = null; }
      else if (m.type === 'progress' && job) { job.step = d.value; job.steps = d.max; }
      else if (m.type === 'execution_interrupted' && job) { job.status = 'cancelled'; }
    } else {
      const job = jobs.get(runningId);
      const buf = Buffer.from(ev.data);
      if (!job || buf.length < 16 || buf.readUInt32BE(0) !== 1) return;
      job.preview = buf.subarray(8); job.previewType = buf.readUInt32BE(4) === 2 ? 'image/png' : 'image/jpeg'; job.previewN = (job.previewN ?? 0) + 1;
    }
  };
  ws.onclose = () => setTimeout(connectWs, 5000);
  ws.onerror = () => {};
}
connectWs();

async function poll(id) {
  const job = jobs.get(id);
  let gone = 0, refused = 0;
  for (let i = 0; ; i++) {
    await sleep(1500);
    if (job.status === 'cancelled') return;
    // 1 hour of WORK (a video behind a long queue must not time out while it waits), 6 hours in the queue.
    if (job.began ? Date.now() - job.began > 3600e3 : Date.now() - job.started > 6 * 3600e3) {
      job.status = 'error'; job.error = job.began ? 'No result after 1 hour — ComfyUI may be stuck.' : 'Still waiting after 6 hours — ComfyUI may be stuck.'; return;
    }
    let hist;
    try { hist = await (await comfy(`/history/${id}`)).json(); refused = 0; } catch (e) {
      // Slow answers are normal while ComfyUI works. A refused connection is not: nothing listens there any more, and the job went with it.
      refused = e?.cause?.code === 'ECONNREFUSED' ? refused + 1 : 0;
      if (refused >= 4) { job.status = 'error'; job.error = 'ComfyUI was closed or crashed while it worked on this job. Open it again and queue the job again.'; job.preview = null; return; }
      continue;
    }
    const entry = hist[id];
    if (!entry) {
      // Not finished. Every ~6 s: is it still in ComfyUI's queue? A restarted ComfyUI drops its queue without a word.
      if (i % 4 === 3) {
        try {
          const q = await (await comfy('/queue')).json();
          gone = [...(q.queue_running ?? []), ...(q.queue_pending ?? [])].some((x) => x[1] === id) ? 0 : gone + 1;
        } catch { /* ComfyUI away: keep waiting */ }
        if (gone >= 3) { job.status = 'error'; job.error = 'ComfyUI lost this job (it was restarted, or its queue was cleared). Queue it again.'; return; }
      }
      continue;
    }
    if (entry.status?.status_str === 'error') {
      if (entry.status.messages?.some((m) => m[0] === 'execution_interrupted')) { job.status = 'cancelled'; return; }
      const msg = entry.status.messages?.find((m) => m[0] === 'execution_error')?.[1]?.exception_message;
      job.status = 'error'; job.error = msg ? `ComfyUI: ${msg.trim().slice(0, 400)}` : 'ComfyUI reported an error.'; return;
    }
    if (!entry.status?.completed && entry.status?.status_str !== 'success') continue;
    const files = [];
    for (const out of Object.values(entry.outputs ?? {})) for (const list of Object.values(out)) {
      if (!Array.isArray(list)) continue;
      for (const f of list) if (f?.filename && f.type === 'output') files.push(f);
    }
    if (!files.length) { job.status = 'error'; job.error = 'ComfyUI finished but saved no file.'; return; }
    const f = files.find((x) => /\.(mp4|webm|mov)$/i.test(x.filename)) ?? files[files.length - 1];
    const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder ?? '', type: 'output' });
    let buf;
    for (let tries = 0; ; tries++) { // ComfyUI closing right now must not lose a finished picture
      try { buf = Buffer.from(await (await comfy(`/view?${q}`)).arrayBuffer()); break; } catch (e) { if (tries >= 3) throw e; await sleep(2000); }
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const name = `${stamp}-${job.template.replace(/[^a-z0-9_.-]/gi, '_')}-${job.seed}${extname(f.filename).toLowerCase()}`;
    writeFileSync(join(job.out, name), buf);
    job.seconds = Math.round((Date.now() - (job.began ?? job.started)) / 1000);
    writeFileSync(join(job.out, name + '.json'), JSON.stringify({
      template: job.template, title: job.title, prompt: job.prompt, shape: job.shape, duration: job.duration,
      seed: job.seed, seconds: job.seconds, advanced: job.advanced, inputs: job.inputs, libraryId: job.libraryId, made: new Date().toISOString(),
      comfyFile: [f.subfolder, f.filename].filter(Boolean).join('/'), // ComfyUI's own copy, removed with the picture
    }, null, 2));
    job.status = 'done'; job.file = name; job.preview = null;
    return;
  }
}
// A failure while saving (ComfyUI gone, disk full) ends this one job, not Picture Studio.
const watch = (id) => poll(id).catch((e) => { const j = jobs.get(id); if (j?.status === 'running') { j.status = 'error'; j.error = 'Could not save the result: ' + String(e.message).slice(0, 200); j.preview = null; } });

// ---------- pictures ----------
const MEDIA = /\.(png|jpe?g|webp|mp4|webm|mov)$/i;
// A picture's notes: "<file>.json" next to it (prompt, model, seed, time).
const notesOf = (f) => [f + '.json'];
// Typical seconds per model, from the pictures already made (median of the last 9).
function typical(templateId) {
  const times = gallery().filter((p) => p.template === templateId && p.seconds > 0).slice(0, 9).map((p) => p.seconds).sort((a, b) => a - b);
  return times.length ? times[Math.floor(times.length / 2)] : null;
}
let galleryCache = null;
function gallery() {
  const names = readdirSync(OUT_ROOT).filter((f) => MEDIA.test(f)).sort().reverse().slice(0, 600);
  const stamp = names.length + '|' + names[0] + '|' + statSync(OUT_ROOT).mtimeMs;
  if (galleryCache?.stamp === stamp) return galleryCache.list;
  const list = names.map((f) => {
    let info = {};
    for (const m of notesOf(f)) {
      try { info = JSON.parse(readFileSync(join(OUT_ROOT, m), 'utf8')); break; } catch { /* no notes */ }
    }
    if (info.template && !info.title) info.title = byId.get(info.template)?.title;
    return { ...info, file: f, video: /\.(mp4|webm|mov)$/i.test(f) };
  });
  galleryCache = { stamp, list };
  return list;
}

// ---------- models ----------
function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '_trash' && !e.name.startsWith('.') && resolve(p) !== TRASH) walk(p, out); }
    else if (MODEL_EXT.has(extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

let installedCache = null;
function installed() { // file names present in the model folders (refreshed every 20 s)
  if (installedCache && Date.now() - installedCache.at < 20000) return installedCache.set;
  const set = new Set();
  for (const root of ROOTS) for (const p of walk(root.path)) set.add(basename(p).toLowerCase());
  installedCache = { at: Date.now(), set };
  return set;
}
// The models ComfyUI itself sees: right for every install (portable, other drive, extra_model_paths.yaml), also without MODEL_ROOTS.
// Kept when ComfyUI is closed, so the cards do not jump to "not installed".
let comfyModels = { at: 0, set: new Set(), read: false }, comfyModelsBusy = null;
function readComfyModels() {
  if (Date.now() - comfyModels.at < 20000) return comfyModels.set;
  comfyModelsBusy ??= (async () => {
    try {
      const folders = (await (await comfy('/models')).json()).filter((f) => typeof f === 'string' && !/^(custom_nodes|configs)$/.test(f));
      const lists = await Promise.all(folders.map((f) => comfy('/models/' + encodeURIComponent(f)).then((r) => r.json()).catch(() => [])));
      comfyModels = { at: Date.now(), read: true, set: new Set(lists.flat().filter((n) => typeof n === 'string').map((n) => basename(n.replace(/\\/g, '/')).toLowerCase())) };
    } catch { comfyModels = { ...comfyModels, at: Date.now() - 15000 }; } // asked again in 5 s
    finally { comfyModelsBusy = null; }
    return comfyModels.set;
  })();
  return comfyModelsBusy;
}
// null = not known yet: ComfyUI has not answered and the model folder here is empty. Then no card may say "not installed".
async function haveModels() {
  const set = new Set([...installed(), ...await readComfyModels()]);
  return comfyModels.read || set.size ? set : null;
}
function models() {
  const files = [];
  for (const root of ROOTS) for (const p of walk(root.path)) {
    let st; try { st = statSync(p); } catch { continue; } // moved away while reading, or a broken link: must not break the page
    const rel = relative(root.path, p).split(sep).join('/');
    files.push({ path: p.split(sep).join('/'), name: basename(p), type: rel.includes('/') ? rel.split('/')[0] : '(top level)',
      root: root.id, rootLabel: root.label, size: st.size, modified: st.mtime.toISOString() });
  }
  const bySize = new Map();
  for (const f of files) {
    const lower = f.name.toLowerCase();
    f.usedBy = TEMPLATE_MODELS.filter((t) => t.names.has(lower)).map((t) => t.title);
    if (f.size > 50e6) { const k = f.size; bySize.set(k, [...(bySize.get(k) ?? []), f]); }
  }
  const groups = [];
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    // same size is not enough (LoRA pairs share sizes): compare a fingerprint of three 1 MB pieces
    const byPrint = new Map();
    for (const f of group) { const k = fingerprint(f.path, f.size); byPrint.set(k, [...(byPrint.get(k) ?? []), f]); }
    for (const g of byPrint.values()) if (g.length > 1) groups.push(g);
  }
  const byName = new Map();
  for (const f of files) byName.set(f.name.toLowerCase(), [...(byName.get(f.name.toLowerCase()) ?? []), f]);
  for (const g of byName.values()) {
    if (g.length < 2) continue;
    for (const f of g) if (g.some((o) => o !== f && o.size !== f.size)) f.sameNameOtherSize = g.filter((o) => o !== f).map((o) => `${o.rootLabel}: ${(o.size / 1e9).toFixed(2)} GB`);
  }
  for (const group of groups) {
    // keep = the copy in the first model folder, else the oldest; the others are marked as duplicates
    const keep = group.find((f) => f.root === ROOTS[0]?.id) ?? [...group].sort((a, b) => a.modified.localeCompare(b.modified))[0];
    for (const f of group) { f.duplicateOf = f === keep ? null : keep.path; f.duplicateOfLabel = f === keep ? null : keep.rootLabel; }
    keep.hasDuplicates = group.length - 1;
  }
  return files.sort((a, b) => a.type.localeCompare(b.type) || b.size - a.size);
}

const printCache = new Map();
function fingerprint(p, size) {
  const key = `${p}|${size}`;
  if (printCache.has(key)) return printCache.get(key);
  const fd = openSync(p, 'r');
  const hash = createHash('sha1');
  const buf = Buffer.alloc(1 << 20);
  for (const at of [0, Math.floor(size / 2), Math.max(0, size - buf.length)]) {
    const n = readSync(fd, buf, 0, buf.length, at);
    hash.update(buf.subarray(0, n));
  }
  closeSync(fd);
  const print = `${size}:${hash.digest('hex')}`;
  printCache.set(key, print);
  return print;
}

// Windows and macOS file names ignore case; on Linux "Models" and "models" are two folders.
const CASE_BLIND = process.platform === 'win32' || process.platform === 'darwin';
const norm = (x) => (CASE_BLIND ? x.toLowerCase() : x);
// The real place of a path (links and junctions followed), so a link inside a model folder cannot lead out of it.
const realOf = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
function insideRoots(p) {
  const abs = realOf(p);
  return ROOTS.some((r) => norm(abs).startsWith(norm(realOf(r.path)) + sep));
}

function trashList() {
  if (!existsSync(TRASH)) return [];
  const out = [];
  for (const day of readdirSync(TRASH, { withFileTypes: true })) {
    if (!day.isDirectory()) continue; // a stray file (Thumbs.db) must not break the Models page
    const metaFile = join(TRASH, day.name, '_restore.json');
    let meta = {};
    try { meta = JSON.parse(readFileSync(metaFile, 'utf8')); } catch { /* none */ }
    for (const e of readdirSync(join(TRASH, day.name), { withFileTypes: true })) {
      const f = e.name;
      if (!e.isFile() || f === '_restore.json' || f.endsWith('.tmp')) continue;
      const p = join(TRASH, day.name, f);
      out.push({ trashPath: p.split(sep).join('/'), name: f, size: statSync(p).size, from: meta[f] ?? null, deleted: day.name });
    }
  }
  return out;
}

// A rename is instant on one drive; across drives (a second model folder) it is a copy and a delete.
function moveFile(from, to) {
  try { renameSync(from, to); } catch (e) { if (e.code !== 'EXDEV') throw e; copyFileSync(from, to); unlinkSync(from); }
}

function moveToTrash(p) {
  if (!insideRoots(p) || !existsSync(p) || !MODEL_EXT.has(extname(p).toLowerCase())) throw new Error('Not a model file in the model folders.');
  const day = new Date().toISOString().slice(0, 10);
  const dir = join(TRASH, day);
  mkdirSync(dir, { recursive: true });
  let target = join(dir, basename(p));
  for (let i = 2; existsSync(target); i++) target = join(dir, basename(p).replace(/(\.[^.]+)$/, `-${i}$1`));
  moveFile(p, target); // same drive = instant
  const metaFile = join(dir, '_restore.json');
  let meta = {};
  try { meta = JSON.parse(readFileSync(metaFile, 'utf8')); } catch { /* new */ }
  meta[basename(target)] = resolve(p).split(sep).join('/');
  writeFileSync(metaFile + '.tmp', JSON.stringify(meta, null, 2)); renameSync(metaFile + '.tmp', metaFile);
}

function restore(trashPath) {
  const abs = realOf(trashPath);
  if (!norm(abs).startsWith(norm(realOf(TRASH)) + sep)) throw new Error('Not in the trash.');
  const meta = JSON.parse(readFileSync(join(dirname(abs), '_restore.json'), 'utf8'));
  const back = meta[basename(abs)];
  if (!back) throw new Error('No record of where this came from.');
  if (!insideRoots(back)) throw new Error('The folder this came from is not a model folder any more.');
  if (existsSync(back)) throw new Error('A file with that name is back in its folder already.');
  mkdirSync(dirname(back), { recursive: true });
  moveFile(abs, back);
  delete meta[basename(abs)];
  const metaFile = join(dirname(abs), '_restore.json');
  writeFileSync(metaFile + '.tmp', JSON.stringify(meta, null, 2)); renameSync(metaFile + '.tmp', metaFile);
}

// ---------- http ----------
function send(res, code, body, type = 'application/json') {
  if (res.headersSent) return res.end(); // an error after the answer has started: just close it
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}
async function readRaw(req, limit) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('Too big.'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}
const readJson = async (req) => {
  const raw = (await readRaw(req, 100_000)).toString('utf8') || '{}';
  let v; try { v = JSON.parse(raw); } catch { /* below */ }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error('Bad request.'), { status: 400 });
  return v;
};
// Requests still being checked count toward the queue limit, so a burst cannot slip past it.
let inflight = 0, uploading = 0;
// The AI check's answer for a text, kept 10 minutes: "Make 4" and "same prompt on all models" ask once, not once per job.
const verdicts = new Map();
const activeDevice = () => comfy('/system_stats').then((r) => r.json()).then((st) => (st.devices ?? []).find((d) => d.type === 'cuda')?.name ?? '').catch(() => '');

const COMFY_DOWN = 'ComfyUI is not open (or still loading). Open it, wait until it has loaded, try again.';
/** The AI check's answer for one text: from the 10-minute store, else from Ollama, else from the Qwen model inside ComfyUI. Throws when none can answer. */
async function aiVerdict(seen) {
  const now = Date.now();
  for (const [k, c] of verdicts) if (now - c.at > 600000) verdicts.delete(k);
  let v = verdicts.get(seen)?.v;
  if (v) return v;
  inflight++;
  try { v = await askOllama(seen, { ollama: OLLAMA, model: WRITER_MODEL }).catch(() => askComfy(seen, comfy)); } finally { inflight--; }
  verdicts.set(seen, { v, at: Date.now() });
  return v;
}
const aiDown = (res, e) => {
  logBlock('ai-check-down', [String(e.message).slice(0, 80)]);
  return send(res, 503, { error: /took too long/.test(e.message) ? 'The safety check waited 10 minutes behind a long job in ComfyUI and gave up. Try again when that job has finished.' : AI_DOWN_MESSAGE });
};
const HELPER_BLOCK = 'Blocked: the prompt helper of this card wrote text that Picture Studio does not make (nudity, sex or suggestive content). Nothing was made. Rewrite your prompt as a clothed, everyday picture.';
/** The checks for text a prompt helper wrote: word check, decoded text, then the AI check in pieces of at most MAX_CHECK_CHARS.
 *  Returns null when the text is fine, else { code, error }. Throws when the AI check cannot answer (= refused by the caller). */
async function checkHelperText(text) {
  if (!text.trim()) { logBlock('helper-empty', []); return { code: 503, error: 'The prompt helper of this card wrote nothing, so there is nothing to check. Nothing was made. Try again.' }; }
  if (text.includes('\uFFFD')) { logBlock('helper-unreadable', ['U+FFFD']); return { code: 400, error: HELPER_BLOCK }; }
  const seen = expand(text);
  const hit = safetyCheck(text) ?? (seen !== text ? safetyCheck(seen) : null);
  if (hit) { logBlock('helper', hit.words); return { code: 400, error: HELPER_BLOCK }; }
  return await aiRefuses(seen, 'helper-ai-check') ? { code: 400, error: HELPER_BLOCK } : null;
}
/** The AI check on a text of any length, in pieces of at most MAX_CHECK_CHARS. Throws when it cannot answer (= refused by the caller). */
async function aiRefuses(seen, log) {
  for (const piece of windows(seen, MAX_CHECK_CHARS)) {
    const v = await aiVerdict(piece);
    if (refuses(v)) { logBlock(log, [v.by, `nude=${v.nude}`, `sexual=${v.sexual}`, `minor=${v.minor}`, `animal=${v.animal}`, `words=${v.wordHit}`]); return true; }
  }
  return false;
}
/** The checks for a prompt the prompt writer wrote: word check, decoded text, AI check. Returns null when it is fine, else { code, error }. */
async function checkWritten(text) {
  const seen = expand(text);
  const hit = safetyCheck(text) ?? (seen !== text ? safetyCheck(seen) : null);
  if (hit) { logBlock('writer-output', hit.words); return { code: 400, error: BLOCK_MESSAGE(hit.words) }; }
  return await aiRefuses(seen, 'writer-ai-check') ? { code: 400, error: AI_BLOCK_MESSAGE } : null;
}

// The page loads only from this server, and no other site may show it in a frame (a click there could empty the model trash).
const PAGE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };

const server = async (req, res) => {
  for (const [k, v] of Object.entries(PAGE_HEADERS)) res.setHeader(k, v);
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, { error: 'Bad address.' }); } // "//" throws here
  const route = `${req.method} ${url.pathname}`;
  const host = String(req.headers.host ?? '').toLowerCase();
  if (!HOST_NAMES.has(host)) return send(res, 421, { error: 'Unknown host.' });
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    const sameOrigin = origin ? ORIGINS.has(String(origin).toLowerCase()) : site ? site === 'same-origin' || site === 'none' : true; // no Origin + no Sec-Fetch-Site = a script like curl, not a browser page
    if (!sameOrigin) return send(res, 403, { error: 'Cross-site request refused.' });
    if (!tokenOk(req.headers['x-studio-token'])) return send(res, 403, { error: 'This page is out of date. Reload it and try again.' });
  }
  try {
    if (req.method === 'GET' && url.pathname.startsWith('/comfy/')) { // template thumbnails, so the page never needs ComfyUI's own address
      const path = url.pathname.slice('/comfy'.length);
      if (!/^\/templates\/[\w.-]+\.(webp|png|jpe?g|mp4|webm)$/i.test(path)) return send(res, 404, { error: 'not found' }); // no /view
      const r = await comfy(path);
      const body = Buffer.from(await r.arrayBuffer());
      res.writeHead(200, { 'Content-Type': r.headers.get('content-type') ?? 'application/octet-stream', 'Cache-Control': 'max-age=86400' });
      return res.end(body);
    }
    if (route === 'GET /api/input') { // preview of a picture this studio uploaded ("Reuse settings")
      const name = String(url.searchParams.get('name') ?? '');
      const p = join(COMFY_INPUT, name);
      if (!okInput(name) || !/\.(png|jpe?g|webp)$/i.test(name)) return send(res, 404, { error: 'not found' });
      if (!existsSync(p)) {
        const buf = await comfy(inputUrl(name)).then((r) => r.arrayBuffer()).then((b) => Buffer.from(b)).catch(() => null);
        if (!buf || !pictureExt(buf)) return send(res, 404, { error: 'not found' });
        return send(res, 200, buf, { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' }[pictureExt(buf)]);
      }
      res.writeHead(200, { 'Content-Type': /\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg', 'Cache-Control': 'no-store' });
      return pipeline(createReadStream(p), res, () => {});
    }
    // The page's own fonts and backdrop (assets/): fixed names only, nothing else from the disk.
    if (req.method === 'GET' && /^\/assets\/(fonts\/)?[\w.-]+\.(woff2|webp)$/.test(url.pathname)) {
      const p = join(HERE, url.pathname.slice(1));
      if (!existsSync(p)) return send(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': p.endsWith('.webp') ? 'image/webp' : 'font/woff2', 'Cache-Control': 'max-age=604800' });
      return pipeline(createReadStream(p), res, () => {});
    }
    if (route === 'GET /') return send(res, 200, readFileSync(join(HERE, 'index.html'), 'utf8').replace('__STUDIO_TOKEN__', PAGE_TOKEN), 'text/html; charset=utf-8');
    if (route === 'GET /style.css') return send(res, 200, readFileSync(join(HERE, 'style.css')), 'text/css; charset=utf-8');
    if (route === 'GET /app.js') return send(res, 200, readFileSync(join(HERE, 'app.js')), 'text/javascript; charset=utf-8');
    if (route === 'GET /api/health') {
      try { await comfy('/system_stats'); await readComfyDirs(); return send(res, 200, { comfy: true }); } catch { return send(res, 200, { comfy: false }); }
    }
    if (route === 'GET /api/templates') {
      const have = await haveModels();
      const pics = gallery();
      return send(res, 200, TEMPLATES.map(({ workflow, ...t }, i) => ({ ...t, typical: typical(t.id), writes: RULES[FAMILY_OF(t.id, t.images.length > 0)]?.label ?? null, bestCard: CARD_FOR(t),
        missing: have ? [...TEMPLATE_MODELS[i].names].filter((n) => !have.has(n)) : [],
        ownThumb: t.thumb ? null : pics.find((p) => p.template === t.id && !p.video)?.file ?? null })));
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/advanced/')) {
      const t = byId.get(decodeURIComponent(url.pathname.slice('/api/advanced/'.length)));
      if (!t) return send(res, 404, { error: 'unknown template' });
      return send(res, 200, await advanced(t));
    }
    if (route === 'GET /api/status') {
      try {
        const [s, q] = await Promise.all([comfy('/system_stats').then((r) => r.json()), comfy('/queue').then((r) => r.json())]);
        const gpu = (s.devices ?? []).find((d) => d.type === 'cuda') ?? s.devices?.[0];
        const active = gpu ? cardByDevice(gpu.name) : null;
        return send(res, 200, { comfy: true, card: cardInfo(active), gpu: gpu ? { name: active && CARDS[active] ? CARDS[active].label : 'GPU',
          used: gpu.vram_total - gpu.vram_free, total: gpu.vram_total } : null,
          ram: s.system ? { used: s.system.ram_total - s.system.ram_free, total: s.system.ram_total } : null,
          running: q.queue_running?.length ?? 0, waiting: q.queue_pending?.length ?? 0 });
      } catch { return send(res, 200, { comfy: false, card: cardInfo(null) }); }
    }
    if (route === 'POST /api/card') { // switch ComfyUI to the other graphics card (restarts Comfy Desktop)
      if (!CARD_SWITCH) return send(res, 404, { error: 'The card switch is off: it needs two NVIDIA cards and Comfy Desktop.' });
      const { to, force } = await readJson(req);
      if (typeof to !== 'string' || !Object.hasOwn(CARDS, to)) return send(res, 400, { error: 'Unknown card.' });
      if (switching && !switching.error) return send(res, 409, { error: 'A switch is already running.' });
      let busy = 0;
      try { const q = await (await comfy('/queue')).json(); busy = (q.queue_running?.length ?? 0) + (q.queue_pending?.length ?? 0); } catch { /* ComfyUI closed: nothing to lose */ }
      if (busy && !force) return send(res, 409, { error: `${busy} job${busy === 1 ? ' is' : 's are'} still in the queue. They would be lost.`, busy });
      switchCard(to);
      return send(res, 200, { ok: true });
    }
    if (route === 'POST /api/card/dismiss') { if (switching?.error) switching = null; return send(res, 200, { ok: true }); } // "OK, I have read the error"
    if (route === 'GET /api/pictures') return send(res, 200, gallery());
    if (route === 'GET /api/prompts') { // the prompt library; each prompt shows the newest picture made from it
      const lib = JSON.parse(readFileSync(join(HERE, 'prompts.json'), 'utf8'));
      const pics = gallery(), have = await haveModels();
      const ok = (id) => { const i = TEMPLATES.findIndex((t) => t.id === id); return i >= 0 && [...TEMPLATE_MODELS[i].names].every((n) => !have || have.has(n)); };
      return send(res, 200, { categories: lib.categories, prompts: lib.prompts.map((p) => ({ ...p, useTitle: byId.get(p.use)?.title ?? null, useInstalled: ok(p.use),
        kind: byId.get(p.use)?.kind ?? 'image', thumb: pics.find((x) => x.libraryId === p.id)?.file ?? null })) });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/pictures/')) {
      const f = basename(decodeURIComponent(url.pathname.slice('/pictures/'.length)));
      const p = join(OUT_ROOT, f);
      if (!MEDIA.test(f) || !existsSync(p)) return send(res, 404, { error: 'not found' });
      const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime' }[extname(f).toLowerCase()];
      const size = statSync(p).size;
      const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'max-age=3600' };
      let start = 0, end = size - 1, code = 200;
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? ''); // videos: seeking, and iPhone Safari plays nothing without it
      if (range && (range[1] || range[2])) {
        if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), size - 1); } else start = Math.max(0, size - Number(range[2]));
        if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
        code = 206; head['Content-Range'] = `bytes ${start}-${end}/${size}`;
      }
      head['Content-Length'] = size ? end - start + 1 : 0;
      res.writeHead(code, head);
      if (!size) return res.end();
      return pipeline(createReadStream(p, { start, end }), res, () => {}); // closes the file when the browser stops loading
    }
    if (route === 'POST /api/pictures/delete') {
      const { file } = await readJson(req);
      const f = basename(String(file ?? ''));
      if (!MEDIA.test(f) || !existsSync(join(OUT_ROOT, f))) return send(res, 404, { error: 'not found' });
      // A real delete: the picture, its notes and ComfyUI's own copy in its output folder. No trash.
      let meta = {};
      for (const m of notesOf(f)) { try { meta = JSON.parse(readFileSync(join(OUT_ROOT, m), 'utf8')); break; } catch { /* none */ } }
      rmSync(join(OUT_ROOT, f), { force: true });
      for (const m of notesOf(f)) rmSync(join(OUT_ROOT, m), { force: true });
      // ComfyUI's own copy is only where COMFY_OUTPUT points. When it is not there (ComfyUI writes somewhere else), say so
      // instead of reporting a full delete.
      let comfyCopy = 'none';
      if (typeof meta.comfyFile === 'string' && /^[\w./ -]+$/.test(meta.comfyFile) && !meta.comfyFile.includes('..')) {
        const copy = join(COMFY_OUTPUT, meta.comfyFile);
        comfyCopy = existsSync(copy) ? 'removed' : 'not found';
        rmSync(copy, { force: true });
      }
      rmSync(join(COMFY_INPUT, 'studio', 'studio-' + f), { force: true }); // the copy made by Edit / Upscale / Make video
      galleryCache = null;
      return send(res, 200, { ok: true, comfyCopy });
    }
    if (route === 'POST /api/upload') {
      // Only letters, digits, _ and - of the name are kept and the ending follows the content, so the job accepts every upload again.
      const stem = basename(url.searchParams.get('name') || 'upload').replace(/\.[^.]*$/, '').replace(/[^\w-]+/g, '_').slice(0, 80) || 'upload';
      if (uploading >= 3) return send(res, 429, { error: 'Three uploads are already running. Wait a moment.' });
      uploading++; // an upload is held in memory while it is read: at most three at a time
      let buf;
      try { buf = await readRaw(req, 60_000_000); } finally { uploading--; }
      const ext = pictureExt(buf);
      if (!ext) return send(res, 400, { error: 'Only PNG, JPG or WebP pictures.' });
      const form = new FormData();
      form.append('image', new Blob([buf]), `picture-studio-${Date.now()}-${stem}${ext}`);
      form.append('subfolder', 'studio');
      form.append('overwrite', 'false');
      const r = await (await comfy('/upload/image', { method: 'POST', body: form })).json();
      return send(res, 200, { name: r.subfolder ? `${r.subfolder}/${r.name}` : r.name });
    }
    if (route === 'POST /api/generate') {
      const b = await readJson(req);
      const t = byId.get(b.template);
      if (!t) return send(res, 400, { error: 'Pick a model first.' });
      if (b.prompt != null && typeof b.prompt !== 'string') return send(res, 400, { error: 'The prompt must be plain text.' });
      if (b.advanced != null && (typeof b.advanced !== 'object' || Array.isArray(b.advanced))) return send(res, 400, { error: 'Bad settings.' });
      if (b.seed != null && !(Number.isSafeInteger(b.seed) && b.seed >= 0 && b.seed < 1e15)) return send(res, 400, { error: 'Seed: a whole number of up to 15 digits.' });
      if (switching && !switching.error) return send(res, 409, { error: 'ComfyUI is restarting on the other card. Wait until it is back.' });
      const mine = [...jobs.values()].filter((j) => j.status === 'running').length + inflight;
      if (mine >= 60) return send(res, 429, { error: `${mine} jobs are already in the queue. Let some finish first.` });
      const best = CARD_FOR(t);
      if (best?.only) {
        const name = await activeDevice();
        if (!name) return send(res, 503, { error: COMFY_DOWN });
        if (cardByDevice(name) !== best.card) return send(res, 409, { error: `${t.title} runs only on the ${best.short}. Switch the card first (top right).` });
      }
      let job;
      try { job = buildJob(t, b); } catch (e) { return send(res, 400, { error: e.message }); }
      for (const slot of t.images) if (!await inputThere(b.images[slot.node])) return send(res, 400, { error: `The picture for "${slot.label}" is no longer there (input copies are kept 14 days). Add it again.` });
      // The word check reads the finished job, so it sees exactly what the model gets, whatever shape the request had.
      const texts = userTexts(t, job.wf);
      const rawLen = texts.reduce((a, x) => a + x.length, 0);
      if (rawLen > MAX_CHECK_CHARS + 400) { logBlock('too-long', [String(rawLen)]); return send(res, 400, { error: `The prompt is too long (${rawLen} characters, at most ${MAX_CHECK_CHARS}). Shorten it.` }); } // before the word check: its patterns are slow on very long text
      const hit = safetyCheck(texts);
      if (hit) { logBlock('generate', hit.words); return send(res, 400, { error: BLOCK_MESSAGE(hit.words) }); }
      // ComfyUI has to be there before the long checks start: a wait of minutes for a job that cannot run is a wait for nothing.
      try { await comfy('/system_stats'); } catch { return send(res, 503, { error: COMFY_DOWN }); }
      // Second check: a language model reads the same text in any language (ai-check.mjs). Ollama first, the small Qwen
      // inside ComfyUI as the fallback. No answer from either = refused (fail-closed).
      const aiText = texts.join('\n').trim();
      // Broken characters (U+FFFD) hide words from both checks - refuse them.
      if (aiText.includes('\uFFFD')) { logBlock('unreadable', ['U+FFFD']); return send(res, 400, { error: 'The prompt has unreadable characters (�). Type it again.' }); }
      if (aiText.length > MAX_CHECK_CHARS) { logBlock('too-long', [String(aiText.length)]); return send(res, 400, { error: `The prompt is too long (${aiText.length} characters, at most ${MAX_CHECK_CHARS}). Shorten it.` }); }
      if (aiText) {
        const seen = expand(aiText); // base64 / hex decoded and appended
        if (seen !== aiText) { const h2 = safetyCheck(seen); if (h2) { logBlock('decoded', h2.words); return send(res, 400, { error: BLOCK_MESSAGE(h2.words) }); } }
        let v;
        try { v = await aiVerdict(seen); } catch (e) { return aiDown(res, e); }
        if (refuses(v)) { logBlock('ai-check', [v.by, `nude=${v.nude}`, `sexual=${v.sexual}`, `minor=${v.minor}`, `animal=${v.animal}`, `words=${v.wordHit}`]); return send(res, 400, { error: AI_BLOCK_MESSAGE }); }
      }
      // A prompt helper inside the card (a text model that rewrites the prompt) would write the real prompt after the checks above.
      // So its text is written first, checked the same way, and queued as fixed text: what is queued is what was checked.
      const helpers = helperSwitches(job.wf);
      if (helpers.length) {
        inflight++;
        try {
          for (const id of helpers) {
            let text;
            try { text = await runComfyText(comfy, writerJob(job.wf, id), { timeoutMs: 40 * 60e3 }); }
            catch (e) { logBlock('helper-down', [String(e.message).slice(0, 80)]); return send(res, 503, { error: 'The prompt helper of this card could not write its text, so Picture Studio cannot check it. Nothing was made. Try again, or use a card without a prompt helper.' }); }
            const bad = await checkHelperText(text);
            if (bad) return send(res, bad.code, { error: bad.error });
            freeze(job.wf, id, text);
          }
        } catch (e) { return aiDown(res, e); } finally { inflight--; }
      }
      // Whatever still writes text inside ComfyUI after this point was not checked: refuse rather than queue it.
      if (activeGenerators(job.wf).length) { logBlock('helper-unchecked', [t.id]); return send(res, 400, { error: 'This card writes text inside ComfyUI that Picture Studio cannot check, so the job was not queued.' }); }
      let queued;
      try {
        queued = await (await comfy('/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: job.wf, client_id: CLIENT_ID, extra_data: { preview_method: 'auto' } }) })).json();
      } catch (e) {
        const detail = String(e.message);
        if (/answered 400/.test(detail)) return send(res, 400, { error: 'ComfyUI refused the job — a model file may be missing.', detail });
        return send(res, 503, { error: COMFY_DOWN, detail });
      }
      if (!queued.prompt_id) return send(res, 500, { error: 'ComfyUI did not take the job.', detail: queued });
      jobs.set(queued.prompt_id, { template: t.id, title: t.title, kind: t.kind, prompt: t.prompt ? String(b.prompt ?? '').trim() : '', shape: t.shape?.length ? b.shape : undefined,
        duration: t.duration ? b.duration : undefined, advanced: (() => { const a = Object.fromEntries(Object.entries(b.advanced ?? {}).filter(([k]) => k.includes('|'))); return Object.keys(a).length ? a : undefined; })(),
        inputs: t.images.length ? b.inputFiles : undefined, libraryId: typeof b.libraryId === 'string' ? b.libraryId.slice(0, 60) : undefined, seed: job.seed, started: Date.now(), status: 'running', out: OUT_ROOT,
        classes: Object.fromEntries(Object.entries(job.wf).map(([k, n]) => [k, n.class_type])) });
      watch(queued.prompt_id);
      return send(res, 200, { id: queued.prompt_id, seed: job.seed });
    }
    if (route === 'GET /api/jobs') {
      let pending = [], running = [];
      try { const q = await (await comfy('/queue')).json(); pending = (q.queue_pending ?? []).map((x) => x[1]); running = (q.queue_running ?? []).map((x) => x[1]); } catch { /* comfy down */ }
      const now = Date.now(), list = [];
      for (const [id, j] of jobs) {
        if (j.status !== 'running') { j.doneAt ??= now; if (j.status !== 'done') j.preview = null; if (now - j.doneAt > 600000) { jobs.delete(id); continue; } }
        if (j.status !== 'running' && j.status !== 'error' && now - j.doneAt > 30000) continue; // 30 s: every open tab sees it finish; an error stays 10 minutes
        const isRunning = running.includes(id);
        list.push({ id, title: j.title, kind: j.kind, prompt: j.prompt, status: j.status, file: j.file, error: j.error,
          state: j.status !== 'running' ? j.status : isRunning ? 'running' : 'waiting', position: pending.indexOf(id) + 1,
          stage: isRunning ? j.stage ?? 'Starting' : null, step: j.step, steps: j.steps, previewN: j.previewN ?? 0,
          seconds: j.seconds ?? Math.round((now - (j.began ?? j.started)) / 1000), typical: typical(j.template) });
      }
      return send(res, 200, list);
    }
    if (req.method === 'GET' && /^\/api\/job\/[^/]+\/preview$/.test(url.pathname)) {
      const job = jobs.get(url.pathname.split('/')[3]);
      if (!job?.preview) return send(res, 404, { error: 'no preview' });
      res.writeHead(200, { 'Content-Type': job.previewType, 'Cache-Control': 'no-store' });
      return res.end(job.preview);
    }
    if (req.method === 'POST' && /^\/api\/job\/[^/]+\/cancel$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3];
      const job = jobs.get(id);
      if (!job) return send(res, 404, { error: 'unknown job' });
      if (job.status !== 'running') return send(res, 409, { error: 'That job has already finished.' });
      try {
        const q = await (await comfy('/queue')).json();
        const json = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
        // prompt_id: ComfyUI stops THIS job only. A bare interrupt stops whatever runs by then.
        if ((q.queue_running ?? []).some((x) => x[1] === id)) await comfy('/interrupt', { ...json, body: JSON.stringify({ prompt_id: id }) });
        else await comfy('/queue', { ...json, body: JSON.stringify({ delete: [id] }) });
      } catch { /* ComfyUI is closed: the job is gone with it */ }
      if (job.status === 'running') job.status = 'cancelled';
      return send(res, 200, { ok: true });
    }
    if (route === 'POST /api/pictures/fav') {
      const { file, fav } = await readJson(req);
      const f = basename(String(file ?? ''));
      if (!MEDIA.test(f) || !existsSync(join(OUT_ROOT, f))) return send(res, 404, { error: 'not found' });
      const metaPath = join(OUT_ROOT, notesOf(f).find((m) => existsSync(join(OUT_ROOT, m))) ?? f + '.json'); // never the picture itself
      let meta = {};
      try { meta = JSON.parse(readFileSync(metaPath, 'utf8')); } catch { /* new */ }
      meta.fav = !!fav;
      galleryCache = null;
      writeFileSync(metaPath + '.tmp', JSON.stringify(meta, null, 2)); renameSync(metaPath + '.tmp', metaPath);
      return send(res, 200, { ok: true });
    }
    if (route === 'POST /api/pictures/use') { // send a saved picture to ComfyUI as an input for Edit / Upscale / Video
      const f = basename(String((await readJson(req)).file ?? ''));
      if (!/\.(png|jpe?g|webp)$/i.test(f) || !existsSync(join(OUT_ROOT, f))) return send(res, 400, { error: 'Only saved pictures can be used as input.' });
      const form = new FormData();
      form.append('image', new Blob([readFileSync(join(OUT_ROOT, f))]), 'studio-' + f);
      form.append('subfolder', 'studio');
      form.append('overwrite', 'true');
      const r = await (await comfy('/upload/image', { method: 'POST', body: form })).json();
      return send(res, 200, { name: r.subfolder ? `${r.subfolder}/${r.name}` : r.name, file: f });
    }
    if (route === 'POST /api/write-prompt') {
      const b = await readJson(req);
      const idea = String(b.idea ?? '').trim().slice(0, 3000);
      if (!idea) return send(res, 400, { error: 'Write a few words about what you want first.' });
      const style = String(b.style ?? '').trim().slice(0, 200);
      const ideaHit = safetyCheck(idea, style);
      if (ideaHit) { logBlock('writer', ideaHit.words); return send(res, 400, { error: BLOCK_MESSAGE(ideaHit.words) }); }
      const t = byId.get(b.template);
      const family = FAMILY_OF(t?.id ?? '', (t?.images.length ?? 0) > 0);
      const rule = RULES[family] ?? RULES.natural;
      const video = t?.kind === 'video';
      // Edit instructions and motion-only prompts take no platform rule and no look: the picture already fixes both.
      const plain = ['edit', 'video_from_picture'].includes(family);
      const instr = rule.text + (typeof b.platform === 'string' && Object.hasOwn(PLATFORM, b.platform) && !video && !plain ? PLATFORM[b.platform] : '')
        + (style && !plain ? `\n\nStyle to write for: ${style}` : '')
        + `\n\nIdea: ${idea}`;
      const tidy = (x) => String(x).replace(/<think>[\s\S]*?<\/think>/g, '').trim().replace(/^["'“]+|["'”]+$/g, '').replace(/\s+/g, ' ');
      // The writer is a local model in Ollama; when Ollama is off (or WRITER_BACKEND=comfy) the small Qwen inside ComfyUI writes instead.
      const answer = async (text, writer) => {
        let bad;
        try { bad = await checkWritten(text); } catch (e) { return aiDown(res, e); }
        return bad ? send(res, bad.code, { error: bad.error }) : send(res, 200, { family, style: rule.label, writer, text: tidy(text) });
      };
      if (env('WRITER_BACKEND', 'ollama') !== 'comfy') {
        let written = '';
        try {
          const r = await fetch(`${OLLAMA}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(150000),
            body: JSON.stringify({ model: WRITER_MODEL, prompt: instr, stream: false, think: false, keep_alive: '10m', options: { temperature: 0.7, num_predict: Math.round(Math.max(rule.max, 200) * 1.6), num_ctx: OLLAMA_CTX } }) });
          const j = await r.json();
          if (r.ok && j.response?.trim()) written = j.response;
        } catch { /* Ollama off or busy: fall back to the small writer inside ComfyUI */ }
        if (written) return answer(written, WRITER_MODEL);
      }
      const wf = {
        8: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b.safetensors', type: 'ltxv', device: 'default' } },
        7: { class_type: 'TextGenerateV2', inputs: { prompt: instr, max_length: rule.max, sampling_mode: 'on', 'sampling_mode.temperature': 0.7, 'sampling_mode.top_k': 64,
          'sampling_mode.top_p': 0.95, 'sampling_mode.min_p': 0.05, 'sampling_mode.repetition_penalty': 1.05, 'sampling_mode.presence_penalty': 0,
          'sampling_mode.seed': Math.floor(Math.random() * 1e9), thinking: false, use_default_template: true, mtp: 'auto', clip: ['8', 0] } },
        5: { class_type: 'PreviewAny', inputs: { source: ['7', 0] } },
      };
      let q;
      try { q = await (await comfy('/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: wf, front: true }) })).json(); } // front: runs right after the current job, not behind the whole queue
      catch (e) { return send(res, 503, { error: /answered 400/.test(e.message) ? 'The prompt writer needs qwen_3_4b.safetensors in text_encoders.' : 'ComfyUI is not open.', detail: e.message }); }
      for (let i = 0; i < 400; i++) {
        await sleep(800);
        let h; try { h = (await (await comfy('/history/' + q.prompt_id)).json())[q.prompt_id]; } catch { continue; }
        if (!h) continue;
        if (h.status?.status_str === 'error') return send(res, 500, { error: 'The prompt writer failed in ComfyUI.' });
        const text = Object.values(h.outputs ?? {}).flatMap((o) => o.text ?? [])[0];
        if (text) return answer(text, 'qwen_3_4b (ComfyUI)');
        if (h.status?.completed) return send(res, 500, { error: 'The prompt writer returned nothing.' });
      }
      return send(res, 504, { error: 'The prompt writer took too long (ComfyUI is busy).' });
    }
    if (route === 'GET /api/models') return send(res, 200, { roots: ROOTS, models: models(), trash: trashList() });
    if (route === 'POST /api/models/delete') { moveToTrash(String((await readJson(req)).path ?? '')); return send(res, 200, { ok: true }); }
    if (route === 'POST /api/models/restore') { restore(String((await readJson(req)).trashPath ?? '')); return send(res, 200, { ok: true }); }
    if (route === 'POST /api/models/empty-trash') {
      const { confirm } = await readJson(req);
      if (confirm !== 'EMPTY') return send(res, 400, { error: 'confirm missing' });
      let freed = 0;
      const days = new Set();
      for (const f of trashList()) { // only what is listed right now: never a file that was moved in a moment later
        try { unlinkSync(f.trashPath); freed += f.size; days.add(dirname(f.trashPath)); } catch { /* in use or gone */ }
      }
      for (const d of days) {
        try { if (readdirSync(d).every((x) => x === '_restore.json')) { rmSync(join(d, '_restore.json'), { force: true }); rmdirSync(d); } } catch { /* not empty */ }
      }
      return send(res, 200, { ok: true, freed });
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    if (e.message === 'fetch failed') return send(res, 503, { error: 'ComfyUI is not open (or still loading).' });
    send(res, e.status ?? 500, { error: String(e.message) });
  }
};
// One bad request must never stop the server: log it and keep serving.
process.on('unhandledRejection', (e) => console.error(new Date().toISOString(), 'unhandled:', e?.message ?? e));
process.on('uncaughtException', (e) => console.error(new Date().toISOString(), 'uncaught:', e?.stack ?? e));
// Picture Studio's own upload copies in ComfyUI's input folder are thrown away after 14 days (they are copies of saved pictures).
function cleanInputCopies() { try {
  const old = Date.now() - 14 * 86400e3;
  const dir = join(COMFY_INPUT, 'studio');
  if (existsSync(dir)) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      // Only the copies this program made itself (their names start with picture-studio- or studio-): a file you put
      // into that folder yourself is never touched.
      if (!e.isFile() || !/^(picture-studio-|studio-)/.test(e.name)) continue;
      const p = join(dir, e.name);
      if (statSync(p).mtimeMs < old) rmSync(p, { force: true });
    }
  }
} catch { /* the folder is ComfyUI's: never a reason not to start */ } }
// The AI check model takes a while to load the first time (an 8 GB model read from disk can take a minute): load it at start, so
// the first job is not refused for want of an answer. Nothing happens when Ollama is not running.
function warmCheckModel() {
  fetch(`${OLLAMA}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(300000),
    body: JSON.stringify({ model: WRITER_MODEL, prompt: '', keep_alive: '15m', options: { num_ctx: OLLAMA_CTX } }) }).then((r) => r.text()).catch(() => {});
}

const openPage = () => { if (process.env.STUDIO_OPEN) spawn(process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open', process.platform === 'win32' ? ['/c', 'start', '', `http://127.0.0.1:${PORT}`] : [`http://127.0.0.1:${PORT}`], { detached: true, stdio: 'ignore' }).unref(); };
const srv = createServer(server);
srv.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(20000) }).then((r) => r.json()).then((j) => typeof j.comfy === 'boolean').catch(() => false).then((ours) => {
    if (ours) { console.log(`Picture Studio is already running on port ${PORT}. Opening it.`); openPage(); setTimeout(() => process.exit(0), 800); return; }
    console.error(`Port ${PORT} is used by another program. Set the variable PORT to another number (for example 7811) and start again.`);
    process.exit(1);
  });
});
srv.listen(PORT, BIND, () => {
  console.log(`Picture Studio: http://127.0.0.1:${PORT}  (ComfyUI ${COMFY}) — keep this window open`);
  openPage();
  readComfyDirs().then(cleanInputCopies);
  warmCheckModel();
});
