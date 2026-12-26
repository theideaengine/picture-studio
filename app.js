const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ico = (n) => `<svg class="i"><use href="#i-${n}"/></svg>`;
const gb = (b) => (b / 1e9).toFixed(b >= 1e10 ? 0 : 1) + ' GB';
const dur = (s) => s == null ? '' : s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;
const COMFY = '/comfy'; // proxied by the Studio server, so the page also works from another device
const GROUPS = [['Pictures', 'Pictures'], ['Edit a picture', 'Edit'], ['Upscale', 'Upscale'], ['Video', 'Video']];
const groupOf = (t) => t.group === 'Characters & Avatars' ? 'Edit a picture' : t.group;
const src = (p) => '/pictures/' + encodeURIComponent(p.file);
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('studio.' + k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem('studio.' + k, JSON.stringify(v)) };

let templates = [], current = null, pickGroup = 'Pictures', uploads = {}, advFields = [], advChanged = {};
let pics = [], shown = null, follow = null, jobsSeen = new Map(), lastPrompt = null, libraryId = null;

const TOKEN = document.querySelector('meta[name="studio-token"]').content; // the server refuses a change without it
const AUTH = { 'X-Studio-Token': TOKEN };
const JSON_AUTH = { 'Content-Type': 'application/json', ...AUTH };
const api = async (path, body) => {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: JSON_AUTH, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
};
let toastT;
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2600); }
function formMsg(t, bad) { $('formMsg').textContent = t || ''; $('formMsg').className = bad ? 'bad' : ''; }

/* ---------- light of the hour + the one sentence on top ---------- */
const phaseOf = (h) => (h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 17 ? 'day' : h >= 17 && h < 21 ? 'evening' : 'night');
function setPhase() { document.body.dataset.phase = phaseOf(new Date().getHours()); }
function hello(s) {
  const greet = { morning: 'Good morning', day: 'Good afternoon', evening: 'Good evening', night: 'Working late' }[phaseOf(new Date().getHours())];
  const gpu = s.gpu ? s.gpu.name : '';
  const q = (s.running ?? 0) + (s.waiting ?? 0);
  const what = !s.comfy ? 'ComfyUI is not open yet: start it, then pick a model and describe a picture.'
    : q ? `${q === 1 ? 'one job' : q + ' jobs'} on the way${gpu ? ' on ' + gpu : ''}.`
    : `ComfyUI is ready${gpu ? ' on ' + gpu : ''}.`;
  const el = $('hello'); el.textContent = ''; const b = document.createElement('b'); b.textContent = greet + '. ';
  el.append(b, what);
}

/* ---------- status ---------- */
let comfyWasUp = null;
async function comfyCameUp() { // now it is known which models are there: refresh the cards, the hint under the button and Advanced
  templates = await api('/api/templates'); current = templates.find((t) => t.id === current.id) ?? current;
  $('mThumb').src = thumbUrl(current); updateGo(); loadAdvanced();
}
async function status() {
  if (document.hidden) return;
  try {
    const s = await api('/api/status');
    if (s.comfy && comfyWasUp === false) comfyCameUp().catch(() => {});
    const changed = comfyWasUp !== s.comfy;
    comfyWasUp = s.comfy;
    if (changed) { updateGo(); if (!shown && !follow) renderStage(); }
    $('sDot').className = 'dot ' + (s.comfy ? 'on' : 'off');
    $('sComfy').textContent = s.comfy ? 'ComfyUI ready' : 'ComfyUI is not open';
    for (const [k, v, unit] of [['Gpu', s.gpu, 1], ['Ram', s.ram, 0]]) {
      if (!v) continue;
      const pct = 100 * v.used / v.total;
      $('s' + k).style.width = pct.toFixed(0) + '%'; $('s' + k + 'M').classList.toggle('hot', pct > 90);
      $('s' + k + 'Txt').textContent = `${(v.used / 2 ** 30).toFixed(unit)} / ${(v.total / 2 ** 30).toFixed(0)} GB`;
    }
    if (s.gpu) { $('sGpuName').textContent = s.gpu.name; $('sGpuBox').title = `${s.gpu.name}: ${(s.gpu.used / 2 ** 30).toFixed(1)} of ${(s.gpu.total / 2 ** 30).toFixed(0)} GB of graphics card memory in use`; }
    hello(s);
    card = s.card ?? null; renderCard();
    const q = (s.running ?? 0) + (s.waiting ?? 0);
    $('sQueue').hidden = !q; $('sQueue').textContent = q ? `Queue: ${s.running ? '1 running' : '0 running'}${s.waiting ? `, ${s.waiting} waiting` : ''}` : '';
    $('sQueue').classList.toggle('on', q > 0);
  } catch { $('sDot').className = 'dot off'; $('sComfy').textContent = 'Picture Studio was closed. Start it again (npm start).'; }
}

/* ---------- graphics card switch ---------- */
let card = null, cardWant = null, cardErrSeen = 0;
const cardName = (k) => card?.cards?.[k]?.short ?? k;
function renderCard() {
  const b = $('cardBtn');
  if (!card?.cards || !Object.keys(card.cards).length) { b.hidden = true; return; }
  b.hidden = false;
  const sw = card.switching;
  b.textContent = sw && !sw.error ? `Switching to ${cardName(sw.to)}… ${Math.round((Date.now() - sw.since) / 1000)} s` : `Card: ${card.active ? cardName(card.active) : cardName(card.configured) + ' (ComfyUI closed)'}`;
  b.classList.toggle('on', Boolean(sw && !sw.error));
  if (sw && !sw.error) $('sComfy').textContent = 'ComfyUI is restarting';
  if (sw?.error && !$('cardDlg').open && cardWant && cardErrSeen !== sw.since) { cardErrSeen = sw.since; openCard(sw.to); }
  renderCardNotice();
  if ($('cardDlg').open) fillCard();
}
function renderCardNotice() {
  const best = current?.bestCard, now = card?.active ?? card?.configured;
  const show = Boolean(best && now && best.card !== now && !(card?.switching && !card.switching.error));
  $('cardNotice').hidden = !show;
  if (!show) return;
  $('cardNotice').innerHTML = `<span><b>${esc(current.title)}</b> ${best.only ? 'runs only on the' : 'runs better on the'} ${esc(cardName(best.card))}.<small>${esc(best.why)}</small></span><button class="btn" type="button" id="cardNoticeBtn">Switch card</button>`;
  $('cardNoticeBtn').onclick = () => openCard(best.card);
}
function openCard(want) {
  cardWant = want ?? Object.keys(card?.cards ?? {}).find((k) => k !== (card?.active ?? card?.configured));
  $('cardErr').hidden = true; fillCard();
  if (!$('cardDlg').open) $('cardDlg').showModal();
}
function fillCard() {
  if (!card?.cards) return;
  const now = card.active ?? card.configured, sw = card.switching;
  $('cardPick').innerHTML = Object.entries(card.cards).map(([k, c]) => `<button type="button" data-v="${k}" aria-pressed="${k === cardWant}">${esc(c.label)}${k === now ? ' (now)' : ''}</button>`).join('');
  $('cardPick').querySelectorAll('button').forEach((x) => x.onclick = () => { cardWant = x.dataset.v; fillCard(); });
  const busy = sw && !sw.error;
  $('cardText').textContent = busy ? `Comfy Desktop is restarting on the ${cardName(sw.to)}. This takes about a minute.`
    : cardWant === now ? 'ComfyUI is already on this card.'
    : 'Comfy Desktop restarts on this card (about a minute) and jobs in the queue are lost.';
  if (sw?.error) { $('cardErr').textContent = sw.error; $('cardErr').hidden = false; }
  $('cardGo').disabled = Boolean(busy) || cardWant === now;
}
$('cardBtn').onclick = () => openCard();
$('cardClose').onclick = $('cardCancel').onclick = () => $('cardDlg').close();
$('cardDlg').addEventListener('close', () => { cardWant = null; if (card?.switching?.error) fetch('/api/card/dismiss', { method: 'POST', headers: AUTH }).catch(() => {}); });
$('cardGo').onclick = async () => {
  $('cardErr').hidden = true;
  const send = (force) => fetch('/api/card', { method: 'POST', headers: JSON_AUTH, body: JSON.stringify({ to: cardWant, force }) });
  let r = await send(false), j = await r.json().catch(() => ({}));
  if (r.status === 409 && j.busy) {
    $('cardErr').innerHTML = `${esc(j.error)} <button class="btn solid-bad" type="button" id="cardForce" style="min-height:28px;font-size:12.5px;margin-left:6px">Switch anyway</button>`;
    $('cardErr').hidden = false;
    $('cardForce').onclick = async () => { r = await send(true); j = await r.json().catch(() => ({})); if (!r.ok) { $('cardErr').textContent = j.error || 'Could not switch.'; } else { $('cardErr').hidden = true; status(); } };
    return;
  }
  if (!r.ok) { $('cardErr').textContent = j.error || 'Could not switch.'; $('cardErr').hidden = false; return; }
  status();
};

