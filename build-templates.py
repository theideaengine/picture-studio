"""Build templates.json for the picture page from templates-raw.json.

templates-raw.json = ComfyUI's own templates converted to runnable jobs by the ComfyUI page itself
(app.loadGraphData + app.graphToPrompt). This file says, per template, which settings the
picture page shows. Run: python -I build-templates.py   (writes templates.json next to it)
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
raw = json.load(open(os.path.join(HERE, 'templates-raw.json'), encoding='utf-8'))

# key: (group, short title, kind, prompt [node, input], images [(label, node)], duration [node, input], seeds [[node, input]], note)
T = {
  'image_z_image_turbo':       ('Pictures', 'Z-Image Turbo', 'image', ['57:27', 'text'], [], None, [['57:3', 'seed']], 'Fast, runs on 8 GB.'),
  'image_z_image':             ('Pictures', 'Z-Image (base)', 'image', ['76:67', 'text'], [], None, [['76:69', 'seed']], 'Slower than Turbo, more variety.'),
  'image_minimax_h3_image_t2i':('Pictures', 'MiniMax H3 + prompt helper', 'image', ['23:24', 'value'], [], None, [['23:7', 'seed']], 'A helper AI first expands your prompt, then H3 draws it. Slower.'),
  'flux_schnell':              ('Pictures', 'Flux.1 Schnell', 'image', ['6', 'text'], [], None, [['31', 'seed']], 'Older, quick, good at text on objects.'),
  'image_moss_image_t2i':      ('Pictures', 'MOSS-Image', 'image', ['18:17', 'value'], [], None, [['18:7', 'seed']], 'Fashion / editorial look; rewrites your prompt first.'),
  'image_minimax_h3_image_edit': ('Edit a picture', 'H3 Image Edit', 'image', ['43', 'value'], [('Picture to edit', '45')], None, [['38', 'seed']], 'Say what to change in <Picture 1>.'),
  'image_minimax_h3_image_character_swap': ('Edit a picture', 'H3 Character Swap', 'image', ['43', 'value'], [('Picture (scene)', '45'), ('Person to put in', '64')], None, [['38', 'seed']], 'Puts the person from picture 2 into picture 1.'),
  'image_z_image_turbo_fun_union_controlnet': ('Edit a picture', 'Z-Image ControlNet (keep the pose/layout)', 'image', ['70:45', 'text'], [('Layout / pose picture', '58')], None, [['70:44', 'seed']], 'New picture that keeps the shape of yours.'),
  'utility_seedvr2_3b_int8_upscale_image': ('Upscale', 'SeedVR2 upscale', 'image', None, [('Picture to upscale', '1')], None, [['66:54', 'seed']], 'Sharper, bigger picture.'),
  'utility_z_image_turbo_2k_upscaler.app': ('Upscale', 'Z-Image 2K upscale', 'image', None, [('Picture to upscale', '77')], None, [['87:69', 'seed']], 'Redraws your picture at 2K.'),
  'video_ltx2_5_t2v':          ('Video', 'LTX-2.5 text to video (with sound)', 'video', ['405:376', 'value'], [], ['405:362', 'value'], [['405:339', 'noise_seed']], 'Video + sound from text.'),
  'video_ltx2_5_i2v':          ('Video', 'LTX-2.5 picture to video', 'video', ['398:376', 'value'], [('Start picture', '395')], ['398:362', 'value'], [['398:339', 'noise_seed']], 'Animates your picture.'),
  'video_ltx2_5_flf2v':        ('Video', 'LTX-2.5 first + last picture', 'video', ['251:252', 'value'], [('First picture', '31'), ('Last picture', '39')], ['251:198', 'value'], [['251:196', 'noise_seed']], 'Moves from one picture to the other.'),
  'video_minimax_h3_t2v':      ('Video', 'MiniMax H3 text to video', 'video', ['140:131', 'prompt'], [], ['140:133', 'value'], [['140:129', 'noise_seed']], 'Video from text.'),
  'video_minimax_h3_i2v':      ('Video', 'MiniMax H3 picture to video', 'video', ['105:104', 'prompt'], [('Start picture', '114')], ['105:111', 'value'], [['105:15', 'noise_seed']], 'Refer to your picture as <Picture 1>.'),
  'video_fastvideo_fasth3_t2v':('Video', 'FastH3 text to video (drafts)', 'video', ['105:104', 'prompt'], [], ['105:111', 'value'], [['105:15', 'noise_seed']], 'Quicker H3 for drafts.'),
  'video_fastvideo_fasth3_i2v':('Video', 'FastH3 picture to video (drafts)', 'video', ['105:104', 'prompt'], [('Start picture', '136')], ['105:111', 'value'], [['105:15', 'noise_seed']], 'Quicker H3 for drafts.'),
  'video_pika_h3_flex_t2v':    ('Video', 'Pika H3 Flex text to video', 'video', ['140:131', 'prompt'], [], ['140:133', 'value'], [['140:129', 'noise_seed']], 'Stylised / animated looks.'),
  'video_pika_h3_flex_fl2va':  ('Video', 'Pika H3 Flex first + last picture', 'video', ['140:131', 'prompt'], [('First picture', '148'), ('Last picture', '147')], ['140:133', 'value'], [['140:129', 'noise_seed']], 'First picture = <Picture 1>, last = <Picture 2>.'),
  'video_pika_h3_flex_ref2va': ('Video', 'Pika H3 Flex from reference pictures', 'video', ['138', 'value'], [('Reference 1', '149'), ('Reference 2', '150')], ['132', 'value'], [['129', 'noise_seed']], 'Puts subjects from your pictures into one video.'),
}

out = []
for key, (group, title, kind, prompt, images, duration, seeds, note) in T.items():
    t = raw[key]
    wf = t['prompt']
    for n in wf.values():  # _meta is only for the ComfyUI page
        n.pop('_meta', None)
    def get(ref):
        return wf[ref[0]]['inputs'][ref[1]]
    for ref in ([prompt] if prompt else []) + ([duration] if duration else []) + seeds:
        get(ref)  # fails loudly if a node id is wrong
    for _, nid in images:
        assert wf[nid]['class_type'] == 'LoadImage', (key, nid)
    shape = [nid for nid, n in wf.items() if n['class_type'] == 'ResolutionSelector'] + \
            [nid for nid, n in wf.items() if n['class_type'] in ('EmptySD3LatentImage', 'EmptyFlux2LatentImage')
             and not isinstance(n['inputs'].get('width'), list)]
    out.append({
        'id': key, 'group': group, 'title': title, 'kind': kind, 'note': note,
        'thumb': t.get('thumb'), 'example': get(prompt) if prompt else '',
        'prompt': prompt, 'images': [{'label': l, 'node': n} for l, n in images],
        'duration': duration, 'durationDefault': get(duration) if duration else None,
        'seeds': seeds, 'shape': shape if kind == 'image' and not images else [],
        'workflow': wf,
    })

tmp = os.path.join(HERE, 'templates.json.tmp')
with open(tmp, 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False)
os.replace(tmp, os.path.join(HERE, 'templates.json'))
sys.stdout.reconfigure(encoding='utf-8')
for t in out:
    print(f"{t['group']:15} {t['title']:42} images={len(t['images'])} duration={t['durationDefault']} shape={t['shape']}")
