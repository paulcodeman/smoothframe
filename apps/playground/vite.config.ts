import { defineConfig, type Plugin } from "vite";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
function libraryAssets(): Plugin {
  const dist = new URL("../../packages/smoothframe/dist/", import.meta.url);
  return {
    name: "smoothframe-cdn-assets",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const file = req.url?.match(
          /^\/smoothframe\/(smoothframe\.auto\.js|worker\.js)(?:\?.*)?$/,
        )?.[1];
        if (!file) return next();
        try {
          const data = await readFile(new URL(file, dist));
          res.setHeader("Content-Type", "text/javascript");
          res.end(data);
        } catch {
          next();
        }
      });
    },
    async generateBundle() {
      for (const file of ["smoothframe.auto.js", "index.js", "worker.js"]) {
        for (const suffix of ["", ".map", ".LEGAL.txt"]) {
          try {
            const source = await readFile(new URL(file + suffix, dist));
            this.emitFile({
              type: "asset",
              fileName: "smoothframe/" + file + suffix,
              source,
            });
          } catch (error) {
            if (!suffix) throw error;
          }
        }
      }
      for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.txt"]) {
        this.emitFile({
          type: "asset",
          fileName: "smoothframe/" + file,
          source: await readFile(new URL(file, dist)),
        });
      }
    },
  };
}
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  worker: { format: "es" },
  plugins: [libraryAssets()],
});
