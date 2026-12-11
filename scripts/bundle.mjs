import { build } from "esbuild";
import { copyFile, readFile } from "node:fs/promises";
const root = new URL("../packages/smoothframe/", import.meta.url);
const absWorkingDir = process.cwd();
const paths = (name) => "packages/smoothframe/" + name;
let workerSource = "";
const localWorker = {
  name: "smoothframe-worker-url",
  setup(builder) {
    builder.onLoad({ filter: /jobs\.ts$/ }, async (args) => {
      const source = await readFile(args.path, "utf8");
      const classic = builder.initialOptions.format === "iife";
      const workerURL = classic
        ? 'new URL("./worker.js", scriptURL)'
        : "bundleWorkerURL()";
      const preamble = classic
        ? ""
        : `let embeddedWorkerURL;
function bundleWorkerURL() {
  return embeddedWorkerURL ??= URL.createObjectURL(new Blob([${JSON.stringify(workerSource)}],{type:"text/javascript"}));
}
`;
      return {
        contents:
          preamble +
          source.replace('new URL("./worker.ts", import.meta.url)', workerURL),
        loader: "ts",
      };
    });
  },
};
const shared = {
  absWorkingDir,
  bundle: true,
  target: "es2022",
  minify: true,
  sourcemap: true,
  legalComments: "linked",
  plugins: [localWorker],
};
await build({
  ...shared,
  entryPoints: [paths("src/worker.ts")],
  outfile: paths("dist/worker.js"),
  format: "esm",
  treeShaking: true,
});
workerSource = (
  await readFile(new URL("dist/worker.js", root), "utf8")
).replace(/\n\/\/# sourceMappingURL=.*$/m, "");
await Promise.all([
  build({
    ...shared,
    entryPoints: [paths("src/index.ts")],
    outfile: paths("dist/index.js"),
    format: "esm",
    banner: {
      js: "/*! SmoothFrame.js · MIT · see LICENSE and THIRD_PARTY_NOTICES.txt */",
    },
  }),
  build({
    ...shared,
    entryPoints: [paths("src/auto.ts")],
    outfile: paths("dist/smoothframe.auto.js"),
    format: "iife",
    banner: {
      js: "/*! SmoothFrame.js · MIT · see LICENSE and THIRD_PARTY_NOTICES.txt */\n(()=>{const scriptURL=document.currentScript?.src||location.href;",
    },
    footer: { js: "})();" },
  }),
]);
await Promise.all(
  ["README.md", "LICENSE"].map((file) =>
    copyFile(new URL("../" + file, import.meta.url), new URL(file, root)),
  ),
);
await Promise.all(
  ["LICENSE", "THIRD_PARTY_NOTICES.txt"].map((file) =>
    copyFile(
      new URL("../" + file, import.meta.url),
      new URL("dist/" + file, root),
    ),
  ),
);
