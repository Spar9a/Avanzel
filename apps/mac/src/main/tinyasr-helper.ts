// Where avanzel-tinyasr is (apps/mac/native/tinyasr), the process that hears with TinyASR. The engine runs it (voice/tinyasr.ts).
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** In the app's Resources when packaged, else where `build-tinyasr.mjs` puts it (from src/main or dist). Null in an app built without it. */
export function tinyasrPath(): string | null {
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  const places = [
    ...(resources ? [path.join(resources, "tinyasr", "avanzel-tinyasr")] : []),
    path.resolve(HERE, "../native/tinyasr/build/avanzel-tinyasr"),
    path.resolve(HERE, "../../native/tinyasr/build/avanzel-tinyasr"),
  ];
  return places.find((file) => existsSync(file)) ?? null;
}
