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
  (`generation`, `chapter`, `character`, `tag`, `brainstorm`, and `characterConvert`).
  Legacy top-level `generationTextProviderId` and `chapterTextProviderId` fields are migrated
  automatically into `taskProviders` on read. Task slots fall back to the active text
  connection (or the playthrough's pinned Story Model for chapter closes) when unset,
  and an explicit request body override wins over both. A v0/v1 file is migrated on read — the
  original is archived to `.bak`, the old single `activeProviderId` becomes
  `activeTextProviderId`, `activeImageProviderId` starts empty, and every connection is
  stamped `kind: "text"`. An unreadable file is quarantined to `.bak`; a schema-invalid
  one is salvaged (valid connections kept, invalid dropped) with a warning banner in
  Settings.
- **App settings:** `DEFAULT_APP_SETTINGS` (`src/schemas/settingsDefaults.ts`) is the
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
are ordinary registry entries with `kind: "image"` — a name, base URL, API key, model
id, dialect (`openai` / `venice` / `a1111`), and dialect-specific sizing/sampling options
(full wire-field reference in [`image-generation.md`](image-generation.md#the-three-connection-dialects)).
The same **+ Add connection** / **Edit** / **Duplicate** / **Delete** / **Activate** actions
apply as for text connections, and an image connection is never used for a text turn.

Editor controls are **strictly dialect-gated** so no-op fields stay hidden:
- **OpenAI-compatible** shows **Image Size**, **Prompt Writer**, and **Safe Mode** (inside **Additional Options**).
- **Venice** adds **Style Preset** (fetched keyless from `GET <baseUrl>/image/styles`, plus **None** and **Custom…**), **Aspect Ratio**, **Variants**, **Seed**, and **Hide Watermark**.
- **Automatic1111 / Forge** exposes **Steps**, **CFG scale**, **Variants**, **Seed**, **Sampler**, **Scheduler**, **Timeout**, and **Character Regions (Forge Couple)** with a live detection badge (`Forge Couple: Not detected` or `Active · Horizontal/Vertical`).

**Prompt Writer** (which **text** connection writes the image prompt; `null` = active text connection) is edited inside each image connection's editor; **Provider Overrides** shows a read-only summary with a one-click **Edit** jump. **Fetch models** and **Test connection** share one unified probe (`GET <baseUrl>/models?type=image` on OpenAI/Venice, `GET <baseUrl>/sdapi/v1/sd-models` on Automatic1111/Forge).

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
| `generateCharacterSheet` | NPC promotion / sheet drafting |
| `convertCharacterSheet` | CCv2 card → BobbinLoom sheet conversion (`POST /api/characters/:id/convert`) |
| `refineCharacterSheet` | Targeted sheet edits from user feedback |
| `reformatCharacterSheet` | Restructure an existing BL sheet into a newer `CharacterFormat` (`POST /api/characters/:id/reformat`) |
| `suggestCharacterTags` | **AI tag suggestion** in the character library (`POST /api/characters/suggest-tags`) |
| `suggestPlaythroughTags` | **AI story tag suggestion** on playthrough cards and Scene Overview (`POST /api/playthroughs/:id/suggest-tags`) |
| `brainstormCharacter` | **AI brainstorming assistant** for character cards (`POST /api/characters/brainstorm`) |
| `generateNewCharacter` | **New character generation** (Simple Character or Detailed Character) in the Character Manager (`POST /api/playthroughs/:id/characters/generate`) |

Per-workflow connection overrides live in **Settings → Providers → Provider Overrides** (`ProviderOverridesPanel`): **New Story Setup** (`taskProviders.generation`), **Close Chapter & Summary** (`taskProviders.chapter`), **Character Creator & NPCs** (`taskProviders.character`), **AI Brainstorm Assistant** (`taskProviders.brainstorm` — shared by Character and Scenario Brainstorm), **Character Card Conversion** (`taskProviders.characterConvert`), **AI Tagging (Playthroughs, Scenarios & Characters)** (`taskProviders.tag`), and **Memory Embeddings** (`embeddingTextProviderId`, defaulting to **Disabled — Keyword Only**), plus a read-only summary of each image connection's **Image Prompt Writer** with a one-click **Edit** jump to **Image Providers**. Both brainstorm and tag-suggestion routes also accept a per-request `providerId` override before falling back to their configured override slot or the active connection.

Per [ADR-0003](adr/0003-server-owned-settings-task-providers-and-frozen-turn-provider.md), **`TurnProvider` is frozen** — newer single-call AI tasks are implemented as standalone functions over `ResolvedProviderConfig` + `structuredCompletion.ts` / `brainstormRunner.ts` resolved via `ProviderManager.resolveTaskProviderConfig(...)`:
- **Impersonate** (`src/server/provider/impersonate.ts`) — `POST /api/playthroughs/:id/impersonate`
- **Image prompt writing** (`src/server/provider/imagePrompt.ts`)
- **Scenario AI tag suggestion** (`src/server/provider/scenarioTagSuggest.ts`) — `POST /api/scenarios/suggest-tags` (`taskProviders.tag`)
- **Scenario AI brainstorming assistant** (`src/server/provider/scenarioBrainstorm.ts`) — `POST /api/scenarios/brainstorm` (`taskProviders.brainstorm`)

The character and scenario library AI workflows are documented in [`character-library.md`](character-library.md) and [`scenarios.md`](scenarios.md).

Image generation is deliberately **not** part of `TurnProvider`: it uses a separate
`ImageProvider` (`src/server/imageProvider/types.ts`) chosen per image connection, so
adding it never forces a stub into every turn mock (see [`image-generation.md`](image-generation.md)).
Memory embeddings likewise live on a dedicated `EmbeddingProvider` interface (`embedTexts` in
`src/server/provider.ts`, opt-in via the **Memory Embeddings** override in Settings → Providers,
defaulting to **Disabled — Keyword Only**) — matching [ADR-0003](adr/0003-server-owned-settings-task-providers-and-frozen-turn-provider.md).

For New Playthrough scenario opening modes (*Quick start* vs. *Fleshed-out opening*) and cast reuse during seed generation, see [`playthroughs.md`](playthroughs.md#starting-a-new-playthrough).

---

## Current limitations

- main turn responses, Retry, and Head-Turn Swipes stream via SSE (`POST /api/turn/stream`, `POST /api/playthroughs/:id/retry/stream`, with automatic single buffered fallback if a provider rejects streaming); auxiliary AI calls (summarization, character drafting, tagging, brainstorm) run buffered
- chat completions only
- no provider-specific tool calling
- no image inputs (vision input; image *generation* is an output feature — see
  [`image-generation.md`](image-generation.md))
- one global active connection per kind — one text, one image — with per-workflow `taskProviders.*` overrides and optional per-playthrough Story Model (`textProviderId`) & Prompt Preset (`presetId`) pins in **Journal → Setup → Story Model & Preset**
