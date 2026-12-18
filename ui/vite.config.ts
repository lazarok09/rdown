import { defineConfig } from "vite";

export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          mermaid: ["mermaid"],
          hljs: ["highlight.js"],
        },
      },
    },
  },
});