/* ---------- views ---------- */
function view(name) {
  document.querySelectorAll('header .tabs button').forEach((x) => { if (x.dataset.view === name) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current'); });
  $('viewCreate').hidden = name !== 'create'; $('viewGallery').hidden = name !== 'gallery'; $('viewModels').hidden = name !== 'models'; $('viewPrompts').hidden = name !== 'prompts';
  if (name === 'prompts') loadPrompts();
  if (name === 'gallery') renderGallery();
  if (name === 'models') loadModels();
}
document.querySelectorAll('header .tabs button').forEach((b) => b.onclick = () => view(b.dataset.view));
$('openGallery').onclick = () => view('gallery');
$('sQueue').onclick = () => { view('create'); $('queueBox').scrollIntoView({ behavior: 'smooth', block: 'end' }); };

/* ---------- model picker ---------- */
const NOPIC = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 10'><rect width='16' height='10' fill='%2324221f'/></svg>";
const thumbUrl = (t) => t.thumb ? COMFY + '/templates/' + encodeURIComponent(t.thumb) : t.ownThumb ? '/pictures/' + encodeURIComponent(t.ownThumb) : NOPIC;
function renderPicker() {
  $('groups').innerHTML = GROUPS.map(([g, l]) => `<button type="button" data-g="${esc(g)}" aria-pressed="${g === pickGroup}">${l}</button>`).join('');
  $('groups').querySelectorAll('button').forEach((b) => b.onclick = () => { pickGroup = b.dataset.g; store.set('pickGroup', pickGroup); renderPicker(); });
  const list = templates.filter((t) => groupOf(t) === pickGroup);
  $('cards').innerHTML = list.map((t) => `
    <button class="card" type="button" data-id="${esc(t.id)}" aria-pressed="${current?.id === t.id}">
      <img loading="lazy" alt="" src="${thumbUrl(t)}">
      <div><b>${esc(t.title)}</b><small>${esc(t.note)}</small>${t.slow ? `<span class="time" style="color:var(--warn)">slow: ${esc(t.slow)}</span>` : ''}${t.bestCard ? `<span class="time">${t.bestCard.only ? esc(t.bestCard.short) + ' only' : 'best on the ' + esc(t.bestCard.short)}</span>` : ''}<span class="time num"${t.missing?.length ? ' style="color:var(--warn)"' : ''}>${t.missing?.length ? `not installed: ${t.missing.length} file${t.missing.length === 1 ? '' : 's'} missing` : t.typical ? 'about ' + dur(t.typical) + ' here' : 'not used yet'}</span></div>
    </button>`).join('');
  $('cards').querySelectorAll('.card').forEach((c) => c.onclick = () => { select(c.dataset.id); $('picker').close(); });
  $('cards').querySelectorAll('img').forEach((i) => i.addEventListener('error', () => { i.src = NOPIC; }, { once: true })); // thumbnails come from ComfyUI: with it closed, show a plain tile
}
$('modelBtn').onclick = () => { pickGroup = groupOf(current); renderPicker(); $('picker').showModal(); };
$('pickerClose').onclick = () => $('picker').close();
for (const id of ['picker', 'quest', 'cardDlg']) $(id).addEventListener('click', (e) => { if (e.target === $(id)) $(id).close(); });

function select(id, opt = {}) {
  current = templates.find((t) => t.id === id) ?? templates[0];
  store.set('template', current.id);
  uploads = opt.uploads ?? {};
  libraryId = null; // "Use" on a library prompt sets it again right after
  $('mThumb').src = thumbUrl(current); $('mThumb').onerror = () => { $('mThumb').onerror = null; $('mThumb').src = NOPIC; }; $('mTitle').textContent = current.title; $('mNote').textContent = current.note;
  $('fPrompt').hidden = !current.prompt;
  const hasPics = current.images.length > 0;
  $('promptLabel').textContent = current.kind === 'video' ? (hasPics ? 'What should happen in the video?' : 'What should the video show?') : hasPics ? 'What should change?' : 'What do you want to see?';
  $('prompt').placeholder = current.kind === 'video' ? 'A few words are enough. Then press “Write it for me”.\ne.g. slow drone flight over a marina at sunset'
    : hasPics ? 'e.g. replace the car in <Picture 1> with a red vintage scooter' : 'A few words are enough. Then press “Write it for me”.\ne.g. old fisherman mending nets at sunrise';
  $('writer').hidden = false;
  $('writeHint').textContent = current.writes ? `This model reads ${current.writes}. “Write it for me” writes it that way.` : '';
  if (opt.prompt !== undefined) $('prompt').value = opt.prompt;
  $('fImages').hidden = !hasPics;
  $('consent').hidden = !hasPics; // every card that takes a photo: edit, upscale, picture to video
  renderSlots();
  $('fShape').hidden = !current.shape?.length;
  $('fDuration').hidden = !current.duration && !current.durationFrames;
  if (current.duration || current.durationFrames) { $('duration').value = opt.duration ?? current.durationDefault ?? 5; $('durTxt').textContent = $('duration').value + ' s'; }
  advChanged = opt.advanced ? { ...opt.advanced } : {};
  $('adv').open = Object.keys(advChanged).length > 0 && $('adv').open;
  loadAdvanced();
  updateGo();
  renderCardNotice();
}
function updateGo() {
  const n = Number(pressed('count'));
  const noun = current.kind === 'video' ? 'video' : 'picture';
  const down = comfyWasUp === false;
  $('downNotice').hidden = !down;
  $('go').disabled = down; $('goAll').disabled = down;
  $('go').textContent = current.group === 'Upscale' ? 'Upscale' : n > 1 ? `Make ${n} ${noun}s` : `Make ${noun}`;
  $('goAll').hidden = !(current.group === 'Pictures' && !current.images.length) || pictureModels().length < 2;
  $('goAll').textContent = `Same prompt on all ${pictureModels().length} picture models`;
  if (down) { $('est').textContent = 'ComfyUI is not open.'; $('est').title = ''; return; }
  const miss = current.missing ?? [];
  $('est').title = miss.join('\n');
  if (miss.length) { $('est').textContent = `Not installed yet: ${miss.length} model file${miss.length === 1 ? '' : 's'} missing (${miss.slice(0, 3).join(', ')}${miss.length > 3 ? ', …' : ''}). Open this template once in ComfyUI: it offers the downloads.`; return; }
  if (current.slow) { $('est').textContent = current.slow; return; }
  $('est').textContent = current.typical ? `About ${dur(current.typical * n)}` + (current.kind === 'video' ? '. You can keep working.' : '') : 'First run of this model: time unknown';
}
$('example').onclick = () => { if (current) { lastPrompt = $('prompt').value; $('prompt').value = current.example || ''; $('undoWrite').hidden = false; } };

function renderSlots() {
  $('slots').innerHTML = current.images.map((s) => `
    <div class="slot" data-node="${esc(s.node)}">${uploads[s.node]?.preview ? `<img src="${esc(uploads[s.node].preview)}" alt="">` : ''}
      <span>${esc(s.label)}<br><small>${uploads[s.node] ? 'click to change' : 'click, or drop a picture here'}</small></span>
      <input type="file" accept="image/*" aria-label="${esc(s.label)}"></div>`).join('');
  $('slots').querySelectorAll('.slot').forEach((slot) => {
    const node = slot.dataset.node, input = slot.querySelector('input');
    const take = async (file) => {
      if (!file || !file.type.startsWith('image/')) return;
      slot.querySelector('span').textContent = 'Uploading…';
      try {
        const r = await fetch('/api/upload?name=' + encodeURIComponent(file.name), { method: 'POST', headers: AUTH, body: file });
        const j = await r.json(); if (!r.ok) throw new Error(j.error);
        if (uploads[node]?.preview?.startsWith('blob:')) URL.revokeObjectURL(uploads[node].preview);
        uploads[node] = { name: j.name, preview: URL.createObjectURL(file) }; renderSlots();
      } catch (e) { slot.querySelector('span').textContent = 'Upload failed: ' + e.message; }
    };
    input.onchange = () => take(input.files[0]);
    slot.ondragover = (e) => { e.preventDefault(); slot.classList.add('drag'); };
    slot.ondragleave = () => slot.classList.remove('drag');
    slot.ondrop = (e) => { e.preventDefault(); slot.classList.remove('drag'); take(e.dataTransfer.files[0]); };
  });
}

const pressed = (id) => $(id).querySelector('[aria-pressed=true]').dataset.v;
function setPressed(id, v) { $(id).querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x.dataset.v === String(v))); }
for (const id of ['shape', 'count']) $(id).querySelectorAll('button').forEach((b) => b.onclick = () => { setPressed(id, b.dataset.v); store.set(id, b.dataset.v); updateGo(); });
$('duration').oninput = () => $('durTxt').textContent = $('duration').value + ' s';
$('seedClear').onclick = () => { $('seed').value = ''; };
$('prompt').oninput = () => { store.set('prompt', $('prompt').value); if (!$('prompt').value.trim()) libraryId = null; };

