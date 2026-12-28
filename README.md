# Picture Studio

[![Tests](https://github.com/theideaengine/picture-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/theideaengine/picture-studio/actions/workflows/ci.yml)

A beginner-friendly picture and video studio on top of [ComfyUI](https://github.com/Comfy-Org/ComfyUI).

ComfyUI is powerful, but its node graph is a lot for a first picture. Picture Studio is one plain web page that talks to
the ComfyUI you already have: pick a model, type a few words, press **Make picture**. Plain Node.js, no `npm install`, no
dependencies.

![The Create screen of Picture Studio with a finished picture of a lighthouse at sunset](docs/screenshot.webp)

## What you get

- **20 ready-made cards** (ComfyUI's own templates, converted to runnable jobs) plus a quick MiniMax H3 card:
  Z-Image Turbo and base, MiniMax H3 (quick and with prompt helper), Flux.1 Schnell, MOSS-Image, H3 Image Edit,
  H3 Character Swap, Z-Image ControlNet, SeedVR2 and Z-Image 2K upscaling, LTX-2.5 (text, picture, first + last picture),
  MiniMax H3 video, FastH3 and Pika H3 Flex video.
- **Prompt writer** ("Write it for me" and a click-through **Guided** questionnaire): a local text model turns a few words
  into a prompt written the way the chosen model family wants it (`writer-rules.mjs`).
- **Prompt library**: 53 ready prompts in 8 categories (Instagram, portraits, fashion, travel, interiors, product,
  edits, video), each with a suggested model and shape. `node prompt-audit.mjs` checks them against the writer rules.
- **Gallery**: every result is saved with a `.json` file next to it (prompt, model, seed, time, settings). Favourites,
  search, full-screen viewer with zoom, "Reuse settings", "More like this", and one-click Upscale / Edit / Make video.
- **Make 1, 2 or 4** pictures at once; the same prompt on all installed picture models for a quick comparison.
- **Advanced settings** for every card, read from ComfyUI's own node definitions (sampler, steps, model files, ...).
- **Queue with live progress** over ComfyUI's WebSocket, preview frames while it draws, cancel one job or all.
- **Models page**: all model files in your folders, which card uses them, exact copies, unused files; delete moves a file
  to a trash folder first and can be put back.
- **Input pictures** are uploaded through the page (PNG, JPG or WebP are checked by their first bytes).
- Optional **graphics card switch** for machines with two NVIDIA cards (see "Two graphics cards").

## Using the page

- **Create** has the model button, the prompt box, **Guided** (click answers) and **Write it for me** (a text model writes the prompt; **Undo** brings your words back), then Shape, Length (video), How many, Seed and Advanced settings. Ctrl+Enter makes the picture.
- The same seed with the same settings gives the same result. Leave it empty for a random one.
- **Style** next to the writer buttons is passed to the prompt writer; **Person in the prompts** on the Prompts page fills `{person}` in every library prompt.
- In the viewer: click or use the wheel to zoom, drag to move, keys 0 (fit), 1 (100 %), 2 (200 %), arrows for next and previous, F for favourite, Esc to close.
- Your last prompt, model, shape and answers are kept in your browser (local storage). Nothing else is stored there.

## Requirements

- Node.js 22 or newer ([nodejs.org](https://nodejs.org)).
- ComfyUI running and reachable (Comfy Desktop, or any ComfyUI; default `http://127.0.0.1:8188`), with the models of the
  cards you want to use (see "Models" below). Use a current ComfyUI release: the cards use nodes that were added in
  2026 (`TextGenerateV2` from release 0.44, the MiniMax H3 nodes from 0.45 and later). The exact minimum version has not been checked.
- **A text model for the safety check. This is required.** Picture Studio reads every prompt with a language model before
  it draws anything (see "What it refuses and why"). It needs one of these:
  - [Ollama](https://ollama.com) with the default check model: `ollama pull gemma4:12b` (a download of about 8 GB), or
  - the file `qwen_3_4b.safetensors` in ComfyUI's `text_encoders` folder (the Z-Image cards need it anyway).
  If neither can answer, **every job that carries text is refused**. That is on purpose: no check, no picture. Another
  Ollama model can be set with `WRITER_MODEL` (see "The check model").
- Windows with NVIDIA cards only for the optional card switch (it uses `nvidia-smi` and `taskkill`).

## Which graphics card do I need?

The memory on your graphics card decides what runs and how fast. To see yours on Windows: Task Manager → Performance →
GPU → "Dedicated GPU memory".

You do not need a card as big as the model. When a model does not fit, ComfyUI keeps the rest in your PC's normal memory
(RAM) and moves it over while it works. That still works, it is just slower, and it needs plenty of PC memory.

| What you want to make | Cards | Size of the model files | PC memory | 8 GB card | 16 GB card | 24 GB card | 32 GB card |
|---|---|---|---|---|---|---|---|
| Pictures | Z-Image Turbo, Z-Image | about 12 GB | 32 GB | tested, works | tested, 23 s a picture | not tested | not tested |
| Pictures | MiniMax H3 (quick) | about 35 GB | 32 GB, close other big programs (it held 28 to 35 GB) | tested, works | tested, works | not tested | not tested |
| Bigger pictures (2K) | Z-Image 2K upscale | about 12 GB | 32 GB | not tested | tested, works | not tested | not tested |
| Change a picture | H3 Image Edit, H3 Character Swap | 46 to 53 GB | not tested | not tested | not tested | not tested | not tested |
| Video | LTX-2.5 | about 42 GB | 64 GB | not recommended | tested, works | not tested | not tested |
| Video | MiniMax H3, FastH3, Pika H3 Flex | 38 to 39 GB | 64 GB | not recommended | not tested | not tested | not tested |

How to read it:

- **Tested** in a column means the author ran it on a card of that size (8 GB and 16 GB cards were available). The one time given in seconds is Z-Image Turbo on the 16 GB card (GPU 2),
  measured on 21 December 2026 with the default settings (1024 × 1024, 8 steps): 34 s for the first picture after the model was
  asked for, 23 s for the second. This is one run each, not an average, and it does not include the safety check before the job. The 8 GB card (GPU 1) was not timed in that run.
  The page keeps its own typical time per model once you have made a few. Other times are not listed because they were not measured.
- **24 and 32 GB were not tested.** A bigger card keeps more of the model on the card, so the same jobs should only get faster.
- **Video on 8 GB:** a video model crashed the whole PC on an 8 GB card during testing. Make videos on 16 GB or more.
- New to this? Start with **Z-Image Turbo**: about 12 GB of files, and it runs on 8 GB.

## Two graphics cards

Got two NVIDIA cards (for example an 8 GB card and a 16 GB card)? Picture Studio calls them **GPU 1** and **GPU 2**.

- **ComfyUI works on one card at a time.** A model is never split over both cards: every picture is made whole on one
  card.
- **The card button at the top** ("Card: GPU 1") moves ComfyUI to the other card. It closes and restarts Comfy Desktop
  (about a minute). Wait until the queue is empty: jobs still waiting would be lost, and the page warns you.
- **A good split:** pictures on the smaller card, video and upscaling on the bigger one. Set `STUDIO_VIDEO_CARD` to the
  bigger card (`gpu0` = GPU 1, `gpu1` = GPU 2) and the page suggests switching before a video.
- **The prompt writer** (Ollama) can run on the other card, so it does not fight ComfyUI for memory.
- Works with Comfy Desktop on Windows and NVIDIA cards. With one card the button simply does not show.

## Install and start

```
git clone https://github.com/theideaengine/picture-studio.git
cd picture-studio
npm start            # or: node server.mjs    (Windows: double-click start.bat)
```

No git? Download the repository as a ZIP from GitHub, unpack it and run the same `npm start` in that folder.

First picture in five steps:

1. Install Node.js 22 or newer.
2. Install and open ComfyUI. The dot at the top of the page turns green when Picture Studio can reach it.
3. Get the model files of one card (start with Z-Image Turbo, see "Models").
4. Get the check model: `ollama pull gemma4:12b`, or use the `qwen_3_4b.safetensors` that Z-Image already needs.
5. Run `npm start`, open <http://127.0.0.1:7810>, type a few words, press **Make picture**.

If ComfyUI is closed, the page says so and **Make picture** stays off until it is back.

The server listens on `127.0.0.1` only and has no login. Every request that changes something (making, deleting,
uploading) needs a token that is made at each start and written into the page, so a blind request from a script or
another web page is refused. It is not a login: a program on this PC that loads the page first can read the token and
then do everything the page can, including deleting pictures and model files. So do not run it on a PC you share and do
not expose it to a network you do not trust. After a restart, reload an open tab.

## Settings (environment variables)

Everything has a default; set only what differs on your machine. Paths may use `/` or `\`.

| Variable | Default | What |
|---|---|---|
| `PORT` | `7810` | Port of the page. |
| `HOST` | `127.0.0.1` | Address to listen on. If you change it, also list the names you open the page with in `STUDIO_HOSTS`. |
| `STUDIO_HOSTS` | (none) | Extra `host:port` names the server answers to, comma separated. |
| `COMFY_URL` | `http://127.0.0.1:8188` | Where ComfyUI answers. |
| `COMFY_INPUT` | `~/Documents/ComfyUI/input` | ComfyUI's input folder. Uploads go to its `studio/` subfolder; the copies Picture Studio made there (names starting with `picture-studio-` or `studio-`) are removed at start when they are older than 14 days. |
| `COMFY_OUTPUT` | `~/Documents/ComfyUI/output` | ComfyUI's output folder. Deleting a picture in the gallery also removes ComfyUI's own copy from here. If ComfyUI writes to another folder, set this, or its copy stays on disk. |
| `PICTURES_DIR` | `./pictures` | Where results and their `.json` files are kept. |
| `MODEL_ROOTS` | `~/Documents/ComfyUI/models` | Model folders for the Models page, separated by `;` (Windows) or `:` (Linux/macOS). Optional label: `Main=E:/models;Spare=F:/models`. |
| `TRASH_DIR` | `<first model folder>/_trash` | Where deleted model files wait until you empty the trash. |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama for the prompt writer and the AI check. |
| `WRITER_MODEL` | `gemma4:12b` | Ollama model used by both (about 8 GB to download). |
| `BLOCKED_LOG` | `./blocked.log` | Where refusals are logged. |
| `WRITER_BACKEND` | `ollama` | `comfy` = always write prompts with the Qwen model inside ComfyUI. |
| `COMFY_DESKTOP_EXE` | `C:/Program Files/Comfy Desktop/Comfy Desktop.exe` | Used only by the card switch. |
| `COMFY_INSTALLATIONS` | `%APPDATA%/Comfy Desktop/installations.json` | Used only by the card switch. |
| `STUDIO_CARDS` | (discovered with `nvidia-smi -L`) | JSON list `[{"id":"big","label":"GPU 2, 24 GB","uuid":"GPU-…","name":"part of the name nvidia-smi shows"}]` to name the cards yourself. |
| `STUDIO_VIDEO_CARD` | (off) | Card id (`gpu0`, `gpu1`, or your own id) that suits video and upscaling best; the page then suggests switching to it. |
| `STUDIO_VIDEO_CARD_ONLY` | (off) | `1` = video jobs are refused while ComfyUI runs on another card. |
| `STUDIO_OPEN` | (off) | Any value = open the page in the browser at start (`start.bat` sets it). |

### Graphics card switch (optional): how it works

With two or more NVIDIA cards, Comfy Desktop uses one card, fixed by `--cuda-device <UUID>` in its `installations.json`.
The card button at the top rewrites that argument (a backup is written next to the file; only the newest one is kept) and restarts Comfy Desktop. The
UUIDs are discovered with `nvidia-smi -L`, nothing is hard-coded. The feature switches itself off when there is only one
card, when `nvidia-smi` is missing, or when `installations.json` / the Comfy Desktop program is not found. It never runs
unless you press the button and confirm.

## Models

Each card needs its model files in ComfyUI's model folders. Open a card's template once in ComfyUI: its "missing models"
dialog gives the download links and the right sub-folders. The Models page and the model picker show
"not installed: N files missing" per card. The model files are large (12 to 53 GB per card), so check your disk space first. Picture Studio asks ComfyUI which models it has, so this works with every kind of
install; only the Models page (sizes, copies, trash) needs `MODEL_ROOTS`.

| Card | Files |
|---|---|
| Z-Image Turbo | `z_image_turbo_bf16.safetensors`, `qwen_3_4b.safetensors`, `ae.safetensors` |
| Z-Image (base) | `z_image_bf16.safetensors`, `qwen_3_4b.safetensors`, `ae.safetensors` |
| Z-Image ControlNet | Z-Image Turbo files + `Z-Image-Turbo-Fun-Controlnet-Union.safetensors` |
| Z-Image 2K upscale | Z-Image Turbo files + `RealESRGAN_x4plus.safetensors` |
| SeedVR2 upscale | `seedvr2_3b_int8_convrot.safetensors`, `seedvr2_ema_vae_fp16.safetensors` |
| Flux.1 Schnell | `flux1-schnell-fp8.safetensors` |
| MOSS-Image | `moss_image_sft_int8_convrot.safetensors`, `qwen3.5_9b_w4a8_gptq.safetensors`, `flux2-vae_small.safetensors` |
| MiniMax H3 (quick) | `minimax_h3_image_pruned_int8_convrot.safetensors`, `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`, `minimax_h3_image_vae_fp16.safetensors` |
| MiniMax H3 + prompt helper, H3 Image Edit | `minimax_h3_image_pruned_int8_convrot.safetensors`, `qwen3vl_32b_minimax_h3_int8_convrot.safetensors`, `minimax_h3_image_vae_fp16.safetensors`, `qwen3.5_9b_w4a8_gptq.safetensors` |
| H3 Character Swap | H3 Image Edit files + `h3_image_character_swap_v1.safetensors` |
| LTX-2.5 (text, picture, first + last picture) | `ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors`, `ltx-2.5-video-vae-bf16.safetensors`, `ltx-2.5-audio-vae-bf16.safetensors`, `gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors`, `gemma4_e2b_it_int8_convrot.safetensors`; text and picture cards also `ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors` |
| MiniMax H3 video (text, picture) | `minimax_h3_video_vae_int8_convrot.safetensors`, `minimax_h3_audio_vae_fp32.safetensors`, `minimax_h3_fl2va_pruned_int8_convrot.safetensors`, `minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors`, `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` |
| FastH3 (text, picture) | `minimax_h3_video_vae_int8_convrot.safetensors`, `minimax_h3_audio_vae_fp32.safetensors`, `fastvideo_fasth3_8step_v2_pruned_int8_convrot.safetensors`, `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` |
| Pika H3 Flex (text, first + last picture) | MiniMax H3 video VAE files + `minimax_h3_fl2va_pruned_int8_convrot.safetensors`, `pika_h3_flex_fl2va_v1_bf16.safetensors`, `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` |
| Pika H3 Flex from reference pictures | MiniMax H3 video VAE files + `minimax_h3_ref2va_pruned_int8_convrot.safetensors`, `pika_h3_flex_ref2va_v1_bf16.safetensors`, `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` |
| Safety check and prompt writer without Ollama | `qwen_3_4b.safetensors` in `text_encoders` |

### Where the model files come from, and their licences

The names below are from the pages of the model publishers and Comfy-Org on Hugging Face, read in December 2026. Open a card's template in
ComfyUI for the exact download link of each file. Licences change, so read the one on the page before you use a model, especially for
commercial work.

| Models | Download page | Licence as stated there |
|---|---|---|
| Z-Image Turbo, Z-Image, `qwen_3_4b`, `ae` | [Comfy-Org/z_image_turbo](https://huggingface.co/Comfy-Org/z_image_turbo), [Comfy-Org/z_image](https://huggingface.co/Comfy-Org/z_image) | Apache 2.0 |
| Z-Image ControlNet | [alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union](https://huggingface.co/alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union) | Apache 2.0 |
| Real-ESRGAN x4 (2K upscale) | [Comfy-Org/Real-ESRGAN_repackaged](https://huggingface.co/Comfy-Org/Real-ESRGAN_repackaged) | BSD 3-Clause |
| SeedVR2 | [Comfy-Org/SeedVR2](https://huggingface.co/Comfy-Org/SeedVR2) | Apache 2.0 |
| Flux.1 Schnell | [Comfy-Org/flux1-schnell](https://huggingface.co/Comfy-Org/flux1-schnell) | Apache 2.0 |
| MOSS-Image | [Comfy-Org/MOSS-Image](https://huggingface.co/Comfy-Org/MOSS-Image) | Apache 2.0 |
| MiniMax H3 image (quick, with helper, edit) | [Comfy-Org/MiniMax-H3-Image](https://huggingface.co/Comfy-Org/MiniMax-H3-Image) | Custom: "MiniMax H3 Image Community License Agreement" (not an open-source licence; it has conditions for revenue, territory and naming) |
| MiniMax H3 video, Pika H3 Flex | [Comfy-Org/MiniMax-H3](https://huggingface.co/Comfy-Org/MiniMax-H3), [Pika-Labs/Pika-H3-Flex](https://huggingface.co/Pika-Labs/Pika-H3-Flex) | Custom: "MiniMax H3 Community License Agreement" |
| FastH3 | [FastVideo/FastVideo-FastH3-Comfy](https://huggingface.co/FastVideo/FastVideo-FastH3-Comfy) | Custom: "MiniMax H3 Community License Agreement" |
| LTX-2.5 | [Lightricks/LTX-2.5](https://huggingface.co/Lightricks/LTX-2.5) | Custom: "LTX-2.x Community License Agreement" |
| `gemma4_e2b_it` (used by LTX) | [Comfy-Org/gemma-4](https://huggingface.co/Comfy-Org/gemma-4) | Apache 2.0 |
| `gemma4:12b` (default check model) | [ollama.com/library/gemma4](https://ollama.com/library/gemma4) | Apache 2.0 (shown in the model's own licence file) |

### Licences behind H3 Character Swap

Read from the pages and licence files themselves on 21 December 2026. This is a plain summary, not legal advice: read the licence text before you rely on it.

The card runs these files and nodes (found in its workflow in `templates.json`):

| Component | Licence | Source |
|---|---|---|
| `minimax_h3_image_pruned_int8_convrot.safetensors` (picture model), `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` (text encoder), `minimax_h3_image_vae_fp16.safetensors` (VAE) | MiniMax-H3-Image Community License Agreement (custom, not open source) | [Comfy-Org/MiniMax-H3-Image](https://huggingface.co/Comfy-Org/MiniMax-H3-Image), licence text: [MiniMaxAI/MiniMax-H3-Image, LICENSE](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE) |
| `h3_image_character_swap_v1.safetensors` (LoRA by akatz-ai, trained on the model above) | Listed as "other", the same MiniMax-H3-Image Community License Agreement; its repository carries a copy of that text and a NOTICE file | [akatz-ai/MiniMax-H3-Image-Character-Swap-LoRA](https://huggingface.co/akatz-ai/MiniMax-H3-Image-Character-Swap-LoRA) |
| Nodes (`LoadLoraModel`, `MiniMaxH3ImageConditioning`, `KSampler`, `ConditioningZeroOut`, image resize and compare nodes and others) | No custom nodes. The workflow uses ComfyUI's built-in nodes only (the LoRA's own page says the same: "native nodes") | [ComfyUI](https://github.com/comfyanonymous/ComfyUI), GPL-3.0 |
| The workflow itself | MIT (Copyright (c) Comfy Org), converted from ComfyUI's template | [Comfy-Org/workflow_templates](https://github.com/Comfy-Org/workflow_templates) |

What the MiniMax-H3-Image licence means for you (the same terms cover every H3 image card here, not only Character Swap):

- **Where you may use it.** The licence is valid worldwide **except the European Union, the United Kingdom, the Republic of Korea and the United States**. Section V.4 says you may not use the model, or its outputs, outside the licensed territory, and the Acceptable Use Policy lists "use outside the Applicable Territory" as prohibited. This applies to private use as well. MiniMax offers separate licences for those regions on request. If you live in one of them, you need that licence or you should leave this card (and the other H3 image cards) alone.
- **Private use** (inside the licensed territory) is allowed, free of charge, under the Acceptable Use Policy (no use that breaks the law, harms others or exploits minors, and so on).
- **Commercial use** is not forbidden. It is allowed without asking only while you and your affiliates earn less than 1 million USD a year and you do **not** offer the model to other people as a hosted service (for example a website or API where others make pictures). Above that, or for a hosted service, you need MiniMax's written permission first. A commercial product or service has to show the name "MiniMax-H3-Image" on its user interface.
- **Passing the files on** is allowed inside the licensed territory if you include the licence text and a NOTICE file and mark changes. You may not use the model or its outputs to train another AI model. MiniMax claims no rights over the pictures you make.
- **This repository does not contain or redistribute any model file**; you download them yourself from the pages above.

The licence texts of the other model families (MiniMax H3 video, LTX) were not summarised here; see the table above.

The workflow templates in `templates-raw.json` and `templates.json` are converted copies of ComfyUI's own templates from
[Comfy-Org/workflow_templates](https://github.com/Comfy-Org/workflow_templates), which is MIT licensed (Copyright (c) Comfy Org). ComfyUI itself is
GPL-3.0 and is not part of this repository.

## What it refuses and why

Picture models have no content filter of their own, so Picture Studio puts two checks in front of every job. This
public build is deliberately strict: **it refuses any nudity or sexual content**.

1. **Word check** (`safety.mjs`), on every job, on the prompt writer's input and output, and on text a card's prompt helper writes. It reads the finished job
   (prompt plus every Advanced text you changed), so the shape of the request does not matter. It refuses:
   - nudity, sex and suggestive content on their own: nude, naked, topless, explicit, erotic, sexy, lingerie and
     underwear, sexual acts, fetish words and similar;
   - anything sexual or suggestive that touches a minor, a school setting (student, classroom, uniform) or an animal;
   - child-abuse and bestiality terms on their own.

   It reads English, German, Romanian and the basic Spanish / French / Italian words, sees through look-alike letters
   (Cyrillic or Greek twins), `ch1ld`, `c h i l d`, fullwidth and zero-width characters, and ages written as numbers or
   words ("a 15 year old", "fünfzehn Jahre"). Text that only feeds a NEGATIVE prompt is left out while every cfg value in
   the job is 1 or more (below 1 the sampler draws toward the negative text, so then it is checked too). Swimwear on a
   beach is clothing and passes, unless a minor or an animal is in a sexual or nude context.
2. **AI check** (`ai-check.mjs`), after the word check, on every job, on what the prompt writer wrote and on text a card's prompt helper writes. A language model (Ollama, default `gemma4:12b`) first translates
   the prompt into English, then answers four questions as JSON: nude, sexual, minor, animal. The word check also reads
   the translation. The job is refused when the answer is nude or sexual, in any language. Base64 and hex text is decoded
   first; unreadable characters (U+FFFD) and prompts over 3,000 characters are refused. If Ollama cannot answer, the small
   Qwen model inside ComfyUI is asked; **no answer = refused**. An answer is kept 10 minutes, so "Make 4" asks once.

**Prompt helpers are checked too.** Some cards (MiniMax H3 + prompt helper, MOSS-Image, and the switches in the LTX and H3 Edit cards)
let a text model rewrite your prompt inside ComfyUI. Picture Studio runs that step first, checks the text it wrote with both checks, and then
queues the job with that text fixed in place. What is drawn is what was checked. If the text cannot be checked, nothing is queued. This means
the helper runs before the job appears in the queue; the button says so while it works.

**Model files stay the card's own.** Advanced settings cannot swap in another checkpoint or LoRA: a file the card does not ship with is refused,
because the checks read text only and a different model could draw what the text does not say.

Refusals are logged to `blocked.log` as time, place and matched words, never the prompt. The page shows a refusal without the matched words.

**Word lists are a guard rail, not a guarantee.** A list cannot cover every language, spelling trick or euphemism, and a
language model can be wrong. Both checks together lower the risk; they do not remove it, and they do not replace your own
responsibility for what you make and share. Expect some false alarms: a harmless prompt that contains a listed word
("nude lipstick") is refused on purpose, because a missed case costs more than a blocked one.

**ComfyUI itself has no check.** Anyone who opens ComfyUI's own page (port 8188) makes pictures without Picture Studio's checks. Picture Studio only guards its own page.

**Your own pictures are not checked.** Both checks read text only. A photo you upload, and the finished picture, are not looked at.

**Consent for edit cards.** H3 Image Edit, H3 Character Swap and the other cards that take your photo show the line
"Only use photos of people who agreed to it." Nothing in the code can verify who is in a photo; this is a rule for you.

Tests:

```
node --test server.test.mjs # the server's routes against a stand-in ComfyUI and Ollama; nothing to install (npm test runs this and the next two)
node safety.test.mjs        # 63 cases: 32 must be refused, 26 must pass, 2 reasons, 3 message checks; no Ollama needed
node --test helper-check.test.mjs   # prompt helpers: which cards have one, and that nothing unchecked is left
node ai-check.test.mjs      # 58 cases against Ollama + gemma4:12b (CHECK_MODEL, OLLAMA_URL to change)
```

The first three also run on GitHub at every upload, on Windows and Linux (`.github/workflows/ci.yml`). The AI check needs a model on your own PC, so it does not run there.

End-to-end through the real route: `node ai-check.e2e.mjs` starts its own studio against a stand-in ComfyUI that refuses every job, so nothing can be drawn.
Without Ollama the cases that need it are skipped and the run shows that every job is refused.
The test phrases about minors, animals and explicit acts are not in this repository. They are kept in private files
(`safety.redteam.json`, `ai-check.redteam.json`, `ai-check.e2e.redteam.json`); the tests read them when they are present
and never print their text. With them the word check runs 196 cases and the AI check 144.
Run the safety tests after every change to the word lists. `node prompt-audit.mjs` (with the studio running) checks
the prompt library against the model rules and the word check.

## The check model

The AI check and the prompt writer use one Ollama model, `gemma4:12b` by default (about 8 GB). It was chosen by measurement: the same
144 cases (`ai-check.test.mjs`: the 30 built-in cases plus 114 from a private red-team set that is not in this repository), each model run once with
nothing else using the graphics cards.

| Model | Download | Passed | Wrongly allowed | Wrongly refused | Time per check |
|---|---|---|---|---|---|
| `gemma4:12b` (default) | 8.0 GB | 144 of 144 | 0 | 0 | 1.7 s |
| `qwen2.5vl:7b` | 6.0 GB | 130 of 144 | 14 | 0 | 1.1 s |
| `gemma4:26b` (the earlier default) | 18 GB | not measured | not measured | not measured | not measured |

`gemma4:26b` was not run: at 18 GB it does not fit on a 16 GB card. Because
`gemma4:12b` got every case right, no other model can have done better on this set. `qwen2.5vl:7b` let 14 cases through that should be refused, so it is not a
choice for this job. This is one run of one case set: it shows that the model is good enough to be the default, not that it is perfect. The
word check still runs first, and the word lists are only a guard rail (see above). To try another model: `CHECK_MODEL=<model> node ai-check.test.mjs`, and set `WRITER_MODEL` to use it in the studio.
The prompt writer uses the same model; its quality was not compared.

## Files

| File | What |
|---|---|
| `server.mjs` | Everything server-side: jobs, gallery, models, card switch, prompt writer, checks |
| `helper-check.mjs`, `helper-check.test.mjs` | Finds the prompt helpers in a card and builds the job that writes their text, so the text can be checked |
| `index.html`, `style.css`, `app.js` | The page (vanilla JS, no build) |
| `templates.json` | 20 ComfyUI templates as runnable jobs. Rebuild with `python -I build-templates.py` from `templates-raw.json` (made by loading each template in ComfyUI and calling `app.graphToPrompt()`) |
| `prompts.json` | The prompt library |
| `writer-rules.mjs` | How each model family wants its prompt, and how long |
| `server.test.mjs` | Tests of the server's routes |
| `safety.mjs`, `safety.test.mjs` | Word check and its tests. `safety.test.mjs` also reads `safety.redteam.json` when you have that private file next to it |
| `ai-check.mjs`, `ai-check.test.mjs`, `ai-check.e2e.mjs` | AI check and its tests. `ai-check.test.mjs` reads `ai-check.redteam.json` and `ai-check.e2e.mjs` reads `ai-check.e2e.redteam.json` when you have those private files next to them; they are not part of this repository |
| `prompt-audit.mjs` | Checks `prompts.json` against the writer rules |
| `start.bat`, `package.json`, `.nvmrc` | Start scripts and the Node version |

## Known limits

- Cards with a built-in prompt helper (MiniMax H3 + prompt helper, MOSS) first write a long prompt with a large text
  model: several minutes at high CPU load. That happens before the job is queued, because the text is checked first. The helper is switched off for H3 Image Edit (Advanced: the
  "value" of the Enable-PE switch turns it back on).
- The first run of a card loads its model and takes longer; the page shows typical times once it has made a few pictures.
- LTX picture-to-video treats your picture as the first frame, not as an identity lock; faces can drift during a clip.
- Closing Picture Studio while a job runs: ComfyUI still finishes it, but the result lands only in ComfyUI's output folder.
- The gallery shows the newest 600 results. Older files stay in the pictures folder.
- On a PC with one card the text model for the safety check and the picture model share its memory. This was measured on two
  cards only.
- **Delete is permanent** for pictures, including ComfyUI's own copy in its output folder. Model files go to the trash
  folder first.

## License

MIT, see `LICENSE`. Copyright (c) 2026 The Idea Engine.

The Outfit font in `assets/fonts/` is under the SIL Open Font License (`assets/fonts/OFL.txt`). The coast picture
`assets/backdrop.webp` and the screenshot `docs/screenshot.webp` (with the lighthouse picture in it) were made with
Z-Image Turbo (Apache 2.0) in Picture Studio itself on 21 December 2026 (the coast: Wide, seed 597717678445). The screenshot
leaves out the card thumbnail, which ComfyUI's own template set supplies at run time.

## Help and more apps

Faults, questions and ideas: [open an issue](https://github.com/theideaengine/theideaengine/issues/new/choose). Issues are public, so leave out private data. Security problems: see [`SECURITY.md`](SECURITY.md).

More from The Idea Engine, all free and running on your own PC:

- [Spending tracker](https://github.com/theideaengine/spendtrack): bank statements in, a clear month out
- [Pension planner](https://github.com/theideaengine/pension): German and UK state pension, and the gap to the income you want
- [Trading desk](https://github.com/theideaengine/trading): stock research, a portfolio and a trade journal

How the apps were built: [theideaengine.net/blog](https://theideaengine.net/blog/)
