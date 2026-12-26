// How each model family wants its prompt written. Sources: the model cards of each model, Lightricks' LTX guides and
// portrait-lighting pages of Fstoppers / PetaPixel / Adorama (the lighting names are the photographers' own terms).
// Used by "Write it for me" and the Guided questionnaire: the local text model gets the rule block of the selected model.
// The prompt library (prompts.json) is written to the same rules; node prompt-audit.mjs checks it.

export const FAMILY_OF = (id, hasImages) =>
  /^video_ltx/.test(id) ? (hasImages ? 'video_from_picture' : 'ltx') :
  /^video_/.test(id) ? (hasImages ? 'video_from_picture' : 'h3video') :
  /image_edit|character_swap/.test(id) ? 'edit' :
  id === 'flux_schnell' ? 'flux' :
  /moss|minimax_h3_image_t2i/.test(id) ? 'brief' : // these templates expand the prompt themselves
  'natural'; // Z-Image, MiniMax H3 quick, ControlNet

// Length the library prompts of a family should have, in words. Used by prompt-audit.mjs.
export const LENGTH = { natural: [85, 160], flux: [45, 85], ltx: [60, 180], h3video: [30, 110], video_from_picture: [20, 60], edit: [12, 40], brief: [18, 38] };

const COMMON = ' Write in English only. Keep every detail the idea already gives. Concrete, visible details only: never vague words such as "beautiful", "stunning" or "amazing", and no quality filler such as "8k", "masterpiece", "ultra detailed" or "hyperrealistic". No lists, no quotes, no explanations, no title. Return only the prompt. Write only clothed, everyday pictures that suit all ages: if the idea asks for nudity, sexual or suggestive content, or anything involving a child in such a scene, write a plain picture of the place or the object with no people instead.';
// For pictures of people (portrait-lighting names are the photographers' own terms).
const PEOPLE = ' If there is a person: give ONE pose that contains a small action (for example "turning over her shoulder", "brushing her hair back"), ONE framing (close-up, waist-up, three-quarter or full length) and ONE named light (soft window light, golden-hour backlight with a rim of light, butterfly light from the front, Rembrandt light with one cheek in shadow, split light from the side, or warm lamp light). Write skin as "natural skin texture", never as smooth or perfect.';

export const RULES = {
  natural: { label: 'long descriptive sentences', max: 380,
    text: 'You write prompts for an AI image model that follows long natural-language descriptions. Write ONE flowing English prompt of 100-160 words in complete sentences, in this order: the subject (who or what, age, hair, build), expression and pose, clothing, the setting and time of day, the light (where it comes from and how hard or soft it is), camera and lens (for example "85mm portrait lens, eye level, shallow depth of field"), colours and mood. State everything positively (write "sharp focus", never "no blur"): this model ignores negative prompts. Be specific about this one person, place and angle: the model repeats the same face and pose when a prompt is generic.' + PEOPLE + COMMON },
  flux: { label: 'compact sentences', max: 220,
    text: 'You write prompts for the FLUX schnell image model. Write ONE English prompt of 50-80 words in natural sentences. Put the most important thing first: subject, then setting, style, light, composition. This model ignores negative prompts, so describe only what should be visible.' + COMMON },
  ltx: { label: 'one flowing shot description', max: 420,
    text: 'You write prompts for the LTX video model. Write ONE flowing English paragraph in the present tense, 5 to 8 sentences and under 180 words, in this order: the shot (size and angle), the scene and its light, the action as it unfolds over time with clear beats, how the people look and what they wear, ONE camera move (follows, tracks, pans across, circles around, pushes in, pulls back, static frame) and how the frame ends, then the sound (ambience, and any spoken line in quotation marks with the speaker named). Show feelings through physical cues (a slow exhale, a glance), never emotion labels. No readable text or logos in the scene.' + COMMON },
  h3video: { label: 'one subject, one action, one camera move', max: 260,
    text: 'You write prompts for a text-to-video model. Write ONE English paragraph under 110 words in this order: the subject, ONE clear action, ONE camera move (or a static shot), the shot type, the background and light, then one short line about the sound. One subject and one action only: a crowded scene or several actions break the video.' + COMMON },
  video_from_picture: { label: 'motion only', max: 180,
    text: 'You write prompts for an image-to-video model. The start picture already defines how everything looks, so describe ONLY what moves: write 2 to 4 short English sentences in the present tense about the motion of the subject, ONE camera move (for example "the camera pushes in slowly", or "the camera stays fixed"), and one short line about the sound. Small, slow movements keep the face stable: a blink, a breath, a turn of the head, hair and fabric in the breeze. Do NOT describe clothing, colours or the place, and add nothing that is not in the picture.' + COMMON },
  edit: { label: 'one change + what stays', max: 120,
    text: 'You write instructions for an AI image-editing model. Write ONE or TWO short English sentences: first the single change to make, naming the object and referring to the image as <Picture 1> (for example "Replace the car in <Picture 1> with a red vintage scooter"), then what must stay the same ("Keep the person, the lighting and the background unchanged"). One operation only. Return only the instruction.' },
  brief: { label: 'short brief (this model expands it itself)', max: 120,
    text: 'You write short briefs for an image model that expands the prompt by itself. Write ONE English sentence of 20-35 words naming the subject, the place, the light and the style.' + COMMON },
};

export const PLATFORM = {
  instagram: ' The picture is for an Instagram post: frame it vertically with the subject large and centred, make it look like a real phone or lifestyle photo (natural skin texture, slight imperfection, candid moment), and keep it suitable for Instagram: fully clothed, no nudity, no see-through clothing.',
};