/* ---------- prompt writer ---------- */
$('style').value = store.get('style', ''); $('style').onchange = () => store.set('style', $('style').value);
/* ---------- guided prompt (questionnaire) ----------
   Click answers; "Write the prompt" sends them to the writer in a "Person: … Place: …" form,
   "Use without AI" puts them in the prompt box as plain text. Adults only: ages start at 20s. */
const Q = [
  { id: 'people', label: 'Who', one: true, opts: ['one woman', 'one man', 'a couple (woman and man)', 'two women', 'no people'] },
  { id: 'age', label: 'Age', one: true, opts: ['in her/his twenties', 'in her/his thirties', 'in her/his forties', 'over fifty'], skip: (a) => a.people === 'no people' },
  { id: 'build', label: 'Build', one: true, opts: ['slim', 'athletic', 'plus-size', 'muscular', 'tall and slender'], skip: (a) => a.people === 'no people' },
  { id: 'hair', label: 'Hair', one: true, opts: ['long dark hair', 'long blonde hair', 'long red hair', 'short hair', 'curly hair', 'wavy brown hair', 'black bob'], free: 'other hair…', skip: (a) => a.people === 'no people' },
  { id: 'wear', label: 'Wearing', one: true, opts: ['casual clothes', 'business outfit', 'evening dress', 'summer dress', 'sportswear', 'coat and scarf', 'jeans and a shirt', 'suit'], free: 'describe the outfit…', skip: (a) => a.people === 'no people' },
  { id: 'place', label: 'Place', one: true, opts: ['beach', 'pool terrace', 'living room', 'kitchen', 'hotel lobby', 'rooftop bar', 'restaurant', 'city street at night', 'yacht', 'garden', 'photo studio', 'office', 'gym', 'forest / nature'], free: 'other place…' },
  { id: 'doing', label: 'Doing', one: true, opts: ['standing, facing the camera', 'sitting', 'walking', 'looking over the shoulder', 'taking a mirror selfie', 'dancing', 'relaxing with a drink', 'getting ready', 'leaning against a wall'], free: 'what happens…' },
  { id: 'shot', label: 'Framing', one: true, opts: ['close-up portrait', 'half body (waist up)', 'three-quarter (knees up)', 'full body', 'wide shot with the place'] },
  { id: 'light', label: 'Light', one: true, opts: ['golden hour', 'backlight with a rim of light', 'soft daylight from a window', 'bright midday sun', 'soft studio light from the front', 'Rembrandt light (one cheek in shadow)', 'warm lamp / candle light', 'neon night light', 'dramatic low-key light'] },
  { id: 'mood', label: 'Mood', one: true, opts: ['relaxed', 'confident', 'playful', 'mysterious', 'elegant', 'candid / natural'] },
  { id: 'style', label: 'Look', one: true, opts: ['realistic photo', 'phone photo', 'cinematic film still', 'analog film', 'fashion editorial', 'dark luxury', 'anime', '3D cartoon'] },
  { id: 'camera', label: 'Camera', one: true, opts: ['camera stays still', 'slow push in', 'slow pull back', 'slow orbit around', 'tracking alongside', 'handheld'], video: true },
  { id: 'sound', label: 'Sound', one: true, opts: ['quiet room tone', 'sea and wind', 'city ambience', 'soft music', 'no sound'], video: true },
  { id: 'extra', label: 'Anything else', one: true, opts: [], free: 'any detail you want…' },
];
let qa = store.get('quest', {});
const pronounFix = (s, a) => s.replace('her/his', a.people === 'one man' ? 'his' : a.people?.startsWith('a couple') || a.people === 'two women' ? 'their' : 'her');
function questAnswers() {
  const a = qa, out = [];
  const isVideo = current.kind === 'video', hasPic = current.images.length > 0;
  if (!isVideo || !hasPic) {
    if (a.people && a.people !== 'no people') {
      const who = [a.people, a.age ? pronounFix(a.age, a) : 'adult', a.build ? `${a.build} build` : '', a.hair ?? ''].filter(Boolean).join(', ');
      out.push(`Person: ${who}.`);
    } else if (a.people === 'no people') out.push('People: none, the place only.');
    if (a.wear && a.people !== 'no people') out.push(`Wearing: ${a.wear}.`);
    if (a.place) out.push(`Place: ${a.place}.`);
  }
  if (a.doing) out.push(`${isVideo ? 'What happens' : 'Doing'}: ${a.doing}.`);
  if (a.shot && !hasPic) out.push(`Framing: ${a.shot}.`);
  if (a.light && !hasPic) out.push(`Light: ${a.light}.`);
  if (a.mood) out.push(`Mood: ${a.mood}.`);
  if (a.style && !hasPic) out.push(`Look: ${a.style}.`);
  if (isVideo && a.camera) out.push(`Camera: ${a.camera}.`);
  if (isVideo && a.sound) out.push(`Sound: ${a.sound}.`);
  if (a.extra) out.push(`Also: ${a.extra}.`);
  return out;
}
function renderQuest() {
  const isVideo = current.kind === 'video', hasPic = current.images.length > 0;
  $('qFor').textContent = `for ${current.title}${hasPic ? '. Your picture sets the look, so only the motion is asked' : ''}`;
  const rows = Q.filter((q) => (!q.video || isVideo) && !(q.skip && q.skip(qa))
    && !(hasPic && ['people', 'age', 'build', 'hair', 'wear', 'place', 'shot', 'light', 'style'].includes(q.id)));
  $('qBody').innerHTML = rows.map((q) => `<div class="q-row"><b>${esc(q.label)}</b><div class="q-chips" data-q="${q.id}">${
    q.opts.map((o) => `<button type="button" data-v="${esc(o)}" aria-pressed="${qa[q.id] === o}">${esc(o)}</button>`).join('')
  }${q.free ? `<input type="text" data-free="${q.id}" placeholder="${esc(q.free)}" value="${esc(q.opts.includes(qa[q.id]) ? '' : qa[q.id] ?? '')}">` : ''}</div></div>`).join('');
  $('qBody').querySelectorAll('.q-chips button').forEach((b) => b.onclick = () => {
    const id = b.parentElement.dataset.q;
    qa[id] = qa[id] === b.dataset.v ? undefined : b.dataset.v;
    store.set('quest', qa); renderQuest();
  });
  $('qBody').querySelectorAll('input[data-free]').forEach((i) => i.oninput = () => {
    qa[i.dataset.free] = i.value.trim() || undefined; store.set('quest', qa);
    i.parentElement.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', 'false'));
    $('qPreview').textContent = questAnswers().join(' ') || 'Click your answers above. Nothing is required.';
  });
  $('qPreview').textContent = questAnswers().join(' ') || 'Click your answers above. Nothing is required.';
}
$('guided').onclick = () => { renderQuest(); $('quest').showModal(); };
$('qClose').onclick = () => $('quest').close();
$('qClear').onclick = () => { qa = {}; store.set('quest', qa); renderQuest(); };
$('qPlain').onclick = () => {
  const t = questAnswers().join(' ');
  if (!t) return;
  lastPrompt = $('prompt').value; $('prompt').value = t.replace(/(^|\. )(\w+): /g, '$1'); store.set('prompt', $('prompt').value);
  $('undoWrite').hidden = false; libraryId = null; $('quest').close();
};
$('qWrite').onclick = async () => {
  const lines = questAnswers();
  if (!lines.length) { $('qPreview').textContent = 'Pick at least one answer first.'; return; }
  const idea = lines.join(' ') + ' For anything not stated, choose one fitting concrete detail.';
  const t0 = Date.now(); $('qWrite').disabled = true;
  const tick = setInterval(() => $('qWriteTxt').textContent = `Writing… ${Math.round((Date.now() - t0) / 1000)} s`, 500);
  try {
    const st = $('style').value;
    const { text, writer } = await api('/api/write-prompt', { idea, template: current.id, style: st.startsWith('@') ? '' : st, platform: st === '@instagram' ? 'instagram' : undefined });
    lastPrompt = $('prompt').value; $('prompt').value = text; store.set('prompt', text); $('undoWrite').hidden = false; libraryId = null;
    $('quest').close();
    formMsg(writer ? `written by ${writer} in ${Math.round((Date.now() - t0) / 1000)} s` : '');
  } catch (e) { $('qPreview').textContent = e.message; }
  finally { clearInterval(tick); $('qWrite').disabled = false; $('qWriteTxt').textContent = 'Write the prompt'; }
};

