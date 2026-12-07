import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { loadAppSettings } from "./src/server/appSettingsStore";
import { injectThemeFirstPaint } from "./src/server/themeFirstPaint";

const settingsDir = join(process.cwd(), "data");

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "bobbinloom-theme-first-paint",
      apply: "serve",
      transformIndexHtml(html) {
        return injectThemeFirstPaint(html, loadAppSettings(settingsDir));
      },
    },
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (
            id.includes("/react/") ||
            id.includes("/react-dom/") ||
            id.includes("/scheduler/")
          ) {
            return "vendor-react";
          }
          if (id.includes("/@radix-ui/")) {
            return "vendor-radix";
          }
          if (id.includes("/marked/") || id.includes("/dompurify/")) {
            return "vendor-markdown";
          }
          if (id.includes("/zustand/")) {
            return "vendor-state";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    watch: {
      ignored: ["**/data/**", "**/*.bak"],
    },
    proxy: {
      "/api": "http://localhost:8787",
    },
  },
});
