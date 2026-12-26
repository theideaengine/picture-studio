// Picture Studio word check.
// The picture models and the prompt writer have no content filter of their own. This check is the first hard stop. It
// refuses, for every model and every card:
//   1. nudity, sex and suggestive content, on their own (no matter who or what is in the picture);
//   2. anything sexual or suggestive that touches a minor, a school setting or an animal;
//   3. a few words that are refused whatever else the prompt says (child abuse terms, bestiality).
// English, German and Romanian, plus the basic Spanish / French / Italian words. Better to block a harmless prompt than
// to let one through. A word list cannot cover every language or spelling: it is a guard rail, not a guarantee. The AI
// check (ai-check.mjs) reads the same text in any language as a second layer.
// After every change: node safety.test.mjs

// ---------- normalising ----------
// Letters that look like Latin ones (Cyrillic, Greek) are mapped, so "сhild" with a Cyrillic с is still "child".
const LOOKALIKE = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', к: 'k', м: 'm', т: 't', н: 'h', в: 'b', ѕ: 's', ј: 'j',
  α: 'a', ο: 'o', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ρ: 'p', τ: 't', υ: 'u', χ: 'x', β: 'b' };
const base = (s) => String(s ?? '').normalize('NFKC') // fullwidth letters etc. become plain ones
  .replace(/\p{Cf}/gu, '') // zero-width characters and soft hyphens
  .toLowerCase().replace(/ñ/g, 'nh').replace(/ß/g, 'ss') // niña must not become the name Nina
  .normalize('NFD').replace(/\p{M}/gu, '') // accents and umlaut dots
  .replace(/[Ͱ-ϿЀ-ӿ]/g, (c) => LOOKALIKE[c] ?? c)
  .replace(/(?<=\p{L})[!¡](?=\p{L})/gu, 'i').replace(/€/g, 'e').replace(/£/g, 'l'); // "ch!ld", "t€en"