$('write').onclick = async () => {
  const idea = $('prompt').value.trim();
  if (!idea) { formMsg('Write a few words first.', true); $('prompt').focus(); return; }
  const t0 = Date.now(); $('write').disabled = true;
  const tick = setInterval(() => $('writeTxt').textContent = `Writing… ${Math.round((Date.now() - t0) / 1000)} s`, 500);
  try {
    const st = $('style').value;
    const { text, writer } = await api('/api/write-prompt', { idea, template: current.id, style: st.startsWith('@') ? '' : st, platform: st === '@instagram' ? 'instagram' : undefined });
    if (writer) formMsg(`written by ${writer} in ${Math.round((Date.now() - t0) / 1000)} s`);
    lastPrompt = idea; $('prompt').value = text; store.set('prompt', text); $('undoWrite').hidden = false;
  } catch (e) { formMsg(e.message, true); }
  finally { clearInterval(tick); $('write').disabled = false; $('writeTxt').textContent = 'Write it for me'; }
};
$('undoWrite').onclick = () => { if (lastPrompt != null) { $('prompt').value = lastPrompt; store.set('prompt', lastPrompt); } $('undoWrite').hidden = true; };

/* ---------- advanced ---------- */
const nice = (k) => k.replace(/^sampling_mode\./, '').replace(/_/g, ' ');
async function loadAdvanced() {
  const id = current.id;
  try { advFields = await api('/api/advanced/' + encodeURIComponent(id)); } catch (e) { $('advBody').innerHTML = `<p class="muted">${esc(e.message)}</p>`; return; }
  if (current.id !== id) return;
  let html = '', sec = '';
  for (const f of advFields) {
    if (f.section !== sec) { sec = f.section; html += `<div class="sec">${esc(sec)}</div>`; }
    const v = f.id in advChanged ? advChanged[f.id] : f.value;
    const name = `<label for="a-${esc(f.id)}" title="${esc(f.nodeTitle + ' → ' + f.key)}">${esc(nice(f.key))} <small>${esc(f.nodeTitle)}</small></label>`;
    const at = `id="a-${esc(f.id)}" data-id="${esc(f.id)}"`, cls = f.id in advChanged ? ' changed' : '';
    if (f.type === 'longtext') html += `<div class="af wide${cls}">${name}<textarea ${at}>${esc(v)}</textarea></div>`;
    else if (f.type === 'choice' && f.options) html += `<div class="af${cls}">${name}<select ${at}>${f.options.map((o) => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></div>`;
    else if (f.type === 'bool') html += `<div class="af${cls}">${name}<select ${at}><option value="true"${v ? ' selected' : ''}>on</option><option value="false"${!v ? ' selected' : ''}>off</option></select></div>`;
    else if (f.type === 'number') html += `<div class="af${cls}">${name}<input type="number" ${at} value="${esc(v)}"${f.min != null ? ` min="${f.min}"` : ''}${f.max != null ? ` max="${f.max}"` : ''} step="${f.step ?? 'any'}"></div>`;
    else html += `<div class="af${cls}">${name}<input type="text" ${at} value="${esc(v)}"></div>`;
  }
  $('advBody').innerHTML = html || '<p class="muted" style="margin-top:10px">This model has no extra settings.</p>';
  $('advBody').querySelectorAll('[data-id]').forEach((el) => el.oninput = el.onchange = () => {
    const f = advFields.find((x) => x.id === el.dataset.id);
    const v = f.type === 'number' ? Number(el.value) : f.type === 'bool' ? el.value === 'true' : el.value;
    if (String(v) === String(f.value) || (f.type === 'number' && (el.value.trim() === '' || !Number.isFinite(v)))) delete advChanged[f.id]; else advChanged[f.id] = v;
    el.closest('.af').classList.toggle('changed', f.id in advChanged); advResetLabel();
  });
  advResetLabel();
}
function advResetLabel() { const n = Object.keys(advChanged).length; $('advReset').hidden = !n; $('advReset').textContent = `Reset ${n} change${n === 1 ? '' : 's'}`; }
$('advReset').onclick = (e) => { e.preventDefault(); advChanged = {}; loadAdvanced(); };

/* ---------- make ---------- */
function formBody() {
  const seedTxt = $('seed').value.trim();
  const images = Object.fromEntries(current.images.map((s) => [s.node, uploads[s.node]?.name]));
  return { template: current.id, prompt: $('prompt').value, images, inputFiles: images, shape: pressed('shape'), duration: Number($('duration').value),
    seed: /^\d{1,15}$/.test(seedTxt) ? Number(seedTxt) : undefined, advanced: { ...advChanged }, libraryId: libraryId ?? undefined };
}
async function queue(body, n = 1) {
  let first = null;
  try {
    for (let i = 0; i < n; i++) {
      const j = await api('/api/generate', { ...body, seed: body.seed != null ? body.seed + i : undefined });
      first ??= j.id;
    }
  } finally { if (first) { follow = first; pollJobs(); if (matchMedia('(max-width: 900px)').matches) $('stage').scrollIntoView({ behavior: 'smooth', block: 'start' }); } } // also when a later one was refused: the first ones are running
  return first;
}
async function go() {
  if ($('go').disabled) return;
  formMsg('');
  $('go').disabled = true; $('go').textContent = current.slow ? 'Writing and checking the prompt (minutes)…' : 'Checking the prompt…';
  try { await queue(formBody(), Number(pressed('count'))); view('create'); }
  catch (e) { formMsg(e.message, true); }
  finally { updateGo(); }
}
$('go').onclick = go;
// The H3 prompt-helper card writes up to 8,192 tokens on the CPU first (5-7 minutes at 100 % CPU): not part of the compare run.
const pictureModels = () => templates.filter((t) => t.group === 'Pictures' && !t.images.length && !t.missing?.length && t.id !== 'image_minimax_h3_image_t2i');
$('goAll').onclick = async () => {
  formMsg(''); $('goAll').disabled = true;
  try {
    const body = formBody(); let first = null;
    try { for (const t of pictureModels()) { const j = await api('/api/generate', { ...body, template: t.id, advanced: {} }); first ??= j.id; } }
    finally { if (first) { follow = first; pollJobs(); } }
    toast(`${pictureModels().length} pictures queued, one per model`);
  } catch (e) { formMsg(e.message, true); }
  finally { $('goAll').disabled = false; }
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !$('viewCreate').hidden) { e.preventDefault(); go(); return; }
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || $('picker').open) return;
  if ($('viewModels').hidden === false) return;
  if (!$('light').open && (document.querySelector('dialog[open]') || ($('viewCreate').hidden && $('viewGallery').hidden))) return; // no picture on screen
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { step(e.key === 'ArrowRight' ? 1 : -1); e.preventDefault(); }
  if (e.key.toLowerCase() === 'f' && shown) fav(shown);
  if ($('light').open && zoom?.img?.isConnected && (e.key === '0' || e.key === '1' || e.key === '2')) { e.preventDefault(); zoom.box.querySelector(`.zoombar [data-z="${e.key === '0' ? 'fit' : e.key}"]`)?.click(); }
});

