import { readFile, writeFile } from "node:fs/promises";
import wabt from "wabt";

const compiler = await wabt();
const source = new URL(
  "../packages/smoothframe/src/patch-cost.wat",
  import.meta.url,
);
const target = new URL(
  "../packages/smoothframe/src/wasm-bytes.ts",
  import.meta.url,
);
const module = compiler.parseWat(
  "patch-cost.wat",
  await readFile(source, "utf8"),
);
module.validate();
const { buffer } = module.toBinary({ write_debug_names: false });
module.destroy();
await writeFile(
  target,
  "// Generated from patch-cost.wat by pnpm build:wasm.\nexport const wasmBytes = " +
    JSON.stringify(Buffer.from(buffer).toString("base64")) +
    ";\n",
);
