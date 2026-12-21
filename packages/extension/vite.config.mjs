import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: join(here, "src/panel"),
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: join(here, "dist"),
    emptyOutDir: false,
    target: ["chrome121", "firefox140"],
    assetsDir: "assets",
    rollupOptions: { input: { panel: join(here, "src/panel/panel.html") } },
    reportCompressedSize: false,
    chunkSizeWarningLimit: 900,
  },
});