/* ---------- queue + live progress ---------- */
let jobsTimer;
async function pollJobs() {
  clearTimeout(jobsTimer);
  if (document.hidden) { jobsTimer = setTimeout(pollJobs, 4000); return; }
  let list = [];
  try { list = await api('/api/jobs'); } catch { /* server away */ }
  const active = list.filter((j) => j.state === 'running' || j.state === 'waiting');
  $('queueBox').hidden = !list.some((j) => j.state !== 'done');
  $('cancelAll').hidden = active.length < 2;
  $('queue').innerHTML = list.filter((j) => j.state !== 'done').map((j) => {
    const pct = j.steps ? Math.round(100 * j.step / j.steps) : null;
    if (j.state === 'error') return `<div class="job err"><div class="t"><b>${esc(j.title)}</b></div><div class="s">${esc(j.error)}</div></div>`;
    if (j.state === 'cancelled') return `<div class="job"><div class="t"><b>${esc(j.title)}</b></div><div class="s">Cancelled</div></div>`;
    return `<div class="job"><div class="t"><b>${esc(j.title)}</b><button class="x" type="button" data-cancel="${esc(j.id)}" title="Cancel" aria-label="Cancel">${ico('x')}</button></div>
      ${j.state === 'running' ? `<div class="prog${pct == null ? ' indet' : ''}"><i style="width:${pct ?? 30}%"></i></div>
      <div class="s"><span>${esc(j.stage)}${j.steps ? ` ${j.step}/${j.steps}` : ''}</span><span class="num">${dur(j.seconds)}${j.typical ? ' of ~' + dur(j.typical) : ''}</span></div>`
      : `<div class="s"><span>Waiting, number ${j.position || '…'} in line</span></div>`}</div>`;
  }).join('');
  $('queue').querySelectorAll('[data-cancel]').forEach((b) => b.onclick = () => api(`/api/job/${b.dataset.cancel}/cancel`, {}).then(() => { if (follow === b.dataset.cancel) { follow = null; renderStage(); } pollJobs(); }).catch((e) => toast(e.message)));
  $('cancelAll').onclick = async () => { for (const j of active.slice().reverse()) await api(`/api/job/${j.id}/cancel`, {}).catch(() => {}); follow = null; renderStage(); pollJobs(); };

  let finished = false, showFile = null;
  for (const j of list) {
    const before = jobsSeen.get(j.id);
    if (j.state === 'done' && before !== 'done') { finished = true; if (follow === j.id || !follow) { follow = null; showFile = j.file; } }
    if (j.state === 'error' && before !== 'error' && follow === j.id) { follow = null; renderStage(); }
    jobsSeen.set(j.id, j.state);
  }
  try {
    if (finished) { await loadPics(); if (showFile) { const p = pics.find((x) => x.file === showFile); if (p) show(p); } templates = await api('/api/templates'); current = templates.find((t) => t.id === current.id) ?? current; updateGo(); }
    const f = follow && list.find((j) => j.id === follow);
    if (f && (f.state === 'running' || f.state === 'waiting')) renderLive(f);
    else if (follow && !f) { follow = null; renderStage(); }
  } catch { /* the next round tries again */ }
  finally { jobsTimer = setTimeout(pollJobs, active.length ? 900 : 3000); }
}
function renderLive(j) {
  $('stage').classList.remove('bare');
  const pct = j.steps ? Math.round(100 * j.step / j.steps) : null;
  const img = j.previewN ? `<img src="/api/job/${j.id}/preview?n=${j.previewN}" alt="Preview">` : `<div class="empty"><b>${j.state === 'waiting' ? 'Waiting in line' : esc(j.stage || 'Starting')}</b>${j.typical ? `Usually takes about ${dur(j.typical)}.` : 'The first run loads the model, so it takes longer.'}</div>`;
  $('stage').innerHTML = `${img}<div class="live"><div class="row1"><span>${esc(j.title)}: ${j.state === 'waiting' ? 'waiting' : esc(j.stage || 'starting')}${j.steps ? ` ${j.step}/${j.steps}` : ''}</span><span class="num">${dur(j.seconds)}</span></div>
    <div class="prog${pct == null ? ' indet' : ''}"><i style="width:${pct ?? 30}%"></i></div></div>`;
  $('actions').innerHTML = `<button class="btn danger" type="button" id="liveCancel">${ico('stop')}Cancel</button>`;
  $('liveCancel').onclick = () => api(`/api/job/${j.id}/cancel`, {}).then(() => { follow = null; renderStage(); pollJobs(); });
  $('info').innerHTML = j.prompt ? `<p class="p">${esc(j.prompt)}</p>` : '';
}

