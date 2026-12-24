import "dotenv/config";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadAppSettings } from "./appSettingsStore";
import { migrateLegacySettingsTaskOverrides } from "./migrateLegacyTaskOverrides";
import { cleanupStaleTmp } from "./persistence";
import { injectThemeFirstPaint } from "./themeFirstPaint";
import {
  dataDir as defaultPlaythroughsDir,
  settingsDir as defaultSettingsDir,
} from "./routes/helpers";
import { CHARACTERS_DIR } from "./stores/characters";
import { LOREBOOKS_DIR } from "./stores/lorebooks";
import { PERSONAS_DIR } from "./stores/personas";
import { SCENARIOS_DIR } from "./stores/scenarios";
import { ProviderManager } from "./providerManager";

import { characterRoutes } from "./routes/characters";
import { docsRoutes } from "./routes/docs";
import { imageRoutes } from "./routes/images";
import { lorebookRoutes } from "./routes/lorebooks";
import { memoryEventRoutes } from "./routes/memoryEvents";
import { personaRoutes } from "./routes/personas";
import { playthroughArchiveRoutes } from "./routes/playthroughArchive";
import { playthroughRoutes } from "./routes/playthroughs";
import { presetRoutes } from "./routes/presets";
import { promptConfigRoutes } from "./routes/promptConfig";
import { providerRoutes } from "./routes/providers";
import { scenarioRoutes } from "./routes/scenarios";
import { settingsRoutes } from "./routes/settings";
import { turnRoutes } from "./routes/turns";

export type BuildAppOptions = {
  logger?: boolean;
  serveStatic?: boolean;
  dataDir?: string;
  imagesDir?: string;
  settingsDir?: string;
  charactersDir?: string;
  scenariosDir?: string;
  personasDir?: string;
  lorebooksDir?: string;
  providerManager?: ProviderManager;
};

export async function buildApp(
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? true });
  const effectiveSettingsDir = options.settingsDir ?? defaultSettingsDir;
  // Fold legacy user-settings.json task provider pointers into providers.json (ADR-0003).
  migrateLegacySettingsTaskOverrides(effectiveSettingsDir);
  const effectiveProviderManager =
    options.providerManager ??
    (options.scenariosDir
      ? new ProviderManager(
          effectiveSettingsDir,
          process.env,
          fetch,
          options.scenariosDir,
        )
      : undefined);

  app.get("/api/health", async () => ({ ok: true, name: "bobbinloom" }));

  await app.register(cors, { origin: true });

  // Register domain route plugins
  await app.register(presetRoutes, {
    ...(options.settingsDir ? { settingsDir: options.settingsDir } : {}),
  });
  await app.register(promptConfigRoutes, {
    ...(options.settingsDir ? { settingsDir: options.settingsDir } : {}),
  });
  await app.register(personaRoutes, {
    ...(options.personasDir ? { personasDir: options.personasDir } : {}),
  });
  await app.register(characterRoutes, {
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    ...(options.imagesDir ? { imagesDir: options.imagesDir } : {}),
    ...(options.charactersDir ? { charactersDir: options.charactersDir } : {}),
    ...(options.scenariosDir ? { scenariosDir: options.scenariosDir } : {}),
    ...(options.lorebooksDir ? { lorebooksDir: options.lorebooksDir } : {}),
    ...(options.settingsDir ? { settingsDir: options.settingsDir } : {}),
    ...(effectiveProviderManager
      ? { providerManager: effectiveProviderManager }
      : {}),
  });
  await app.register(scenarioRoutes, {
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    ...(options.scenariosDir ? { scenariosDir: options.scenariosDir } : {}),
    ...(options.lorebooksDir ? { lorebooksDir: options.lorebooksDir } : {}),
    ...(options.settingsDir ? { settingsDir: options.settingsDir } : {}),
    ...(effectiveProviderManager
      ? { providerManager: effectiveProviderManager }
      : {}),
  });
  await app.register(providerRoutes, {
    ...(options.settingsDir ? { settingsDir: options.settingsDir } : {}),
    ...(effectiveProviderManager ? { manager: effectiveProviderManager } : {}),
  });
  await app.register(lorebookRoutes, {
    ...(options.lorebooksDir ? { lorebooksDir: options.lorebooksDir } : {}),
  });
  await app.register(playthroughRoutes, {
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    ...(options.imagesDir ? { imagesDir: options.imagesDir } : {}),
    ...(options.charactersDir ? { charactersDir: options.charactersDir } : {}),
    ...(options.scenariosDir ? { scenariosDir: options.scenariosDir } : {}),
    ...(options.settingsDir ? { settingsDir: options.settingsDir } : {}),
    ...(options.personasDir ? { personasDir: options.personasDir } : {}),
    ...(options.lorebooksDir ? { lorebooksDir: options.lorebooksDir } : {}),
    ...(effectiveProviderManager ? { manager: effectiveProviderManager } : {}),
  });
  await app.register(playthroughArchiveRoutes, {
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    ...(options.imagesDir ? { imagesDir: options.imagesDir } : {}),
    ...(options.scenariosDir ? { scenariosDir: options.scenariosDir } : {}),
  });
  await app.register(memoryEventRoutes, {
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    ...(effectiveProviderManager ? { manager: effectiveProviderManager } : {}),
  });
  await app.register(turnRoutes, {
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    ...(options.imagesDir ? { imagesDir: options.imagesDir } : {}),
    ...(options.lorebooksDir ? { lorebooksDir: options.lorebooksDir } : {}),
    ...(options.scenariosDir ? { scenariosDir: options.scenariosDir } : {}),
    ...(options.settingsDir ? { settingsDir: options.settingsDir } : {}),
    ...(effectiveProviderManager ? { manager: effectiveProviderManager } : {}),
  });
  await app.register(imageRoutes, {
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    ...(options.imagesDir ? { imagesDir: options.imagesDir } : {}),
    ...(options.scenariosDir ? { scenariosDir: options.scenariosDir } : {}),
    ...(options.settingsDir ? { settingsDir: options.settingsDir } : {}),
    ...(effectiveProviderManager ? { manager: effectiveProviderManager } : {}),
  });
  await app.register(settingsRoutes, {
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    ...(options.imagesDir ? { imagesDir: options.imagesDir } : {}),
    ...(options.settingsDir ? { settingsDir: options.settingsDir } : {}),
    ...(options.charactersDir ? { charactersDir: options.charactersDir } : {}),
    ...(options.scenariosDir ? { scenariosDir: options.scenariosDir } : {}),
    ...(options.personasDir ? { personasDir: options.personasDir } : {}),
    ...(options.lorebooksDir ? { lorebooksDir: options.lorebooksDir } : {}),
    ...(effectiveProviderManager ? { manager: effectiveProviderManager } : {}),
  });
  await app.register(docsRoutes);

  // Serve the production build (dist/) from the same origin as the API.
  if (options.serveStatic !== false) {
    const __dirname = dirname(fileURLToPath(import.meta.url));
    const distPath = join(__dirname, "..", "..", "dist");
    if (existsSync(distPath)) {
      // `index: false` and the `allowedPath` predicate together keep BOTH a bare `/` and a direct
      // `/index.html` from being answered straight off disk: the shell has to pass through the first-paint
      // injection, and a direct hit would otherwise hand out the unpainted copy with a cacheable header.
      await app.register(fastifyStatic, {
        root: distPath,
        index: false,
        allowedPath: (pathname: string) =>
          pathname !== "/index.html" && pathname !== "/",
      });
      const shellPath = join(distPath, "index.html");
      app.setNotFoundHandler((req, reply) => {
        const pathname = req.url.split("?")[0] ?? req.url;
        if (pathname.startsWith("/api/") || pathname.startsWith("/assets/")) {
          reply.code(404).send({ error: "Not found" });
          return;
        }
        // Read and paint per request: the settings can change while the server runs, and the shell is a
        // couple of kilobytes. `no-store`, because the HTML now carries this instance's own theme.
        let shell: string;
        try {
          shell = readFileSync(shellPath, "utf8");
        } catch {
          reply.code(404).send({ error: "Not found" });
          return;
        }
        reply
          .code(200)
          .header("cache-control", "no-store")
          .type("text/html")
          .send(
            injectThemeFirstPaint(shell, loadAppSettings(effectiveSettingsDir)),
          );
      });
    }
  }

  return app;
}

