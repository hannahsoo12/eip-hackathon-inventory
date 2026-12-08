// Some Windows PCs block Next.js's native compiler (next-swc .node file) with an
// Application Control policy. Next then falls back to its WebAssembly compiler, but on
// Windows it only finds it under node_modules/next/wasm/ (and its own download step fails).
// This copies the installed @next/swc-wasm-nodejs there. Harmless where native works.
import { cpSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
try {
  const src = dirname(require.resolve("@next/swc-wasm-nodejs/package.json"));
  const dest = join(dirname(require.resolve("next/package.json")), "wasm", "@next", "swc-wasm-nodejs");
  if (!existsSync(join(dest, "wasm.js"))) {
    cpSync(src, dest, { recursive: true });
    console.log("link-swc-wasm: copied WebAssembly compiler for Next.js");
  }
} catch (e) {
  console.warn("link-swc-wasm: skipped:", e.message);
}
