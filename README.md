# BobbinLoom 🧵

A local-first AI-Roleplay Story Engine. Story-first characters with thin runtime state, SillyTavern-compatible lorebooks, OpenAI-compatible providers, and a **Prompt Preset** & Regex Script system.

## Run

- **Windows:** double-click `start.bat` — builds the client bundle, starts the server, and opens the default browser automatically.
- **Linux / macOS / Android (Termux):** `./start.sh` — builds the client bundle, starts the server, and opens the default browser automatically.
- **To pull updates and install dependencies:** `update.bat` / `./update.sh` — runs `git pull --ff-only` and `npm install`.
- **To toggle LAN / network listen mode (`.env`):** `toggle_listen_server.bat` / `./toggle_listen_server.sh` — creates, edits, or removes `.env` (`HOST` and `PORT`, defaulting to `0.0.0.0:8787` on Enter).
- **Dev:** `npm run dev` — API server on port 8787 (see `.env.example`), Vite client on its default port.

## Documentation

Start with [`docs/index.md`](docs/index.md) for the full feature map, [`docs/GLOSSARY.md`](docs/GLOSSARY.md) for canonical terms, and [`docs/ROADMAP.md`](docs/ROADMAP.md) for planned phases. Key references:

- [`docs/playthroughs.md`](docs/playthroughs.md) — playthrough creation (4-step setup), scenario generation, solo scenario cover priority, and `.blplay.zip` archives
- [`docs/scenarios.md`](docs/scenarios.md) — Scenario Library, 4-tab Studio Editor, folded CCv2/CCv3 import/export, live-linked scenarios, and standalone AI tagging & brainstorming
- [`docs/timelines.md`](docs/timelines.md) — branching timelines, Timeline Tree Graph, and timeline family exports
- [`docs/turns-and-chat.md`](docs/turns-and-chat.md) — turn loop, message actions, Display-Only HTML, debug panel, and context meter
- [`docs/chapters-and-memory.md`](docs/chapters-and-memory.md) — chapter save points, Event Log curation, Journal Setup controls, and memory retrieval
- [`docs/character-format.md`](docs/character-format.md) — character sheet, instance, and runtime-state format
- [`docs/character-library.md`](docs/character-library.md) — Booru-style library, tags/taxonomy, CCv2 import, Copy to Scenarios, AI tag suggestion & brainstorming
- [`docs/lorebooks.md`](docs/lorebooks.md) — SillyTavern-compatible World Info lorebooks
- [`docs/prompt-architecture.md`](docs/prompt-architecture.md) & [`docs/prompt-modules.md`](docs/prompt-modules.md) — Prompt Presets, Prompt Entries, Engine Markers, macros, and token budgeting
- [`docs/provider-setup.md`](docs/provider-setup.md) — text/image provider connections, overrides, API keys, and the provider interface surface
- [`docs/image-generation.md`](docs/image-generation.md) — image providers and dialects, the generation pipeline, storage, and preset image-prompt config
- [`docs/settings-and-interface.md`](docs/settings-and-interface.md) — settings tabs, Theme Presets, taxonomy, and responsive layout

### Termux (Android) setup

```sh
pkg install nodejs-lts git
git clone <repo-url> && cd bobbinloom
./start.sh
```

Then open `http://localhost:8787` in your phone's browser. To reach it from another device on the same network, set `HOST=0.0.0.0` in `.env` first, then use `http://<phone-LAN-IP>:8787`.

## License & Credits

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)

[AGPL-3.0](LICENSE) · [Credits](CREDITS.md) — inspired by [SillyTavern](https://github.com/SillyTavern/SillyTavern) and [Marinara Engine](https://github.com/Pasta-Devs/Marinara-Engine).