async function main(): Promise<void> {
  // Single startup sweep for orphaned crash temp files (never called per write).
  for (const dir of [
    defaultSettingsDir,
    defaultPlaythroughsDir,
    CHARACTERS_DIR,
    SCENARIOS_DIR,
    PERSONAS_DIR,
    LOREBOOKS_DIR,
  ]) {
    cleanupStaleTmp(dir);
  }
  const app = await buildApp({ logger: true, serveStatic: true });

  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "127.0.0.1";
  await app.listen({ port, host });
  const browserHost = host === "0.0.0.0" || host === "::" ? "localhost" : host;
  const localUrl = `http://${browserHost}:${port}`;
  console.log(`BobbinLoom listening on ${localUrl}`);
  if (host === "0.0.0.0" || host === "::") {
    for (const ip of getLanIpv4Addresses()) {
      console.log(`  LAN access: http://${ip}:${port}`);
    }
  }

  if (process.env.OPEN_BROWSER === "1" || process.argv.includes("--open")) {
    openDefaultBrowser(localUrl);
  }
}

function getLanIpv4Addresses(): string[] {
  const urls: string[] = [];
  try {
    const nets = networkInterfaces();
    for (const entries of Object.values(nets)) {
      if (!entries) continue;
      for (const net of entries) {
        if (net.family === "IPv4" && !net.internal && net.address) {
          urls.push(net.address);
        }
      }
    }
  } catch {
    /* Ignore interface query errors */
  }
  return urls;
}

function openDefaultBrowser(url: string): void {
  try {
    const child =
      process.platform === "win32"
        ? spawn("cmd", ["/c", "start", "", url], {
            detached: true,
            stdio: "ignore",
          })
        : process.platform === "darwin"
          ? spawn("open", [url], { detached: true, stdio: "ignore" })
          : process.env.TERMUX_VERSION
            ? spawn("termux-open-url", [url], {
                detached: true,
                stdio: "ignore",
              })
            : spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    child.on("error", () => {
      /* Ignore browser launch errors on headless systems */
    });
    child.unref();
  } catch {
    /* Ignore browser launch errors on headless systems */
  }
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