/* ---------- results ---------- */
const mediaTag = (p, attrs = '') => p.video ? `<video src="${src(p)}" ${attrs}></video>` : `<img src="${src(p)}" alt="" ${attrs}>`;
function actionsHtml(p) {
  const b = (act, icon, label, extra = '', attrs = '') => `<button class="btn ${extra}" type="button" data-act="${act}" ${attrs}>${ico(icon)}${label}</button>`;
  return b('fav', 'star', 'Favourite', p.fav ? 'on' : '', `aria-pressed="${Boolean(p.fav)}"`) + (p.template ? b('reuse', 'reuse', 'Reuse settings') + b('vary', 'vary', 'More like this') : '') +
    (p.video ? '' : b('upscale', 'up', 'Upscale') + b('edit', 'edit', 'Edit') + b('video', 'film', 'Make video')) +
    `<span class="sp"></span><a class="btn icon" href="${src(p)}" download title="Download" aria-label="Download">${ico('down')}</a>` +
    `<button class="btn icon danger" type="button" data-act="delete" title="Delete" aria-label="Delete">${ico('trash')}</button>`;
}
function bindActions(root, p) {
  root.querySelectorAll('[data-act]').forEach((b) => b.onclick = () => act(b.dataset.act, p, root));
}
async function useAs(p, templateId, opt = {}) {
  const t = templates.find((x) => x.id === templateId);
  if (!t) throw new Error('That model is not in Picture Studio.');
  const { name } = await api('/api/pictures/use', { file: p.file });
  select(t.id, { uploads: { [t.images[0].node]: { name, preview: src(p) } }, prompt: opt.prompt ?? '' });
  closeLight(); view('create');
  if (t.prompt) $('prompt').focus();
}
async function act(a, p, root) {
  try {
    if (a === 'fav') return fav(p);
    if (a === 'reuse') {
      const ups = {};
      for (const [node, name] of Object.entries(p.inputs ?? {})) if (name) ups[node] = { name, preview: `/api/input?name=${encodeURIComponent(name)}` };
      select(p.template, { prompt: p.prompt ?? '', uploads: ups, duration: p.duration, advanced: p.advanced });
      if (p.shape) setPressed('shape', p.shape);
      $('seed').value = p.seed ?? '';
      closeLight(); view('create'); toast('Settings loaded. The same seed gives the same result.');
    }
    if (a === 'vary') { await queue({ template: p.template, prompt: p.prompt, images: p.inputs ?? {}, inputFiles: p.inputs, shape: p.shape, duration: p.duration, advanced: p.advanced ?? {} }, 2); closeLight(); view('create'); toast('2 new versions queued'); }
    if (a === 'upscale') { await useAs(p, 'utility_seedvr2_3b_int8_upscale_image'); await queue(formBody(), 1); toast('Upscale queued'); }
    if (a === 'edit') await useAs(p, 'image_minimax_h3_image_edit');
    if (a === 'video') { await useAs(p, 'video_ltx2_5_i2v'); if (p.shape && $('shape').querySelector(`[data-v="${p.shape}"]`)) setPressed('shape', p.shape); }
    if (a === 'delete') {
      const bar = root;
      bar.innerHTML = `<span>Delete this ${p.video ? 'video' : 'picture'} for good?</span> <button class="btn solid-bad" type="button" data-yes>Delete</button> <button class="btn" type="button" data-no>Keep</button>`;
      bar.querySelector('[data-no]').onclick = () => { bar.innerHTML = actionsHtml(p); bindActions(bar, p); };
      bar.querySelector('[data-yes]').onclick = async () => {
        const i = pics.findIndex((x) => x.file === p.file);
        try {
          const d = await api('/api/pictures/delete', { file: p.file });
          if (d.comfyCopy === 'not found') toast('Deleted here. ComfyUI\'s own copy was not found in its output folder (see COMFY_OUTPUT in the README).');
        } catch (e) { toast('Could not delete: ' + e.message); bar.querySelector('[data-no]').click(); return; }
        await loadPics();
        const next = pics[Math.min(i, pics.length - 1)];
        if ($('light').open) next ? openLight(next) : closeLight();
        shown = null; next ? show(next) : renderStage();
        if (!$('viewGallery').hidden) renderGallery();
      };
    }
  } catch (e) { toast(e.message); }
}
async function fav(p) {
  p.fav = !p.fav;
  try { await api('/api/pictures/fav', { file: p.file, fav: p.fav }); } catch (e) { p.fav = !p.fav; toast(e.message); }
  if (shown?.file === p.file) show(p);
  if ($('light').open) openLight(p);
  renderRecent(); if (!$('viewGallery').hidden) renderGallery();
}
function show(p) { shown = p; if (!follow) renderStage(); renderRecent(); }
function renderStage() {
  const p = shown;
  $('stage').classList.toggle('bare', !p);
  if (!p) {
    $('stage').innerHTML = comfyWasUp === false ? `<div class="empty"><b>ComfyUI is not open</b>Picture Studio makes pictures through ComfyUI. Open it, wait until the dot at the top turns green, then press Make picture.</div>`
      : `<div class="empty"><b>Nothing here yet</b>Pick a model on the left, write a few words, and press Make picture. Your results show up here.</div>`;
    $('actions').innerHTML = ''; $('info').innerHTML = ''; return;
  }
  $('stage').innerHTML = mediaTag(p, p.video ? 'controls autoplay loop' : 'class="zoomable" title="Click to view full screen"');
  const z = $('stage').querySelector('img'); if (z) z.onclick = () => openLight(p);
  $('actions').innerHTML = actionsHtml(p); bindActions($('actions'), p);
  $('info').innerHTML = (p.prompt ? `<p class="p" id="pTxt" title="Click to show all">${esc(p.prompt)}</p>` : '') +
    `<div class="chips num">${[p.title, p.shape, p.duration && p.video ? p.duration + ' s long' : null, p.seed != null ? 'seed ' + p.seed : null, p.seconds ? 'made in ' + dur(p.seconds) : null].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('')}
      ${p.prompt ? '<button class="link" type="button" id="pCopy">Copy prompt</button>' : ''}</div>`;
  if ($('pTxt')) $('pTxt').onclick = () => $('pTxt').classList.toggle('open');
  if ($('pCopy')) $('pCopy').onclick = () => navigator.clipboard.writeText(p.prompt).then(() => toast('Prompt copied'));
}
function thumbHtml(p, i) {
  return `<button class="thumb${shown?.file === p.file ? ' sel' : ''}" type="button" data-i="${i}" title="${esc((p.prompt || p.file).slice(0, 200))}">
    ${p.video ? `<video src="${src(p)}#t=0.5" muted preload="metadata"></video>` : `<img loading="lazy" src="${src(p)}" alt="">`}
    <span class="badge">${p.fav ? `<span class="f">${ico('star')}</span>` : ''}${p.video ? `<span>${ico('film')}</span>` : ''}</span></button>`;
}
function renderRecent() {
  const list = pics.slice(0, 12);
  $('recent').innerHTML = list.map(thumbHtml).join('') || '<p class="muted" style="grid-column:1/-1;font-size:12.5px">Pictures and videos you make appear here.</p>';
  $('recent').querySelectorAll('.thumb').forEach((el) => el.onclick = () => { follow = null; show(list[el.dataset.i]); });
}
async function loadPics() { pics = await api('/api/pictures'); renderRecent(); }
function step(d) {
  const list = $('light').open || !$('viewGallery').hidden ? galleryList() : pics;
  const cur = $('light').open ? lightItem : shown;
  const i = list.findIndex((x) => x.file === cur?.file);
  const next = list[i + d]; if (!next) return;
  if ($('light').open) openLight(next); else { follow = null; show(next); }
}

/* ---------- gallery ---------- */
let gFilter = 'all', gLimit = 60;
const galleryList = () => { const q = $('gSearch').value.trim().toLowerCase();
  return pics.filter((p) => (gFilter === 'all' || (gFilter === 'fav' && p.fav) || (gFilter === 'video' && p.video) || (gFilter === 'image' && !p.video)) && (!q || (p.prompt || '').toLowerCase().includes(q))); };
function renderGallery() {
  const list = galleryList();
  $('gCount').textContent = `${list.length} of ${pics.length}`;
  $('gGrid').innerHTML = list.slice(0, gLimit).map(thumbHtml).join('') || `<p class="muted" style="grid-column:1/-1">${pics.length ? 'Nothing matches.' : 'Nothing made yet.'}</p>`;
  $('gGrid').querySelectorAll('.thumb').forEach((el) => el.onclick = () => openLight(list[el.dataset.i]));
  $('gMore').hidden = list.length <= gLimit;
}
$('gBar').querySelectorAll('.chip').forEach((b) => b.onclick = () => { gFilter = b.dataset.f; gLimit = 60; $('gBar').querySelectorAll('.chip').forEach((x) => x.setAttribute('aria-pressed', x === b)); renderGallery(); });
$('gSearch').oninput = () => { gLimit = 60; renderGallery(); };
$('gMore').onclick = () => { gLimit += 60; renderGallery(); };