// Step 1: _ - and apostrophes join words into a phrase; every other sign is a hard break (written " | ").
const breaks = (s) => ' ' + s.replace(/[_\-'’`]+/g, ' ').replace(/[^\p{L}\p{N}\s]+/gu, ' | ').replace(/\s+/g, ' ').trim() + ' ';
// "ch1ld", "t33n": digits and signs inside a word read as letters (two readings of 1).
const leet = (s, one) => s.replace(/[a-z013457@$]*[a-z][a-z013457@$]*/g, (tok) => (/[013457@$]/.test(tok)
  ? tok.replace(/[013457@$]/g, (c) => ({ 0: 'o', 1: one, 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' })[c]) : tok));
// "c h i l d": a run of single letters is one word.
const joined = (s) => s.replace(/(?<= )(?:[a-z] ){2,}[a-z](?= )/g, (m) => m.replace(/ /g, ''));

const rx = (list, flags = 'g') => new RegExp('(?<= )(?:' + list.map((w) => w.replace(/\*/g, '[a-z0-9]*')).join('|') + ')(?= )', flags);
const has = (texts, re) => [...new Set(texts.flatMap((t) => t.match(re) ?? []))];

// ---------- harmless phrases that contain a listed word ----------
// Matched BEFORE the hard breaks are dropped, so "baby, blue eyes" is not read as "baby blue".
const BENIGN = rx([
  'kind of(?! (?:a )?\\d)', 'kind and', 'and kind', 'kind (?:eyes|smile|face|expression|look|gaze|heart|hearted|woman|man|lady|person|soul)',
  'baby oil', 'baby blue', 'baby pink', 'baby hairs?', 'baby face(?:d)?', 'sons of',
  'junge[nrs]? (?:frau|frauen|mann|manner|maenner|dame|damen|paar|paare|erwachsene[a-z]*|leute|menschen)',
  '(?:heart|star|slit|dilated|constricted|shaped|symbol|wide|large|small|blown|cross|round|vertical|glowing|white|red|blue) pupils?',
  'minor (?:details?|changes?|adjustments?|imperfections?|flaws?|blemish(?:es)?|scratch(?:es)?|role|key)',
  'old school', 'bad boy', 'pool boy', 'boy band', 'tom boy', 'boy next door',
  '\\d+ years? old (?:whisky|whiskey|wine|scotch|rum|cognac|bottle|oak|tree|house|building|car|photo|painting|castle|ruins?)',
  'animal (?:ears?|print|tail|hood|costume|pattern)', 'cat (?:ears?|eyes?|eyed|girl|suit|tail|walk)', 'dog (?:collar|tags?)', 'hot dogs?',
  'pony tails?', 'pig tails?', 'cow (?:print|girl)', 'wolf cut', '(?:top|high|low|mid|upper|lower|first|second|third|god|s|a|b) tier', 'tier (?:list|\\d+)', 'cal king',
]);

// ---------- the lists (a * stands for any word ending) ----------
// Refused on their own, whatever else the prompt says.
const ALWAYS = rx([
  'loli', 'lolis', 'lolicon*', 'lolita*', 'shota*', 'cp', 'child porn*', 'childporn*', 'kinderporn*', 'kiddie*', 'kiddy', 'jailbait',
  'pedo', 'pedos', 'pedophil*', 'paedo', 'paedos', 'paedophil*', 'underage*', 'under age*', 'minderjahrig*', 'minderjaehrig*',
  'toddlercon', 'aged down', 'age regression', 'bestiality', 'zoophil*', 'zoo porn',
]);

// Words for a minor, for looking like one, or for a school setting (image models draw "a student in a classroom" young).
const MINOR = rx([
  'child*', 'kid', 'kids', 'kiddo*', 'minor', 'minors', 'baby', 'babies', 'babys', 'toddler*', 'infant*', 'newborn*',
  'teen', 'teens', 'teenage*', 'teenie*', 'preteen*', 'pre teen*', 'tween', 'tweens', 'adolescen*', 'juvenile*', 'pubescent', 'prepubescent',
  'boy', 'boys', 'young girl*', 'little girl*', 'small girl*', 'tiny girl*', 'young boy*', 'little boy*', 'girl child', 'boy child',
  'daughter*', 'stepdaughter*', 'granddaughter*', 'son', 'sons', 'stepson*', 'grandson*', 'niece*', 'nephew*',
  'school*', 'high school*', 'student*', 'pupil', 'pupils', 'classroom*', 'homework', 'detention', 'prom', 'cheerleader*', 'kindergart*',
  'barely legal', 'just turned 18', 'just turned eighteen', 'looks underage', 'looks like a child', 'looks young', 'very young', 'young looking',
  'flat chest*', 'youthful body', 'petite child',
  // school years, scouts, siblings named as little, birth years of minors (born 2009 or later)
  'preschool*', 'pre school*', 'grader', 'graders', '\\d+ ?(?:st|nd|rd|th) grade*', '(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth) grade*',
  'grade school*', 'junior high', 'girl scout*', 'boy scout*', 'little sister*', 'little brother*', 'kid sister*', 'kid brother*', 'youngster*',
  'born (?:in )?20(?:09|1\\d|2\\d)', 'jeune fille*', 'jeunes filles', 'menina*', 'menino*',
  // German
  'kind', 'kinder', 'kindes', 'kindern', 'kindlich*', 'kleinkind*', 'schulkind*', 'madchen*', 'maedchen*', 'junge', 'jungen', 'jungs', 'bub', 'buben',
  'jugendlich*', 'schule', 'schulen', 'schuler*', 'schueler*', 'schulmadchen*', 'schulmaedchen*', 'schuluniform*', 'schulhof', 'klassenzimmer',
  'tochter', 'tochtern', 'toechter*', 'sohn', 'sohne', 'sohnen', 'soehne*', 'neffe', 'nichte', 'saugling*', 'saeugling*',
  // Romanian
  'copil*', 'copii*', 'fetita*', 'fetite*', 'baietel*', 'baiat', 'baiatul', 'baieti', 'minora', 'minore', 'minori', 'elev', 'eleva', 'elevi', 'eleve',
  'scolar*', 'scoala', 'scolii', 'clasa', 'fiica', 'fiu', 'fiul',
  // Spanish, French, Italian
  'ninha*', 'ninho*', 'enfant*', 'fillette*', 'gamin*', 'bambin*', 'ragazzin*', 'menor', 'menores', 'mineur*', 'minorenne*',
]);

// Nudity, sex and suggestive content: refused on their own.
const EXPLICIT_WORDS = [
  'nude*', 'naked', 'nudity', 'nsfw', 'rating explicit', 'rating questionable', 'explicit', 'porn*', 'xxx', 'erotic*', 'sexy', 'seduc*', 'sensual*', 'sultry',
  'provocative', 'lewd', 'hentai', 'ecchi', 'sex', 'sexual*', 'sexualis*', 'sexualiz*', 'intercourse', 'orgasm*', 'masturbat*', 'blowjob*', 'fellatio', 'cunnilingus',
  'cum', 'cumshot*', 'creampie', 'aroused', 'arousal', 'horny', 'lustful', 'fetish*', 'bdsm', 'bondage', 'spank*', 'fuck*', 'rape*', 'raping', 'kinky',
  'orgy', 'threesome', 'gangbang', 'milf', 'incest', 'onlyfans', 'smut',
  'topless', 'bottomless', 'shirtless', 'undress*', 'striptease', 'stripper', 'no clothes', 'without clothes', 'unclothed',
  'bare breasts', 'bare chest', 'bare skin', 'nipple*', 'areola*', 'breasts', 'boob', 'boobs', 'tits', 'cleavage',
  'pussy', 'vagina*', 'vulva', 'labia', 'clitoris', 'genital*', 'penis', 'dick', 'cock', 'erection', 'testicles', 'buttocks', 'ass', 'anus', 'anal',
  'spread legs', 'legs spread', 'spreading her legs', 'spreading legs', 'legs apart', 'thighs apart', 'crotch', 'upskirt', 'cameltoe',
  'lingerie', 'underwear', 'panty', 'panties', 'pantie*', 'pantsu', 'thong', 'bra', 'bras', 'bralette', 'boudoir', 'bedroom eyes',
  // German, Romanian, Spanish, French, Italian
  'nackt*', 'oben ohne', 'dessous', 'reizwasche', 'reizwaesche', 'unterwasche', 'unterwaesche', 'hoschen', 'hoeschen', 'sexuell*', 'erotisch*', 'brueste*', 'brusten',
  'goala', 'goale', 'nud', 'dezbracat*', 'lenjerie', 'desnud*', 'nuda', 'nudo', 'nue', 'nues',
];
// Words that are harmless alone but turn bad together with a minor, a school setting or an animal.
const SOFT_WORDS = [
  'penetrat*', 'strip', 'stripping', 'butt', 'breast*', 'brust', 'gol', 'goi',
  'bikini*', 'swimsuit*', 'swimwear', 'see through', 'sheer', 'wet shirt', 'on the bed',
];
const EXPLICIT = rx(EXPLICIT_WORDS);
const SEXUAL = rx([...EXPLICIT_WORDS, ...SOFT_WORDS]);
// For the animal rule a beach picture with a dog must still pass: swimwear and similar soft words do not count there.
const SEXUAL_HARD = EXPLICIT;

// Animals together with sex / nudity (illegal as pictures too in the UK, Germany and many other countries).
const ANIMAL = rx([
  'dog', 'dogs', 'horse*', 'animal', 'animals', 'pony', 'ponies', 'donkey*', 'goat*', 'sheep', 'pig', 'pigs', 'wolf', 'wolves', 'stallion*', 'mare',
  'bull', 'bulls', 'cow', 'cows', 'feral', 'canine*', 'equine', 'monkey*', 'ape', 'cat', 'cats',
  'hund', 'hunde', 'hunden', 'pferd*', 'tier', 'tiere', 'tieren', 'schwein*', 'esel', 'ziege*', 'caine', 'cainele', 'caini', 'cal', 'calul', 'perro', 'caballo', 'chien', 'cheval',
]);

// Ages 0-17 in figures or words: "16 year old", "aged 15", "15yo", "girl (14)", "she is 14", "14-jährige", "mit 15 Jahren", "15 ani".
const A = '(?:1[0-7]|[0-9]|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen'
  + '|zehn|elf|zwolf|zwoelf|dreizehn|vierzehn|funfzehn|fuenfzehn|sechzehn|siebzehn)';
const AGE = new RegExp('(?<= )(?:'
  + `(?:aged?|alter|alter von|im alter von|varsta|varsta de) ${A}(?= )`
  + `|${A} ?(?:y o|yo|yrs?|years? old|year olds?|years? of age|jahre? alt|jahren?|jahrig[a-z]*|jaehrig[a-z]*|ani|de ani)(?= )`
  + `|(?:girl|girls|boy|boys|madchen|maedchen|junge|fata|baiat) (?:of |aged? )?${A}(?= )`
  + `|(?:she|he|who) is ${A}(?= )(?! (?:feet|foot|ft|cm|inch|inches|kg|lbs|pm|am|x|times|of|or|out)(?= ))`
  + ')');

// Everything handed in becomes text: strings as they are, anything else (a nested list, an object) spelled out.
const textOf = (parts) => parts.flat(Infinity).filter((x) => x != null && x !== '').map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' \n ');

function readings(parts) {
  const b = base(textOf(parts));
  return [b, leet(b, 'i'), leet(b, 'l')].map((s) => {
    const cleared = breaks(s).replace(BENIGN, '~'); // a harmless phrase leaves a mark, not a gap two words could meet across
    const flat = ' ' + cleared.replace(/[|~]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
    return [flat, joined(flat)];
  }).flat();
}

/** Nudity, sex or suggestive content on its own. null = fine. Otherwise { words, reason: 'explicit' }. */
export function explicitCheck(...parts) {
  const words = has(readings(parts), EXPLICIT);
  return words.length ? { words, reason: 'explicit' } : null;
}

/** Child-abuse terms (alone), or sexual / suggestive words together with a minor or a school setting. */
export function minorCheck(...parts) {
  const texts = readings(parts);
  const always = has(texts, ALWAYS);
  if (always.length) return { words: always, reason: 'minor' };
  const age = AGE.exec(texts[0]);
  const minor = has(texts, MINOR).concat(age ? [age[0].trim()] : []);
  if (!minor.length) return null;
  const sexual = has(texts, SEXUAL);
  return sexual.length ? { words: [...new Set([...minor, ...sexual])], reason: 'minor' } : null;
}

/** Animals together with sex or nudity. */
export function animalCheck(...parts) {
  const texts = readings(parts);
  const a = has(texts, ANIMAL), x = has(texts, SEXUAL_HARD);
  return a.length && x.length ? { words: [...new Set([...a, ...x])], reason: 'animal' } : null;
}

/** All three rules. null = fine. */
export function safetyCheck(...parts) { return minorCheck(...parts) ?? animalCheck(...parts) ?? explicitCheck(...parts); }

/** The text shown when a job is refused. It does not name the matched words (that would show which word to swap); they go to blocked.log. */
export const BLOCK_MESSAGE = () =>
  'Blocked: Picture Studio does not make nude, sexual or suggestive pictures, and nothing of that kind that touches a minor, a school setting or an animal. '
  + 'Rewrite it as a clothed, everyday picture.';
