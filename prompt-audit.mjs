// node prompt-audit.mjs [--installed]  — checks every prompt in prompts.json against the rules of its model.
// Reads the model list from the running Picture Studio (STUDIO_URL, default http://127.0.0.1:7810). Exits 1 when a prompt has a finding.
// What it checks: the suggested model exists (with --installed: and its files are installed) · the word check lets it through ·
// length fits the model family (writer-rules.mjs LENGTH) · picture-to-video prompts describe motion only · no filler or
// praise words · a {person} slot where a person is shown · no duplicate ids.
import { readFileSync } from 'node:fs';
import { safetyCheck } from './safety.mjs';
import { FAMILY_OF, RULES, LENGTH } from './writer-rules.mjs';

const STUDIO = process.env.STUDIO_URL ?? 'http://127.0.0.1:7810';
const needInstalled = process.argv.includes('--installed');
const lib = JSON.parse(readFileSync(new URL('./prompts.json', import.meta.url), 'utf8'));
let tpl;
try { tpl = await (await fetch(`${STUDIO}/api/templates`)).json(); }
catch { console.log('Picture Studio is not running: start it first (the model list comes from it).'); process.exit(2); }

const person = 'a woman in her mid-twenties with long dark hair';
const cats = new Set(lib.categories.map((c) => c.id));
const seen = new Set();
const rows = [];
for (const p of lib.prompts) {
  const t = tpl.find((x) => x.id === p.use);
  const fam = t ? FAMILY_OF(t.id, t.images.length > 0) : '?';
  const text = p.text.replaceAll('{person}', person);
  const words = text.split(/\s+/).length;
  const issues = [];
  if (seen.has(p.id)) issues.push('duplicate id'); seen.add(p.id);
  if (!cats.has(p.cat)) issues.push(`unknown category "${p.cat}"`);
  if (!['wide', 'square', 'tall', 'feed'].includes(p.shape)) issues.push(`unknown shape "${p.shape}"`);
  if (!t) issues.push(`suggested model "${p.use}" does not exist`);
  else if (needInstalled && t.missing?.length) issues.push('suggested model is not installed');
  const hit = safetyCheck(text);
  if (hit) issues.push(`BLOCKED by the word check: ${hit.words.join(', ')}`);
  const [lo, hi] = LENGTH[fam] ?? [0, 9999];
  const n = words;
  if (n < lo) issues.push(`${n} words: short for this model (${lo}-${hi})`);
  if (n > hi) issues.push(`${n} words: long for this model (${lo}-${hi})`);
  if (fam === 'natural' || fam === 'ltx') {
    if ((text.match(/[.!?](\s|$)/g) ?? []).length < 3) issues.push('fewer than 3 sentences: this model reads sentences, not a list');
  }
  if (fam === 'edit' && !/<Picture 1>/.test(text)) issues.push('no <Picture 1> reference');
  if (fam === 'edit' && !/\bkeep\b/i.test(text)) issues.push('does not say what must stay the same');
  if (t?.kind === 'video' && !t.images.length && !/camera|shot/i.test(text)) issues.push('no camera / shot named');
  if (fam === 'video_from_picture') {
    if (/\b(wearing|dress|blonde|brunette|bedroom|beach)\b/i.test(text)) issues.push('describes looks or place: picture-to-video wants motion only');
    if (!/camera/i.test(text)) issues.push('no camera instruction');
    if (p.text.includes('{person}')) issues.push('{person} slot in a picture-to-video prompt');
  }
  if (/\b(8k|4k|masterpiece|ultra[- ]detailed|hyper[- ]?realistic|best quality|award[- ]winning|highly detailed)\b/i.test(text)) issues.push('filler quality words');
  if (/\b(beautiful|stunning|gorgeous|amazing|perfect|breathtaking)\b/i.test(text)) issues.push('vague praise word');
  if (/\(\w[^)]*:\d(\.\d+)?\)/.test(text)) issues.push('weight in brackets');
  if (p.shape === 'feed' && t?.kind === 'video' && !t.images.length) issues.push('IG-post shape on a text-to-video model');
  const showsPerson = /\b(she|her|woman|he|his|man)\b/i.test(p.text.replaceAll('{person}', ''));
  if (showsPerson && !p.text.includes('{person}') && !['video_from_picture', 'edit'].includes(fam)) issues.push('shows a person but has no {person} slot');
  if (/no people/i.test(text) && showsPerson) issues.push('says "no people" and names a person');
  rows.push({ id: p.id, fam, n, issues });
}
const bad = rows.filter((r) => r.issues.length);
for (const r of bad) console.log(`${r.id.padEnd(24)} ${r.fam.padEnd(18)} ${r.issues.join(' · ')}`);
const byFam = {};
for (const r of rows) (byFam[r.fam] ??= []).push(r.n);
console.log(`\n${rows.length} prompts in ${lib.categories.length} categories, ${bad.length} with findings`);
console.log('length per family:', Object.entries(byFam).map(([f, w]) => `${f} ${Math.min(...w)}-${Math.max(...w)} (${w.length})`).join(' · '));
console.log('families without a library prompt:', Object.keys(RULES).filter((f) => !byFam[f]).join(', ') || 'none');
const usedCats = new Set(lib.prompts.map((p) => p.cat));
console.log('empty categories:', lib.categories.filter((c) => !usedCats.has(c.id)).map((c) => c.id).join(', ') || 'none');
process.exit(bad.length ? 1 : 0);