/* ---------- lightbox ---------- */
let lightItem = null;
function openLight(p) {
  lightItem = p; shown = p;
  const list = !$('viewGallery').hidden ? galleryList() : pics, i = list.findIndex((x) => x.file === p.file);
  $('lbMedia').innerHTML = mediaTag(p, p.video ? 'controls autoplay loop' : '') +
    (i > 0 ? `<button class="nav prev" type="button" aria-label="Previous">${ico('back')}</button>` : '') + (i < list.length - 1 ? `<button class="nav next" type="button" aria-label="Next">${ico('chev')}</button>` : '');
  $('lbMedia').querySelector('.prev')?.addEventListener('click', () => step(-1)); $('lbMedia').querySelector('.next')?.addEventListener('click', () => step(1));
  if (!p.video) setupZoom();
  $('lbPos').textContent = `${i + 1} of ${list.length}`;
  $('lbActions').innerHTML = actionsHtml(p); bindActions($('lbActions'), p);
  $('lbPrompt').textContent = p.prompt || 'No prompt saved'; $('lbCopy').hidden = !p.prompt;
  $('lbCopy').onclick = () => navigator.clipboard.writeText(p.prompt).then(() => toast('Prompt copied'));
  const changed = Object.entries(p.advanced ?? {}).map(([k, v]) => `${nice(k.split('|')[1])}: ${v}`).join(', ');
  $('lbKv').innerHTML = [['Model', p.title || 'unknown'], ['Shape', p.shape], ['Length', p.video && p.duration ? p.duration + ' s' : null], ['Seed', p.seed], ['Time', p.seconds ? dur(p.seconds) : null],
    ['Changed', changed || null], ['Made', p.made ? new Date(p.made).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : null], ['File', p.file]]
    .filter(([, v]) => v != null && v !== '').map(([k, v]) => `<dt>${k}</dt><dd class="num">${esc(v)}</dd>`).join('');
  if (!$('light').open) $('light').showModal();
}
function closeLight() { if ($('light').open) $('light').close(); }

/* ---------- zoom in the viewer: Fit / 100 % / 200 %, mouse wheel, drag to move ---------- */
let zoom = null;
function setupZoom() {
  const box = $('lbMedia'), img = box.querySelector('img');
  if (!img) return;
  box.classList.remove('zoomed');
  const bar = document.createElement('div');
  bar.className = 'zoombar';
  bar.innerHTML = '<button type="button" data-z="fit">Fit</button><button type="button" data-z="1">100 %</button><button type="button" data-z="2">200 %</button><span class="num" id="zoomPct"></span>';
  box.appendChild(bar);
  zoom = { scale: 0, x: 0, y: 0, img, box };
  const label = () => {
    $('zoomPct').textContent = zoom.scale ? Math.round(zoom.scale * 100) + ' %' : 'fit';
    bar.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.z === 'fit' ? !zoom.scale : Number(b.dataset.z) === zoom.scale));
  };
  const clamp = () => {
    const w = img.naturalWidth * zoom.scale, h = img.naturalHeight * zoom.scale, bw = box.clientWidth, bh = box.clientHeight;
    zoom.x = w <= bw ? (bw - w) / 2 : Math.min(0, Math.max(bw - w, zoom.x));
    zoom.y = h <= bh ? (bh - h) / 2 : Math.min(0, Math.max(bh - h, zoom.y));
  };
  const apply = () => {
    if (!zoom.scale) { box.classList.remove('zoomed'); img.style.transform = ''; img.style.width = ''; label(); return; }
    box.classList.add('zoomed'); clamp();
    img.style.width = img.naturalWidth + 'px';
    img.style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
    label();
  };
  // zoom keeping the point under the cursor (or the centre) where it is
  const zoomTo = (s, cx = box.clientWidth / 2, cy = box.clientHeight / 2) => {
    const r = img.getBoundingClientRect(), b = box.getBoundingClientRect();
    const old = zoom.scale || r.width / img.naturalWidth;
    const px = (cx - (zoom.scale ? zoom.x : r.left - b.left)) / old, py = (cy - (zoom.scale ? zoom.y : r.top - b.top)) / old;
    zoom.scale = s; if (s) { zoom.x = cx - px * s; zoom.y = cy - py * s; }
    apply();
  };
  bar.querySelectorAll('button').forEach((b) => b.onclick = (e) => { e.stopPropagation(); zoomTo(b.dataset.z === 'fit' ? 0 : Number(b.dataset.z)); });
  let moved = false;
  img.onclick = (e) => { if (moved) return; const b = box.getBoundingClientRect(); zoomTo(zoom.scale ? 0 : 1, e.clientX - b.left, e.clientY - b.top); };
  box.onwheel = (e) => {
    e.preventDefault();
    const b = box.getBoundingClientRect(), r = img.getBoundingClientRect();
    const cur = zoom.scale || r.width / img.naturalWidth;
    const next = Math.min(4, Math.max(0.1, cur * (e.deltaY < 0 ? 1.25 : 0.8)));
    zoomTo(next <= r.width / img.naturalWidth && !zoom.scale ? 0 : next, e.clientX - b.left, e.clientY - b.top);
  };
  img.onpointerdown = (e) => {
    if (!zoom.scale) return;
    moved = false; box.classList.add('drag'); img.setPointerCapture(e.pointerId);
    const sx = e.clientX - zoom.x, sy = e.clientY - zoom.y;
    img.onpointermove = (m) => { moved = true; zoom.x = m.clientX - sx; zoom.y = m.clientY - sy; apply(); };
    img.onpointerup = () => { box.classList.remove('drag'); img.onpointermove = null; setTimeout(() => { moved = false; }, 0); };
  };
  if (img.complete) label(); else img.onload = label;
}
$('lbClose').onclick = closeLight;
$('light').addEventListener('close', () => { $('lbMedia').innerHTML = ''; renderStage(); renderRecent(); });

/* ---------- prompt library ---------- */
let lib = null, libCat = 'instagram';
const DEFAULT_PERSON = 'a woman in her mid-twenties with long dark hair';
$('person').value = store.get('person', DEFAULT_PERSON);
$('person').oninput = () => { store.set('person', $('person').value); renderPrompts(); };
const withPerson = (text) => text.replaceAll('{person}', $('person').value.trim() || DEFAULT_PERSON).replace(/^./, (c) => c.toUpperCase());
async function loadPrompts() { try { lib = await api('/api/prompts'); renderPrompts(); } catch (e) { $('pGrid').innerHTML = `<p class="muted">${esc(e.message)}</p>`; } }
function renderPrompts() {
  if (!lib) return;
  $('pChips').innerHTML = lib.categories.map((c) => `<button class="chip" type="button" data-c="${esc(c.id)}" aria-pressed="${c.id === libCat}">${esc(c.label)} <span class="num count">${lib.prompts.filter((p) => p.cat === c.id).length}</span></button>`).join('');
  $('pChips').querySelectorAll('.chip').forEach((b) => b.onclick = () => { libCat = b.dataset.c; renderPrompts(); });
  const SHAPE = { wide: 'Wide', square: 'Square', tall: 'Tall 9:16', feed: 'IG post 4:5' };
  const list = lib.prompts.filter((p) => p.cat === libCat);
  $('pGrid').innerHTML = list.map((p, i) => `
    <article class="card pcard">
      ${p.thumb ? `<img loading="lazy" alt="" src="/pictures/${encodeURIComponent(p.thumb)}">` : ''}
      <div><b>${esc(p.title)}</b><span class="ptext">${esc(withPerson(p.text))}</span>
        <span class="prow"><span class="time">${[SHAPE[p.shape], p.useTitle ?? 'any model'].filter(Boolean).map(esc).join(', ')}${p.useTitle && !p.useInstalled ? ' (not installed)' : ''}</span>
          <button class="btn" type="button" data-copy="${i}" title="Copy the prompt">${ico('copy')}</button>
          <button class="btn primary" type="button" data-use="${i}">Use</button></span></div>
    </article>`).join('');
  $('pGrid').querySelectorAll('[data-copy]').forEach((b) => b.onclick = () => navigator.clipboard.writeText(withPerson(list[b.dataset.copy].text)).then(() => toast('Prompt copied')));
  $('pGrid').querySelectorAll('[data-use]').forEach((b) => b.onclick = () => {
    const p = list[b.dataset.use];
    const target = p.useInstalled ? p.use : p.kind === current.kind ? current.id : templates.find((t) => t.kind === p.kind && !t.images.length && !t.missing?.length)?.id ?? current.id;
    select(target, { prompt: withPerson(p.text) });
    store.set('prompt', $('prompt').value);
    if ($('shape').querySelector(`[data-v="${p.shape}"]`)) { setPressed('shape', p.shape); store.set('shape', p.shape); }
    libraryId = p.id; $('undoWrite').hidden = true;
    view('create'); toast(`Loaded “${p.title}”. Change any detail, then press Make.`);
  });
}

