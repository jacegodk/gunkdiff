/**
 * Load Shiki's original WASM bytes for the terminal and highlight worker without base64 decoding.
 * Pierre reaches this Bun runtime adapter through the `shiki/wasm` tsconfig alias in source and builds.
 * gunk: the `gunk web` page bundle gets the same alias, so a browser fetches the served asset.
 */
import wasmPath from "shiki/onig.wasm" with { type: "file" };

/** Read the asset asynchronously; Bun embeds this file when compiling the standalone executable. */
export default async function instantiate(imports: WebAssembly.Imports) {
  if (typeof Bun === "undefined") {
    return WebAssembly.instantiate(await (await fetch(wasmPath)).arrayBuffer(), imports);
  }
  // Loaded only under Bun, so the browser bundle never asks for a Node module.
  const { resolve } = await import("node:path");
  // Source and compiled paths are absolute; npm bundles emit a path beside the JS entry, not cwd.
  return WebAssembly.instantiate(
    await Bun.file(resolve(import.meta.dir, wasmPath)).arrayBuffer(),
    imports,
  );
}
