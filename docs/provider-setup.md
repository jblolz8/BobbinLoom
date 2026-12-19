---
title: Provider connections
section: Providers
order: 110
---

# Provider connections

---

## Overview

BobbinLoom stores **named provider connections** — each connection bundles a
label, base URL, API key, model, and generation parameters (temperature, max tokens,
context window). You can keep many connections configured (e.g. DeepSeek, Kimi, a local
LM Studio/Ollama server) and switch which one is **active** at any time.

- Every connection carries a **`kind`** — `text` or `image` — and each kind has its own
  active slot. The active **text** connection is the one the engine uses for all text
  generation; the active **image** connection is the one that renders pictures.
  Activating a connection fills the slot matching its kind, so a text connection can
  never take the image slot or vice versa. Image connections have their own fields and
  endpoints — see [`image-generation.md`](image-generation.md).
- Fresh installs start with **no connections** — there are no built-in seeds.
  Everything is user-created in Settings → Provider.
- The frontend never sees full API keys. Keys are stored server-side and shown only
  as a masked value (`••••1234`) in the UI.

---

## Where things live

- **Connections + active selection:** `data/providers.json` (created empty on first
  run; gitignored — never commit it). The file is at **`schemaVersion: 2`**: two
  independent active slots (`activeTextProviderId`, `activeImageProviderId`), a
  `kind` (`text` / `image`) on every connection, and a `taskProviders` map
  (`taskProviders.generation` for **New Playthrough** scenario generation,
  `taskProviders.chapter` for **Close Chapter** summaries and openings, plus optional
  overrides for `reformat`, `brainstorm`, and `metaSummary`). Legacy top-level
  `generationTextProviderId` and `chapterTextProviderId` fields are migrated
  automatically into `taskProviders` on read. Task slots fall back to the active text
  connection (or the playthrough's pinned Story Model for chapter closes) when unset,
  and an explicit request body override wins over both. A v0/v1 file is migrated on read — the
  original is archived to `.bak`, the old single `activeProviderId` becomes
  `activeTextProviderId`, `activeImageProviderId` starts empty, and every connection is
  stamped `kind: "text"`. An unreadable file is quarantined to `.bak`; a schema-invalid
  one is salvaged (valid connections kept, invalid dropped) with a warning banner in
  Settings.
- **App settings:** `DEFAULT_APP_SETTINGS` (`src/server/appSettingsStore.ts`) is the
  fresh-install source of truth; the committed `data/settings.json` is only a matching
  template, and user changes (`activePresetId`, `promptConfig`, theme, avatar shape, `tagTaxonomy`)
  are written to the gitignored `data/user-settings.json` and merged over the defaults
  on read. Provider configuration lives in `data/providers.json`; a settings file that
  carries provider fields is ignored.

---

## Getting started

Fresh installs start with an **empty registry** — no connections are pre-seeded.
Open **Settings → Provider** and click **+ Add connection** to create your first
one, then **Activate** it. Until a connection exists, the engine falls back to the
built-in **Mock provider** (no API key, no network).

**New Playthrough** can generate with any text connection, not only the active one. The
setup modal's **Text Provider** field remembers your choice in `taskProviders.generation`,
and generation resolves it as *request → remembered choice → active connection*: an unset
choice, or one whose connection was deleted, lands on the active connection rather than
failing. The choice covers the scenario seed and the opening scene — later turns follow
the playthrough's pinned Story Model (`textProviderId`) if set, or the global active connection.

Every connection — including any you create — can be edited, **duplicated**
(an editable copy with the same base URL, model, and stored API key), or
**deleted** at any time, including the active one (deleting it just drops the app
back to the Mock provider until you add another).

## Adding your own connection

In **Settings → Provider → Add connection**, provide:

- **Name** — a label (e.g. `Local LM Studio`). The connection id is derived from it.
- **Base URL** — e.g. `http://localhost:1234/v1`. A trailing `/v1` is appended
  automatically if missing.
- **API Key** — optional (some local servers need none). Stored encrypted
  server-side and never pre-loaded into the browser when opening Edit. Type a
  new key to replace it, click **Clear stored key** to mark it for removal, or
  click **Show** to reveal the stored key on demand (clicking **Hide**, saving,
  or leaving clears the revealed value immediately). If you edit **Base URL** to
  a different host, re-enter the API key before probing — the server never
  forwards a stored key to a different host.
- **Model** — the model id the server serves. Use **Fetch models** to pull the
  available model list from the server (via `GET <baseUrl>/models`) and pick one
  from the dropdown — it fills the field automatically. The list is also loaded
  automatically when you edit an existing connection or as part of **Test
  connection** (in a single probe). The field stays free-text if you'd rather
  type the id.
- **Text Source** — optional provider profile (`openai_compatible`, OpenRouter, DeepSeek, etc.) that tailors which optional sampling parameters are shown and sent.
- **Temperature / JSON Mode / Context Window / Max Tokens** — core generation defaults always visible, with optional source-filtered sampling controls (`topP`, `topK`, `minP`, `topA`, `frequencyPenalty`, `presencePenalty`, `repetitionPenalty`) folded into a collapsed **Advanced Sampling** section showing live override summary chips.
- **JSON Mode** — controls structured JSON output enforcement (`auto` / `off`). When set to `off`, `assistantPrefill` entries in Prompt Presets are sent as-is without JSON-mode conflict warnings; under `auto`, BobbinLoom requests `response_format: { "type": "json_object" }` and retries once without it if the server rejects that parameter.

Click **Test connection** (inline in **Connection & Endpoint**) to verify reachability + auth and populate the model list in one round-trip without spending a generation turn, or use the inline **Live Response Test** card (`POST /api/settings/providers/test-response`) to run a short live completion probe against the selected model. Expand **Custom test prompt** to adjust the shared global test prompt, or click **Reset test prompt** beside **Test response** to restore the default prompt.

On the **first** connection of a kind, press **Save & Activate** (the first connection auto-activates). When other connections already exist, new connections offer **Save & Activate** and **Save**; editing an **inactive** connection offers **Activate** (when clean) or **Save & Activate** (when edited) alongside **Save**, keeping you in the editor so you can verify the active badge immediately.

You can also **Edit**, **Duplicate** (creates an editable copy with the same base
URL, model, and stored API key), or **Delete** any connection — including the
active one and the last remaining one (deleting just drops the app back to the
Mock provider until you add another).

### Editing safely

The editor holds a **draft** — nothing is written until you press **Save**.

- **Switching tabs, or switching between Text and Image Providers, keeps the
  draft.** Each list keeps its own in-progress form, so moving away and coming
  back does not discard work. The last tab you had open, and the Text/Image/Overrides
  choice, are remembered across reopens within the current session (in client memory,
  not written to disk).
- **Closing Settings, or pressing Cancel, asks first.** When the form differs
  from the saved connection you get *"Discard unsaved changes?"* — **Keep
  editing** returns with the draft intact, **Discard changes** throws it away. A
  form you have not touched closes without asking, and **saving makes the form
  clean again**: closing straight after a Save asks nothing at all.
- **Save is greyed while there is nothing to save.** On an existing connection the
  button stays disabled until a field or key intent actually differs from what is
  stored. Adding a **new** connection is never gated that way — a fresh form has
  nothing to differ from.
- **Delete** uses the same in-app dialog instead of a browser popup.
- **Not protected:** leaving the Home screen, or reloading the page, loses a
  draft. It lives in the open page rather than on disk, so unsaved edits do not
  survive a reload.

### API key storage

Stored API keys are **encrypted at rest** (AES-256-GCM) inside `data/providers.json`,
using a per-machine key in `data/.providers-key` (created on first use, gitignored).
Opening Edit never fetches the plaintext key into the browser — the full key is only
fetched on demand when you explicitly click **Show**, and clicking **Hide**, saving,
or leaving clears it immediately. Probes reuse the stored key server-side only when
targeting the same normalized host; if you edit **Base URL** to a different host,
re-enter the API key explicitly.
If the vault key file is lost or corrupt, stored keys become unreadable — you'll
need to re-enter them (the connections themselves are unaffected).

---

## Image providers

Image generation (see [`image-generation.md`](image-generation.md)) uses its own
**image connections**, configured under **Settings → Provider → Image Providers**. They
are ordinary registry entries with `kind: "image"` — a name, base URL, API key and model
id, plus the image-only fields below. The same **+ Add connection** / **Edit** /
**Duplicate** / **Delete** / **Activate** actions apply as for text connections, and an
image connection is never used for a text turn (the kind filter is mandatory on every
accessor).

| Field | What it does |
|---|---|
| **API Style** | The endpoint dialect. **OpenAI-compatible** (the default) posts to `<baseUrl>/images/generations`; **Venice** posts to `<baseUrl>/image/generate`; **Automatic1111 / Forge (local)** posts to `<baseUrl>/sdapi/v1/txt2img`, the WebUI's own API — which must be started with `--api`. Venice sends negative prompts, seeds, variants and style presets; OpenAI-compatible sends none of them; Automatic1111 sends negative prompts, seeds, variants, steps/CFG/sampler/scheduler and a per-request checkpoint. |
| **Image Size** | `auto`, `1024x1024`, `1536x1024`, `1024x1536`, `1024x1792`, `1792x1024`, or a value you type. `auto` lets the provider choose. |
| **Aspect Ratio** | Used **instead of** Image Size for models that reject `width`/`height` (the Venice qwen-image family). Leave empty to send the size. |
| **Style Preset** | Venice only. Sent as `style_preset`. A select of the provider's own values (see **Style list** below) plus **None** (= send nothing) and a **Custom…** escape hatch. Values are **case-sensitive and title-cased** upstream — `anime` is rejected with a 400 — and a saved value the provider does not list is flagged in the editor. |
| **Variants** | 1–4. Every rendered variant is kept on the message. |
| **Hide Watermark** | Venice only. Requests results without the Venice watermark. |
| **Safe Mode** | Ask the provider to blur adult content. Off by default; leave it off for this project. |
| **Steps** | Automatic1111 only. 1–150, sent as `steps`. **Empty sends nothing**, so the WebUI's own default applies. |
| **CFG scale** | Automatic1111 only. 0–30, sent as `cfg_scale`. Empty sends nothing. |
| **Sampler** | Automatic1111 only. Sent as `sampler_name`. Free text, with the names the WebUI itself listed offered as suggestions — a fork's own names may be typed. |
| **Scheduler** | Automatic1111 only. Sent as `scheduler`. Free text, same rule as Sampler. |
| **Timeout (seconds)** | Automatic1111 only. How long one image may take, stored in milliseconds. Empty uses the dialect default — **10 minutes** — because a local render easily outlasts the global 180 s. |
| **Prompt writer** | Which **text** connection writes the image prompt. Defaults to the current active text provider (stored as `null`); a dangling id also falls back to the active text provider. A prompt writer is required — with no text connection at all, image generation answers 400. |

Image controls are **strictly dialect-gated** so the editor never shows no-op fields:
- **OpenAI-compatible** hides **Aspect Ratio**, **Variants**, **Seed**, **Style Preset**, **Hide Watermark**, and A1111 sampling/region controls (showing **Image Size**, **Prompt Writer**, and **Safe Mode** inside **Additional Options**).
- **Venice** shows **Style Preset** and **Aspect Ratio** alongside **Image Size** and **Prompt Writer**, with **Variants**, **Seed**, **Hide Watermark**, and **Safe Mode** inside a collapsible **Additional Options** section.
- **Automatic1111 / Forge** hides **Aspect Ratio**, **Style Preset**, **Hide Watermark**, and **Safe Mode**, shows **Steps** and **CFG scale** in **Canvas & Prompting**, folds **Variants**, **Seed**, **Sampler**, **Scheduler**, and **Timeout** into **Additional Options**, and places **Character Regions (Forge Couple)** inside its own collapsed section with a neutral detection badge (`Forge Couple: Not detected` or `Active · Horizontal/Vertical`).

**Prompt Writer** is owned and edited in one place — inside each image connection's editor under **Image Providers**. The **Provider Overrides** tab shows a read-only summary of each image connection's effective prompt writer with a one-click **Edit** button that jumps straight to that image connection.

**Model listing & Test connection.** Both **Fetch models** and **Test connection** use
one unified models probe (`GET <baseUrl>/models?type=image` on OpenAI/Venice image
connections, `GET <baseUrl>/sdapi/v1/sd-models` on Automatic1111/Forge) so reachability,
authentication, and the image checkpoint list are verified in a single round-trip.

**Style list.** On a Venice connection the **Style Preset** field is a select populated
from `GET <baseUrl>/image/styles`. That endpoint is **keyless** — BobbinLoom's
`POST /api/settings/providers/image-styles` sends the Authorization header only when a key
is available — so the list loads when the connection is opened, before anything is saved
(the store's key is used when there is one). **Fetch styles** re-runs it manually.

The values are the provider's own, in the provider's order, and they are **case-sensitive
and title-cased** (`Anime`, not `anime`). **None** sends no `style_preset` at all (an empty
value is omitted from the request body, never sent as `""`), and **Custom…** opens a free-text
field for an endpoint that does not implement the listing. A connection
whose stored value is not in the fetched list is warned about in the editor, because that
value is a 400 waiting to happen — and by then the text call that wrote the prompt has
already run.

### Local AUTOMATIC1111 / Forge

A locally hosted AUTOMATIC1111 (or Forge) WebUI can render BobbinLoom's prompts over the
WebUI's **own** `/sdapi/v1/*` API. It is a different dialect from the other two — its base URL
is the **WebUI root**, not an OpenAI-style `/v1` — and it is the only dialect that reports live
progress and can actually interrupt a render.

**Start the WebUI with `--api`. It is mandatory.** Without that flag every `/sdapi/v1/*` route
answers **404**, which looks like a wrong URL rather than a missing flag — so BobbinLoom names
the cause in its own error text:

```
A1111 image provider error 404: <body> — the WebUI must be started with --api — without it every /sdapi/v1/* route answers 404
```

The same hint comes back from **Fetch models** and **Test connection**, which both probe
`GET /sdapi/v1/sd-models`.

```sh
# Linux / macOS
./webui.sh --api

# Windows — add --api to COMMANDLINE_ARGS in webui-user.bat
set COMMANDLINE_ARGS=--api
```

**`--listen` when BobbinLoom runs on another machine.** The WebUI binds `127.0.0.1` by
default, so only a BobbinLoom on the same host can reach it. Add `--listen` (plus `--port` if
you moved it) and enter that machine's address as the base URL. A same-machine install needs
neither flag.

**Auth is optional, and the key field carries both kinds.**

| WebUI flag | What to enter in **API Key** | What is sent |
|---|---|---|
| *(none — the default)* | leave blank | no `Authorization` header |
| `--api-auth user:pass` | `user:pass` — **with the colon** | `Authorization: Basic <base64>` |
| `--api-key <token>` (newer builds, Forge) | the token alone — **no colon** | `Authorization: Bearer <token>` |

The colon is the whole rule: an a1111 key containing a `:` is sent as HTTP Basic, anything
else as Bearer, because `user:pass` cannot be mistaken for a token and a token never contains
one. The models probe uses the same rule as the adapter, so testing and rendering can never
disagree about how a key is presented.

**No CORS configuration is needed.** BobbinLoom calls the WebUI from its **own server
process**, not from the browser, so the WebUI never sees a cross-origin request and its
`--cors-allow-origins` flag is irrelevant to this integration.

**The settings to enter** (Settings → Provider → Image Providers → Add connection):

| Field | Value |
|---|---|
| Name | anything, e.g. `Local A1111` |
| API Style | **Automatic1111 / Forge (local)** |
| Base URL | `http://127.0.0.1:7860` — the WebUI **root**, with **no `/v1`** (a `/v1` suffix turns every path into `/v1/sdapi/v1/…`, which 404s) |
| API Key | blank for a default local install |
| Checkpoint | **Fetch models** lists what `GET /sdapi/v1/sd-models` returns, in the WebUI's own order (recently used first). Leaving it **empty is fine** — the checkpoint is then not overridden at all and the WebUI renders with whatever it already has loaded (a text connection, by contrast, still requires a model) |
| Image Size | `auto` sends no size, so the WebUI's own canvas applies; anything else is parsed into `width`/`height` |
| Steps / CFG scale / Sampler / Scheduler | all optional — **an empty field is not sent at all**, so the WebUI's own tuning applies. Sampler and Scheduler are pickers: their options are the names the WebUI reports from `/sdapi/v1/samplers` and `/sdapi/v1/schedulers`, with a *WebUI default* choice that sends nothing. A build that lists neither falls back to a free-text field |
| Seed | blank = random (sent as `-1`). **`0` is a real seed here**, unlike Venice |
| Variants | batch size, 1–4: one request renders the whole batch |
| Timeout (seconds) | blank = **600 s (10 min)** for this dialect — the global 180 s would cut a healthy local render off mid-sampler |

**Test connection** runs the same `/sdapi/v1/sd-models` probe, so a missing `--api`, a wrong
port or a bad key surfaces there before anything is generated.

**The WebUI keeps its own copy of every image.** BobbinLoom stores the bytes it receives,
content-addressed, under `data/playthroughs/<id>/images/` (with legacy read fallback to `data/images/`) — and it deliberately does **not** send
`do_not_save_samples`, so one render leaves a file in both BobbinLoom's playthrough folder and the WebUI's own
output folder. Removing an image from a message (or the orphan sweep) only ever touches
BobbinLoom's copy; delete freely on either side.

**Local model notes** (general SD advice, not BobbinLoom behaviour): Pony-derived checkpoints
(AutismMix and friends) expect their score tags (`score_9, score_8_up, score_7_up`) in the
prompt. v-prediction checkpoints (e.g. NoobAI-XL vPred) generally render better with CFG
**4–6** and an Euler-family sampler.

Image connections store every shared field (name, base URL, model, temperature, max
tokens, context window) plus the ones above; the image-only fields are simply absent on
text rows.

### Forge Couple (per-character regions)

**Optional — BobbinLoom renders without it.** [Forge Couple](https://github.com/Haoming02/sd-forge-couple)
is a WebUI extension that conditions each part of the canvas on its own line of the
prompt. That is what stops a two-character scene from mixing the two people's hair, eye
colour and clothing. BobbinLoom's image instruction already groups the characters for it
(see [`image-generation.md`](image-generation.md) → *Multi-character regions*); the
extension is what turns those groups into regions on the wire. **It is not a BobbinLoom
setting** — install it in the WebUI, or not at all.

**Install it** (WebUI side only):

1. Open the WebUI's **Extensions** tab → **Install from URL**.
2. Paste `https://github.com/Haoming02/sd-forge-couple` into *URL for extension's git
   repository* and click **Install**.
3. Go to the **Installed** tab and click **Apply and restart UI** — a plain **Reload UI**
   does not pick up a brand-new extension. Restarting the WebUI process works too, and so
   does `git clone` into its `extensions/` folder.
4. Nothing to configure. BobbinLoom finds the extension by itself through
   `GET /sdapi/v1/script-info`; the extension's own accordion in `txt2img` can stay
   untouched, because the request carries its settings explicitly.

**Regions engage only when the WebUI reports the extension.** On every render the adapter
checks `GET /sdapi/v1/script-info` first. The image connection's **Regions** switch is on by
default, but that switch alone engages nothing: without a listing, the request goes out with
the same fields as any other render — no error, no failed or slower generation — and a
one-character scene takes that path even with the extension installed. The check is cached per
base URL for **~5 minutes**, so a freshly installed extension can take that long to be
noticed; restarting BobbinLoom's server makes it immediate.

**Builds it is known to target.** The extension's own README covers the Forge WebUI (Forge
Classic / Forge Neo) and SD1/SDXL checkpoints. If a given build cannot load it, nothing
breaks: the payload is only ever sent when `/sdapi/v1/script-info` actually lists it, so
the failure mode is *no regions*, never a failed render (an `alwayson_scripts` key the
WebUI does not know is an HTTP **422**). See
[`image-generation.md`](image-generation.md) → *Multi-character regions* for what engages
regions, the Horizontal/Vertical direction and the background line.

---

## Environment variables (optional)

```env
BOBBINLOOM_MAX_RETRIES=1
BOBBINLOOM_TIMEOUT_MS=120000
BOBBINLOOM_IMAGE_MAX_RETRIES=1
BOBBINLOOM_IMAGE_TIMEOUT_MS=180000
```

`BOBBINLOOM_MAX_RETRIES` and `BOBBINLOOM_TIMEOUT_MS` tune request behaviour for every
**text** connection — including the image-prompt side call, which is a text call.
`BOBBINLOOM_IMAGE_MAX_RETRIES` (default 1) and `BOBBINLOOM_IMAGE_TIMEOUT_MS` (default
180000) tune the **image** render calls only, which get their own budget because a local
diffusion queue or an image lane routinely blows past the 120 s text default. The image timeout default is **dialect-aware**: 180000 ms normally, **600000 ms (10 minutes) for an `Automatic1111 / Forge` connection**, whose editor also carries a per-connection **Timeout** field. Precedence is connection → env var → dialect default.

The environment variables are the only configuration outside the app. Everything else —
base URL, model, API key, parameters — lives in the connection itself.

---

## Output contract

The provider asks the model to return JSON:

```json
{
  "narrative": "Story text shown to the user.",
  "choices": ["Optional choice"],
  "statePatch": {
    "worldStateAdd": [],
    "playerFlagsAdd": [],
    "inventoryAdd": []
  }
}
```

The engine validates `statePatch` resiliently: valid operations are applied field-by-field, so a formatting flaw in one field (such as an uncataloged item) does not discard valid world states, conditions, flags, or timeline events. If the provider returns completely invalid JSON, BobbinLoom falls back to showing the raw text as narrative and ignores the state patch for that turn.

---

## Provider interface surface

Beyond turn generation, the active provider implements a **broader interface**
(`src/server/provider.ts`, `TurnProvider`). All of these are routed through the
active connection (or the built-in Mock provider, which throws "not available"
for the AI-only ones) — with one exception: generating a **new playthrough** uses the
connection chosen in its setup modal, so `generateScenarioSeed` and that playthrough's
opening `generateTurn` run on the Text Provider field's choice (see
[Starting a new playthrough](playthroughs.md)):

| Method | Used by |
|---|---|
| `generateTurn` | Main turn generation (state patch + narrative) |
| `generateScenarioSeed` | Scenario generation (setup "Generate Scenario") |
| `summarizeChapter` | Chapter summarization |
| `compactStorySoFar` | Story-so-far compaction (rolling meta-summary) |
| `embedTexts` | Memory event embeddings & Journal Backfill (opt-in via the **Memory Embeddings** override in Settings → Providers; defaults to **Disabled — Keyword Only**) |
| `generateCharacterSheet` | NPC promotion / sheet drafting |
| `convertCharacterSheet` | CCv2 card → BobbinLoom sheet conversion (`POST /api/characters/:id/convert`) |
| `refineCharacterSheet` | Targeted sheet edits from user feedback |
| `reformatCharacterSheet` | Restructure an existing BL sheet into a newer `CharacterFormat` (`POST /api/characters/:id/reformat`) |
| `suggestCharacterTags` | **AI tag suggestion** in the character library (`POST /api/characters/suggest-tags`) |
| `suggestPlaythroughTags` | **AI story tag suggestion** on playthrough cards and Scene Overview (`POST /api/playthroughs/:id/suggest-tags`) |
| `brainstormCharacter` | **AI brainstorming assistant** for character cards (`POST /api/characters/brainstorm`) |
| `generateNewCharacter` | **New character generation** (Simple Character or Detailed Character) in the Character Manager (`POST /api/playthroughs/:id/characters/generate`) |

Per-workflow connection overrides live in **Settings → Providers → Provider Overrides** (`ProviderOverridesPanel`): **New Story Setup** (`taskProviders.generation`), **Close Chapter & Summary** (`taskProviders.chapter`), **Character Creator & NPCs** (`taskProviders.character`), **AI Brainstorm Assistant** (`taskProviders.brainstorm`), **Character Card Conversion** (`taskProviders.characterConvert`), **AI Tagging (Playthroughs & Characters)** (`taskProviders.tag`), and **Memory Embeddings** (`embeddingTextProviderId`, defaulting to **Disabled — Keyword Only**), plus a read-only summary of each image connection's **Image Prompt Writer** with a one-click **Edit** jump to **Image Providers**. Both brainstorm and tag-suggestion routes also accept a per-request `providerId` override before falling back to their configured override slot or the active connection.

The two library features (tag suggestion and brainstorming) are documented in
`character-library.md`.

Image generation is deliberately **not** part of this interface: it is a separate
`ImageProvider` (`src/server/imageProvider/types.ts`) chosen per image connection, so
adding it never forces a stub into every turn mock. See
[`image-generation.md`](image-generation.md).

### Scenario opening modes

"Generate New Scenario" offers two opening modes (Setup form):

- **Quick start** — one model call: the scenario seed is created and the seed's
  `openingText` becomes the single first message. Faster/cheaper, less fleshed out.
- **Fleshed-out opening** (default) — two calls: the scenario is generated, then a
  setting-aware opening turn (`buildOpeningPrompt(setting, seed)` + `executeTurn`)
  writes a richer first scene. Both modes produce exactly **one** first message.

Whichever connection the setup modal's **Text Provider** field names makes **both** calls —
the seed and, in fleshed-out mode, the opening turn — so a story's world and its first scene
can never come from different models. Turns after the opening follow the playthrough's
pinned **Story Model** (`textProviderId`) when set, or the global active connection.

When a cast is selected, the seed generation receives the chosen characters
(`preferences.cast`) so it doesn't invent a conflicting lead, and the selected
library card is reused as the lead rather than cloned.

---

## Current limitations

- main turn responses, Retry, and Head-Turn Swipes stream via SSE (`POST /api/turn/stream`, `POST /api/playthroughs/:id/retry/stream`, with automatic single buffered fallback if a provider rejects streaming); auxiliary AI calls (summarization, character drafting, tagging, brainstorm) run buffered
- chat completions only
- no provider-specific tool calling
- no image inputs (vision input; image *generation* is an output feature — see
  [`image-generation.md`](image-generation.md))
- one global active connection per kind — one text, one image — with per-workflow `taskProviders.*` overrides and optional per-playthrough Story Model (`textProviderId`) & Prompt Preset (`presetId`) pins in **Journal → Story Model & Preset**
