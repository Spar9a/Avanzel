// Builds avanzel-tinyasr (apps/mac/native/tinyasr) for Apple silicon at native/tinyasr/build/avanzel-tinyasr, from the source in the
// repo alone: nothing is downloaded. On a Mac without cargo it says so and exits 0: the app still builds, only TinyASR is missing.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "../native/tinyasr");
const build = join(dir, "build");
const TARGET = "aarch64-apple-darwin";

if (spawnSync("cargo", ["--version"], { stdio: "ignore" }).status !== 0) {
  console.log("cargo is not installed, so avanzel-tinyasr is not built and the app won't offer TinyASR.");
  process.exit(0);
}

const out = join(build, "avanzel-tinyasr");
rmSync(out, { force: true });
mkdirSync(build, { recursive: true });
execFileSync("cargo", ["build", "--release", "--locked", "--offline", "--target", TARGET, "--target-dir", join(build, "target")], {
  cwd: dir,
  stdio: "inherit",
  env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: "12.0" },
});
copyFileSync(join(build, "target", TARGET, "release", "avanzel-tinyasr"), out);
console.log(`Built ${out} (arm64).`);
