// Prompt helpers inside a card (MiniMax H3 + prompt helper, MOSS-Image, the LTX and H3 "enhance" switches) let a text model
// write the real prompt AFTER Picture Studio has read the user's words. Those words must be checked too. This module finds
// such helpers in a finished job and builds the small job that writes the text, so the server can check the text and then put
// it into the job as a fixed string: what is queued is exactly what was checked.

const OUTPUTS = /^(Save|Preview)|^ImageCompare$/;
const isGenerator = (n) => /TextGenerate/.test(n?.class_type ?? '');
const isLink = (v) => Array.isArray(v) && typeof v[0] === 'string' && Number.isInteger(v[1]);

/** true / false when the value is a switch setting that is known, null when it is not (then both branches count). */
export function resolveBool(wf, v, depth = 0) {
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (isLink(v) && depth < 5 && wf[v[0]]?.class_type === 'PrimitiveBoolean') return resolveBool(wf, wf[v[0]].inputs?.value, depth + 1);
  return null;
}

/** Links a node follows when the job runs. A switch whose setting is known follows only the branch it picks. */
function follows(wf, id) {
  const n = wf[id];
  if (!n) return [];
  const links = (keys) => keys.map((k) => n.inputs?.[k]).filter(isLink).map((l) => l[0]);
  if (n.class_type === 'ComfySwitchNode') {
    const sw = resolveBool(wf, n.inputs?.switch);
    if (sw === true) return [...links(['switch']), ...links(['on_true'])];
    if (sw === false) return [...links(['switch']), ...links(['on_false'])];
  }
  return Object.values(n.inputs ?? {}).filter(isLink).map((l) => l[0]);
}

/** Every node that matters when the job runs (everything feeding a Save or Preview node). */
function reached(wf, from) {
  const seen = new Set();
  const todo = [...from];
  while (todo.length) {
    const id = todo.pop();
    if (seen.has(id) || !wf[id]) continue;
    seen.add(id);
    todo.push(...follows(wf, id));
  }
  return seen;
}
const outputIds = (wf) => Object.entries(wf).filter(([, n]) => OUTPUTS.test(n.class_type)).map(([id]) => id);

/** Text generators that still run in this job. */
export const activeGenerators = (wf) => [...reached(wf, outputIds(wf))].filter((id) => isGenerator(wf[id]));

/** The switches that hand a generator's text on as the prompt, in a job where the helper is on. */
export function helperSwitches(wf) {
  return [...reached(wf, outputIds(wf))].filter((id) => {
    const n = wf[id];
    if (n.class_type !== 'ComfySwitchNode' || !isLink(n.inputs?.on_true)) return false;
    if (resolveBool(wf, n.inputs?.switch) === false) return false;
    return [...reached(wf, [n.inputs.on_true[0]])].some((x) => isGenerator(wf[x]));
  });
}

/** The job that writes the text of one switch: that node and everything it needs, plus a Preview node that shows the result. */
export function writerJob(wf, id) {
  const need = new Set();
  const todo = [id];
  while (todo.length) {
    const x = todo.pop();
    if (need.has(x) || !wf[x]) continue;
    need.add(x);
    for (const v of Object.values(wf[x].inputs ?? {})) if (isLink(v)) todo.push(v[0]);
  }
  const job = Object.fromEntries([...need].map((x) => [x, structuredClone(wf[x])]));
  job['studio-helper-text'] = { class_type: 'PreviewAny', inputs: { source: [id, 0] } };
  return job;
}

/** Puts the checked text where the helper's switch was: the same node id, so everything that read it keeps working. */
export function freeze(wf, id, text) {
  wf[id] = { class_type: 'PrimitiveStringMultiline', inputs: { value: String(text) } };
}

/** The same text in pieces of at most `size` characters that overlap, so the AI check never reads more than it can hold. */
export function windows(text, size, overlap = 400) {
  const t = String(text);
  if (t.length <= size) return [t];
  const out = [];
  for (let at = 0; at < t.length; at += size - overlap) {
    out.push(t.slice(at, at + size));
    if (at + size >= t.length) break;
  }
  return out;
}