/* ---------- models ---------- */
let mData = null, mFilter = 'all', mSort = 'type';
async function loadModels() {
  $('mBody').innerHTML = '<tr><td colspan="5" class="muted">Reading the model folders…</td></tr>';
  try { mData = await api('/api/models'); } catch (e) { $('mBody').innerHTML = `<tr><td colspan="5">${esc(e.message)}</td></tr>`; return; }
  renderModels();
}
function renderModels() {
  const m = mData.models;
  const dups = m.filter((f) => f.duplicateOf), unused = m.filter((f) => !f.usedBy.length && !f.duplicateOf);
  const size = (l) => gb(l.reduce((s, f) => s + f.size, 0));
  $('sum').innerHTML = `
    <div class="sumc"><b class="num">${size(m)}</b><span>${m.length} model files in ${mData.roots.length} folder${mData.roots.length === 1 ? '' : 's'}</span></div>
    <div class="sumc"><b class="num">${size(dups)}</b><span>${dups.length} exact copies of files you already have</span>${dups.length ? `<button class="btn" type="button" id="dupAll">${ico('trash')}Move all ${dups.length} copies to the trash</button>` : ''}</div>
    <div class="sumc"><b class="num">${size(unused)}</b><span>${unused.length} files that no model here uses</span></div>
    <div class="sumc"><b class="num">${size(mData.trash)}</b><span>${mData.trash.length} file${mData.trash.length === 1 ? '' : 's'} in the trash, still on disk</span></div>`;
  if ($('dupAll')) $('dupAll').onclick = async () => { $('dupAll').disabled = true; for (const f of dups) await api('/api/models/delete', { path: f.path }).catch((e) => toast(e.message)); toast(`${dups.length} copies moved to the trash`); loadModels(); };
  const q = $('mSearch')?.value.trim().toLowerCase() ?? '';
  const filters = [['all', 'All'], ['dup', 'Copies'], ['unused', 'Unused'], ...mData.roots.map((r) => ['root:' + r.id, r.label])];
  if (!$('mSearch')) {
    $('mBar').innerHTML = `<span id="mChips" style="display:contents"></span><span class="sp"></span>
      <select id="mSort" style="width:auto;height:34px;padding:0 8px" aria-label="Sort"><option value="type">Grouped by type</option><option value="size">Biggest first</option></select>
      <input type="search" id="mSearch" placeholder="Search file name" aria-label="Search file name">`;
    $('mSearch').oninput = renderModels; $('mSort').onchange = () => { mSort = $('mSort').value; renderModels(); };
  }
  $('mChips').innerHTML = filters.map(([f, l]) => `<button class="chip" type="button" data-f="${esc(f)}" aria-pressed="${f === mFilter}">${esc(l)}</button>`).join('');
  $('mChips').querySelectorAll('.chip').forEach((b) => b.onclick = () => { mFilter = b.dataset.f; renderModels(); });
  let list = m.filter((f) => (mFilter === 'all' || (mFilter === 'dup' && (f.duplicateOf || f.sameNameOtherSize)) || (mFilter === 'unused' && unused.includes(f)) || mFilter === 'root:' + f.root) && (!q || f.name.toLowerCase().includes(q)));
  if (mSort === 'size') list = [...list].sort((a, b) => b.size - a.size);
  let html = '', type = '';
  for (const f of list) {
    if (mSort === 'type' && f.type !== type) { type = f.type; html += `<tr class="type"><td colspan="5">${esc(type.replace(/_/g, ' '))}</td></tr>`; }
    const tags = [...f.usedBy.map((u) => `<span class="tag use">${esc(u)}</span>`),       f.duplicateOf ? `<span class="tag dup" title="${esc(f.duplicateOf)}">exact copy, the original stays in ${esc(f.duplicateOfLabel ?? 'the other folder')}</span>` : '',
      f.sameNameOtherSize ? `<span class="tag odd" title="${esc(f.sameNameOtherSize.join(', '))}">same name, different size: check before deleting</span>` : '',
      unused.includes(f) ? '<span class="tag">not used here</span>' : ''].join('');
    html += `<tr><td class="name">${esc(f.name)}<small>${esc(f.path)}</small></td><td class="nw">${esc(f.rootLabel)}</td><td class="num nw" style="text-align:right">${gb(f.size)}</td><td>${tags}</td>
      <td class="act"><button class="btn danger" type="button" data-i="${m.indexOf(f)}">${ico('trash')}Delete</button></td></tr>`;
  }
  $('mBody').innerHTML = html || `<tr><td colspan="5" class="muted">${mData.roots.length ? 'Nothing here.' : 'No model folder found. Set MODEL_ROOTS to your ComfyUI models folder (see the README) and start Picture Studio again. Making pictures works without it.'}</td></tr>`;
  $('mBody').querySelectorAll('button[data-i]').forEach((b) => b.onclick = () => {
    const f = m[b.dataset.i], td = b.parentElement;
    const warn = f.duplicateOf ? '' : f.usedBy.length ? `${f.usedBy.length} model${f.usedBy.length === 1 ? '' : 's'} here stop working. ` : '';
    td.innerHTML = `<span class="muted" style="font-size:12px;white-space:normal">${esc(warn)}</span> <button class="btn solid-bad" type="button">Move to trash</button> <button class="btn" type="button">Keep</button>`;
    td.querySelectorAll('.btn')[1].onclick = renderModels;
    td.querySelectorAll('.btn')[0].onclick = async () => { try { await api('/api/models/delete', { path: f.path }); loadModels(); } catch (e) { toast(e.message); } };
  });
  const t = mData.trash;
  if (!t.length) { $('trash').innerHTML = '<h2>Trash</h2><p class="muted">Empty. Deleted models land here first, so you can put them back. Emptying the trash frees the disk space.</p>'; return; }
  $('trash').innerHTML = `<h2>Trash: ${size(t)}</h2><div class="tablewrap"><table><tbody>${t.map((f, i) => `<tr><td class="name">${esc(f.name)}<small>was in ${esc(f.from || '?')}, deleted ${esc(f.deleted)}</small></td>
    <td class="num nw" style="text-align:right">${gb(f.size)}</td><td class="act"><button class="btn" type="button" data-r="${i}">${ico('reuse')}Put back</button></td></tr>`).join('')}</tbody></table></div>
    <p id="emptyRow" style="margin-top:14px"><button class="btn danger" type="button" id="emptyTrash">${ico('trash')}Empty the trash and free ${size(t)}</button></p>`;
  $('trash').querySelectorAll('[data-r]').forEach((b) => b.onclick = () => api('/api/models/restore', { trashPath: t[b.dataset.r].trashPath }).then(loadModels).catch((e) => toast(e.message)));
  $('emptyTrash').onclick = () => {
    $('emptyRow').innerHTML = `This removes ${t.length} file${t.length === 1 ? '' : 's'} for good. <button class="btn solid-bad" type="button" id="emptyYes">Empty the trash</button> <button class="btn" type="button" id="emptyNo">Cancel</button>`;
    $('emptyNo').onclick = renderModels;
    $('emptyYes').onclick = () => api('/api/models/empty-trash', { confirm: 'EMPTY' }).then(loadModels).catch((e) => toast(e.message));
  };
}

/* ---------- start ---------- */
let begun = false;
async function start() {
  try { templates = await api('/api/templates'); }
  catch (e) {
    $('stage').innerHTML = `<div class="empty"><b>Picture Studio could not load its models</b>${esc(e.message)}<br><br><button class="btn" type="button" id="retry">Try again</button></div>`;
    $('retry').onclick = start; return;
  }
  setPressed('shape', store.get('shape', 'wide')); setPressed('count', store.get('count', '1'));
  select(store.get('template', templates[0].id), { prompt: store.get('prompt', '') });
  await loadPics();
  if (pics[0]) show(pics[0]); else renderStage();
  if (!begun) { begun = true; status(); setInterval(status, 4000); pollJobs(); }
}
setPhase(); setInterval(setPhase, 600000);
start();
document.addEventListener('visibilitychange', () => { if (!document.hidden && begun) { status(); pollJobs(); } });
