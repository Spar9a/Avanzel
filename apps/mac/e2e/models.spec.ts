// The speech models: which ones the app waits for, when it fetches them, and what the shortcut shows until they are
// here. Every test gets an empty Hugging Face cache (this Mac's own copies stay out of it) and a fakeModelHub in place
// of huggingface.co.
import { expect, test, type ElectronApplication } from "@playwright/test";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadSettings, MODELS, saveSettings } from "../../../packages/engine/src/index.ts";
import type { SettingsSnapshot } from "../src/shared/ipc.ts";
import { ownLine } from "../src/shared/problems.ts";
import { expectProblem } from "./capsule-helpers.ts";
import { zel } from "./setup-helpers.ts";
import {
  call,
  capsuleKind,
  closeModelHubs,
  emptyHfCache,
  fakeModelHub,
  hfSnapshot,
  launch,
  makeLibrary,
  openSettings,
  pickIn,
  popUp,
  popUpOptions,
  shown,
  snap,
  windowFor,
  toolbarItem,
} from "./helpers.ts";

const PARAKEET = "nemo-parakeet-tdt-0.6b-v3";
/** Parakeet's English-only sibling, which the library's config.toml may name. */
const PARAKEET_ENGLISH = "nemo-parakeet-tdt-0.6b-v2";
const SILERO = "silero-vad";
const TINYASR_HELPER = path.resolve(import.meta.dirname, "../native/tinyasr/build/avanzel-tinyasr");

/** The pinned sizes of model `id`'s int8 files, added up. */
const pinnedSize = (id: string) => MODELS[id]!.files.int8!.reduce((sum, name) => sum + MODELS[id]!.digests[name]!.size, 0);
/** Both speech models, as a clean Mac downloads them. */
const total = pinnedSize(PARAKEET) + pinnedSize(SILERO);

const modelStatus = async (app: ElectronApplication) => ((await call(app, "snapshot")) as SettingsSnapshot).model;
/** The speech model chosen in Voice that is downloading, or whose download failed. */
const speechSwitch = async (app: ElectronApplication) => ((await call(app, "snapshot")) as SettingsSnapshot).speechModelSwitch;

test.afterEach(closeModelHubs);

test("with a library, both speech models start downloading at launch, the small one first", async () => {
  const hub = await fakeModelHub("stall");
  const library = await makeLibrary();
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: emptyHfCache() });
  await call(app, "snapshot"); // the app has started: the poll's 5 s count from here, not from launch
  await expect.poll(() => modelStatus(app)).toMatchObject({ kind: "downloading", totalBytes: total });
  await expect.poll(() => hub.requests[0]).toContain("silero-vad-onnx");
  await app.close();
});

test("without a library nothing downloads, and Settings offers the download with its size", async () => {
  const hub = await fakeModelHub("stall");
  const app = await launch({ AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: emptyHfCache() });
  expect(await modelStatus(app)).toEqual({ kind: "missing", bytes: total });
  await call(app, "showSettings"); // without a library, setup opens by itself, not Settings
  const settings = await windowFor(app, "panel");
  await toolbarItem(settings, "Voice").click();
  const download = settings.getByRole("button", { name: "Download (673 MB)" });
  await expect(download).toBeVisible();
  await expect(download).toHaveAttribute("data-variant", "secondary");
  expect(hub.requests).toEqual([]);
  // Download starts it, and the row turns to the progress, which the stalled hub holds at 0 of 673 MB.
  await download.click();
  await expect.poll(() => modelStatus(app)).toMatchObject({ kind: "downloading", totalBytes: total });
  await expect(settings.getByRole("progressbar", { name: "Downloading the speech model" })).toBeVisible();
  await expect(settings.getByText("0 of 673 MB", { exact: true })).toBeVisible();
  await expect(download).toHaveCount(0);
  await app.close();
});

test("creating a library starts the download", async () => {
  const hub = await fakeModelHub("stall");
  const config = mkdtempSync(path.join(tmpdir(), "avz-e2e-config-")); // the library is remembered here, not in ~/.config
  const app = await launch({ AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: emptyHfCache(), XDG_CONFIG_HOME: config });
  expect((await modelStatus(app)).kind).toBe("missing");
  const library = path.join(mkdtempSync(path.join(tmpdir(), "avz-e2e-lib-")), "Avanzel");
  await call(app, "createLibrary", library);
  await expect.poll(() => modelStatus(app)).toMatchObject({ kind: "downloading", totalBytes: total });
  await app.close();
});

test("a cached Parakeet leaves only Silero to fetch", async () => {
  const cache = emptyHfCache();
  hfSnapshot(cache, PARAKEET);
  const hub = await fakeModelHub("stall");
  const library = await makeLibrary();
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: cache });
  await call(app, "snapshot"); // the app has started: the poll's 5 s count from here, not from launch
  await expect.poll(() => modelStatus(app)).toMatchObject({ kind: "downloading", totalBytes: 2_327_524 });
  expect(hub.requests).not.toEqual([]);
  expect(hub.requests.filter((request) => !request.endsWith("/silero_vad.onnx"))).toEqual([]);
  await app.close();
});

test("Settings → Voice says Ready once both speech models are on this Mac, and offers nothing to fetch", async () => {
  const cache = emptyHfCache();
  hfSnapshot(cache, PARAKEET);
  hfSnapshot(cache, SILERO);
  const hub = await fakeModelHub("stall");
  const app = await launch({ AVANZEL_LIBRARY: await makeLibrary(), AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: cache });
  expect((await modelStatus(app)).kind).toBe("ready");
  const settings = await openSettings(app, "Voice");
  await expect(settings.getByText("Ready", { exact: true })).toBeVisible();
  // The row names the model in use and the languages it hears.
  await expect(
    settings.getByText("NVIDIA Parakeet TDT 0.6B v3 turns your voice into text on this Mac, in 25 European languages including English, Ukrainian and Russian. Nothing is sent anywhere.", { exact: true }),
  ).toBeVisible();
  await expect(settings.getByRole("button", { name: /^Download|^Try again/ })).toHaveCount(0);
  await expect(settings.getByRole("progressbar")).toHaveCount(0);
  await expect(settings.getByRole("alert")).toHaveCount(0);
  expect(hub.requests).toEqual([]);
  await app.close();
});

test("Settings → Voice says the speech row hears English alone for a library that uses the English-only model", async () => {
  const cache = emptyHfCache();
  hfSnapshot(cache, PARAKEET_ENGLISH);
  hfSnapshot(cache, SILERO);
  const library = await makeLibrary();
  const config = loadSettings(library);
  saveSettings(library, { ...config, voice: { ...config.voice, model: PARAKEET_ENGLISH } });
  const app = await launch({ AVANZEL_LIBRARY: library, HF_HUB_CACHE: cache });
  // The snapshot carries the engine's own names for it, which the row's sentence is chosen from.
  expect(((await call(app, "snapshot")) as SettingsSnapshot).voice).toEqual({ backend: "onnx-asr", model: PARAKEET_ENGLISH });
  const settings = await openSettings(app, "Voice");
  await expect(settings.getByText("Ready", { exact: true })).toBeVisible();
  await expect(settings.getByText("NVIDIA Parakeet TDT 0.6B v2 turns your voice into text on this Mac, in English only. Nothing is sent anywhere.", { exact: true })).toBeVisible();
  // It no longer claims the 25 languages the default model hears.
  await expect(settings.getByText(/25 European languages/)).toHaveCount(0);
  await expect(settings.getByText(/nemo-parakeet/)).toHaveCount(0); // the model by its name, never the engine's id
  await snap(settings, "settings-voice-english-only");
  await app.close();
});

test("Settings → Voice says the speech row runs the library's command for a library whose voice is one", async () => {
  const library = await makeLibrary();
  const voice = { backend: "command", model: "", quantization: "", command: ["true"], maxRecordSeconds: 600, dictionary: [], dictionarySoundAlike: true };
  saveSettings(library, { ...loadSettings(library), voice });
  const app = await launch({ AVANZEL_LIBRARY: library, HF_HUB_CACHE: emptyHfCache() });
  expect(((await call(app, "snapshot")) as SettingsSnapshot).voice).toEqual({ backend: "command", model: "" });
  const settings = await openSettings(app, "Voice");
  await expect(settings.getByText("Ready", { exact: true })).toBeVisible(); // a command needs no models
  // It says no language, and not that nothing is sent anywhere: a command can do either.
  await expect(settings.getByText("Turns your voice into text with the command in this library's settings.", { exact: true })).toBeVisible();
  await expect(settings.getByText(/25 European languages|sent anywhere/)).toHaveCount(0);
  await app.close();
});

test("Settings → Voice offers the speech models by their languages and size, and one on this Mac is used at once", async () => {
  const cache = emptyHfCache();
  hfSnapshot(cache, PARAKEET);
  hfSnapshot(cache, PARAKEET_ENGLISH);
  hfSnapshot(cache, SILERO);
  const hub = await fakeModelHub("stall");
  const library = await makeLibrary();
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: cache });
  const settings = await openSettings(app, "Voice");
  expect(await popUpOptions(settings, "Choose a model")).toEqual([
    { label: "Parakeet TDT 0.6B v3: 25 European languages, 670 MB", checked: true },
    { label: "Parakeet Ultra 0.6B: 25 European languages, 670 MB to download", checked: false },
    { label: "Parakeet TDT 0.6B v2: English only, 661 MB", checked: false },
    // Offered only by an app built with its helper (scripts/build-tinyasr.mjs).
    ...(existsSync(TINYASR_HELPER) ? [{ label: "TinyASR: English, Russian and Ukrainian, 39 MB to download", checked: false }] : []),
  ]);
  await pickIn(settings, "Choose a model", "Parakeet TDT 0.6B v2: English only, 661 MB");
  // Saved to the library, and the row says what the new one hears; it is here, so nothing downloads.
  await expect.poll(() => loadSettings(library).voice.model).toBe(PARAKEET_ENGLISH);
  await expect(settings.getByText("NVIDIA Parakeet TDT 0.6B v2 turns your voice into text on this Mac, in English only. Nothing is sent anywhere.", { exact: true })).toBeVisible();
  await expect(settings.getByText("Ready", { exact: true })).toBeVisible();
  await expect(popUp(settings, "Choose a model")).toHaveText(/Parakeet TDT 0.6B v2: English only, 661 MB/);
  expect((await modelStatus(app)).kind).toBe("ready");
  expect(hub.requests).toEqual([]);
  await snap(settings, "settings-voice-speech-model-choice");
  await app.close();
});

test("choosing a speech model this Mac doesn't have downloads it while the one in use goes on hearing, and Cancel keeps that one", async () => {
  const cache = emptyHfCache();
  hfSnapshot(cache, PARAKEET);
  hfSnapshot(cache, SILERO);
  const hub = await fakeModelHub("stall");
  const library = await makeLibrary();
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: cache });
  const settings = await openSettings(app, "Voice");
  await pickIn(settings, "Choose a model", "Parakeet TDT 0.6B v2: English only, 661 MB to download");
  // Only the English model is fetched: Silero VAD is already here.
  await expect.poll(() => speechSwitch(app)).toMatchObject({ id: PARAKEET_ENGLISH, kind: "downloading", totalBytes: pinnedSize(PARAKEET_ENGLISH) });
  await expect(settings.getByRole("progressbar", { name: "Downloading Parakeet TDT 0.6B v2" })).toBeVisible();
  await expect(settings.getByText("0 of 661 MB", { exact: true })).toBeVisible();
  await expect(settings.getByText("Parakeet TDT 0.6B v2 downloads while Avanzel goes on hearing with the model in use.", { exact: true })).toBeVisible();
  expect(hub.requests.length).toBeGreaterThan(0);
  expect(hub.requests.filter((request) => !request.includes("parakeet-tdt-0.6b-v2"))).toEqual([]);
  // Meanwhile the library keeps the model in use, which is ready, and the choice still says so.
  expect(loadSettings(library).voice.model).toBe(PARAKEET);
  expect((await modelStatus(app)).kind).toBe("ready");
  await expect(popUp(settings, "Choose a model")).toHaveText(/Parakeet TDT 0.6B v3: 25 European languages, 670 MB/);
  await snap(settings, "settings-voice-speech-model-downloading");
  // Cancel stops it, and everything stays as it was.
  await settings.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.poll(() => speechSwitch(app)).toBeNull();
  await expect(settings.getByRole("progressbar")).toHaveCount(0);
  expect(loadSettings(library).voice.model).toBe(PARAKEET);
  expect((await modelStatus(app)).kind).toBe("ready");
  await app.close();
});

test("a chosen speech model whose download fails says why, keeps the model in use, and Not now puts the Notice away", async () => {
  const cache = emptyHfCache();
  hfSnapshot(cache, PARAKEET);
  hfSnapshot(cache, SILERO);
  const hub = await fakeModelHub("missing");
  const library = await makeLibrary();
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: cache });
  const settings = await openSettings(app, "Voice");
  await pickIn(settings, "Choose a model", "Parakeet TDT 0.6B v2: English only, 661 MB to download");
  await expect.poll(() => speechSwitch(app)).toMatchObject({ id: PARAKEET_ENGLISH, kind: "failed" });
  const notice = settings.getByRole("alert").filter({ hasText: "The new speech model didn't finish downloading." });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("Avanzel goes on hearing with the model in use, and Try again");
  await expect(notice.getByRole("button", { name: "Try again" })).toHaveAttribute("data-variant", "primary");
  expect(loadSettings(library).voice.model).toBe(PARAKEET);
  expect((await modelStatus(app)).kind).toBe("ready");
  await notice.getByRole("button", { name: "Not now" }).click();
  await expect.poll(() => speechSwitch(app)).toBeNull();
  await expect(notice).toHaveCount(0);
  await app.close();
});

test("a library naming a speech model Avanzel doesn't run asks for a choice, and choosing one fixes it", async () => {
  const cache = emptyHfCache();
  hfSnapshot(cache, PARAKEET);
  hfSnapshot(cache, SILERO);
  const library = await makeLibrary();
  const config = loadSettings(library);
  saveSettings(library, { ...config, voice: { ...config.voice, model: "parakeet-v9" } });
  const app = await launch({ AVANZEL_LIBRARY: library, HF_HUB_CACHE: cache });
  const settings = await openSettings(app, "Voice");
  // The button asks for a choice; the engine's name is only in the Notice that says why the settings can't be used.
  await expect(popUp(settings, "Choose a model")).toHaveText(/Choose…/);
  await expect(popUp(settings, "Choose a model")).not.toHaveText(/parakeet-v9/);
  await pickIn(settings, "Choose a model", "Parakeet TDT 0.6B v3: 25 European languages, 670 MB");
  await expect.poll(() => loadSettings(library).voice.model).toBe(PARAKEET);
  await expect.poll(async () => (await modelStatus(app)).kind).toBe("ready");
  await app.close();
});

test("a command backend needs no models", async () => {
  const hub = await fakeModelHub("stall");
  const library = await makeLibrary();
  const voice = { backend: "command", model: "", quantization: "", command: ["true"], maxRecordSeconds: 600, dictionary: [], dictionarySoundAlike: true };
  saveSettings(library, { ...loadSettings(library), voice });
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: emptyHfCache() });
  expect((await modelStatus(app)).kind).toBe("ready");
  expect(hub.requests).toEqual([]);
  await app.close();
});

test("pressing the shortcut while the models download shows progress, and Type instead opens Quick", async () => {
  const hub = await fakeModelHub("stall");
  const library = await makeLibrary();
  // The card stays up while the test reads it; it hides by itself after 8 s otherwise.
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: emptyHfCache(), AVANZEL_PREPARING_SHOW_MS: "120000" });
  await call(app, "snapshot"); // the app has started: the poll's 5 s count from here, not from launch
  await expect.poll(async () => (await modelStatus(app)).kind).toBe("downloading");
  const capsule = await windowFor(app, "capsule");
  await call(app, "toggleDictate");
  await expect(capsule.getByRole("progressbar", { name: "Downloading the speech model" })).toBeVisible();
  // The headline is the card's only live region, so VoiceOver hears the start once, not each step of the progress. It is a sentence,
  // with its full stop, as the title of the card for a failed download is.
  await expect(capsule.getByRole("status")).toHaveText("The speech model is still downloading.");
  // Zel idles, with its eyes on the words (towards them, to the right), never on the person: no agent runs, and none looks out at them.
  await expect(zel(capsule)).toHaveAttribute("data-mood", "idle");
  await expect(zel(capsule)).toHaveAttribute("data-look", "right");
  await expect(capsule.getByRole("alert")).toHaveCount(0);
  // The hub sends 64 KB and holds on; the total is known before the first byte.
  await expect(capsule.getByText("0 of 673 MB. Typing works now.")).toBeVisible();
  await expect(capsule.getByRole("button")).toHaveText(["Hide", "Type instead"]);
  for (const button of await capsule.getByRole("button").all()) await expect(button).toHaveAttribute("data-size", "small");
  await snap(capsule, "capsule-preparing");
  await capsule.getByRole("button", { name: "Type instead" }).click();
  await expect.poll(() => shown(app, "quick")).toBe(true);
  expect(await capsuleKind(app)).toBe("hidden");
  await app.close();
});

test("the download's card hides itself, though not while the pointer is on it, and the next press shows it again", async () => {
  test.setTimeout(150_000); // it waits out the card's time twice
  const hub = await fakeModelHub("stall");
  const app = await launch({ AVANZEL_LIBRARY: await makeLibrary(), AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: emptyHfCache(), AVANZEL_PREPARING_SHOW_MS: "3000" });
  await call(app, "snapshot"); // the app has started: the poll's 5 s count from here, not from launch
  await expect.poll(async () => (await modelStatus(app)).kind).toBe("downloading");
  await call(app, "toggleDictate");
  expect(await capsuleKind(app)).toBe("preparing");
  await expect.poll(() => capsuleKind(app), { timeout: 15_000 }).toBe("hidden");
  // The download goes on, and Settings → Voice keeps showing it.
  await call(app, "showSettings", "voice");
  const settings = await windowFor(app, "panel");
  await expect(settings.getByText(/^\d+ of 673 MB$/)).toBeVisible();
  // The next press shows the card again. With the pointer on it (what the card's pointer-enter sends), it stays.
  await call(app, "setKeepOpen", true);
  await call(app, "toggleDictate");
  expect(await capsuleKind(app)).toBe("preparing");
  const capsule = await windowFor(app, "capsule");
  await expect(capsule.getByText("The speech model is still downloading.", { exact: true })).toBeVisible();
  await capsule.waitForTimeout(4_500); // past its 3 s
  expect(await capsuleKind(app)).toBe("preparing");
  await call(app, "setKeepOpen", false);
  await expect.poll(() => capsuleKind(app), { timeout: 15_000 }).toBe("hidden");
  await app.close();
});

test("the download's card says only that typing works while the size isn't known", async () => {
  const app = await launch({ HF_HUB_CACHE: emptyHfCache() }); // no library, so no download of its own ends the card
  const capsule = await windowFor(app, "capsule");
  await call(app, "setCapsule", { kind: "preparing", receivedBytes: 0, totalBytes: 0 });
  await expect(capsule.getByText("Typing works now.", { exact: true })).toBeVisible();
  await expect(capsule.getByText(/MB/)).toHaveCount(0);
  await app.close();
});

test("a failed download says why, in the capsule and in Voice", async () => {
  const hub = await fakeModelHub("missing");
  const library = await makeLibrary();
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: emptyHfCache() });
  await call(app, "snapshot"); // the app has started: the poll's 5 s count from here, not from launch
  await expect.poll(async () => (await modelStatus(app)).kind).toBe("error");
  expect(await capsuleKind(app)).toBe("hidden");
  // The hub has no such file, so nothing arrived and nothing was kept. The reason names the file and what the server
  // said, and not where it was asked.
  const status = await modelStatus(app);
  expect(status).toMatchObject({ kind: "error", cause: "download", resumable: false });
  const reason = status.kind === "error" ? status.message : "";
  expect(reason).toMatch(/silero_vad\.onnx.*404/);
  expect(reason).not.toMatch(/https?:|127\.0\.0\.1|\/resolve\//);
  const userData = await app.evaluate(() => process.env.AVANZEL_USER_DATA ?? "");
  expect(existsSync(path.join(userData, "models", SILERO, "silero_vad.onnx.part"))).toBe(false); // a 404 keeps no part
  const body = `${ownLine(reason)} Typing works meanwhile, and Try again downloads it again.`;
  const asked = hub.requests.length;
  const capsule = await windowFor(app, "capsule");
  await call(app, "toggleDictate");
  await expect(capsule.getByText("The speech model didn't finish downloading.")).toBeVisible();
  await expect(capsule.getByText(body, { exact: true })).toBeVisible();
  await expect(capsule.getByText(/Settings → Voice/)).toHaveCount(0); // the card says why itself; it points nowhere for it
  expect(hub.requests.length).toBe(asked); // the shortcut says what happened; only Try again fetches
  await expect(capsule.getByRole("button")).toHaveText(["Hide", "Type instead", "Try again"]);
  for (const button of await capsule.getByRole("button").all()) await expect(button).toHaveAttribute("data-size", "small");
  await snap(capsule, "capsule-model-failed");
  await capsule.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => hub.requests.length).toBeGreaterThan(asked);
  await expect.poll(() => capsuleKind(app)).toBe("model-failed");
  await expect(capsule.getByText("The speech model didn't finish downloading.")).toBeVisible();
  await expect(capsule.getByText(body, { exact: true })).toBeVisible();
  await call(app, "showSettings");
  const settings = await windowFor(app, "panel");
  await toolbarItem(settings, "Voice").click();
  // Voice says the same: what happened, why (the same reason, with no URL in it), what works meanwhile, and what Try again does.
  const alert = settings.getByRole("alert");
  await expect(alert).toContainText("The speech model didn't finish downloading.");
  await expect(alert.getByText(body, { exact: true })).toBeVisible();
  await expect(alert).not.toContainText(/https?:|127\.0\.0\.1/);
  // No shortcut has a problem, so this is the pane's first Notice, and its fix is the primary.
  const tryAgain = alert.getByRole("button", { name: "Try again" });
  await expect(tryAgain).toHaveAttribute("data-variant", "primary");
  await snap(settings, "settings-model-failed");
  // Try again here fetches it again, as the capsule's does.
  const retried = hub.requests.length;
  await tryAgain.click();
  await expect.poll(() => hub.requests.length).toBeGreaterThan(retried);
  await app.close();
});

test("a download cut half way keeps its part, and Try again continues from it and checks the whole file", async () => {
  const hub = await fakeModelHub("drop");
  const library = await makeLibrary();
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: emptyHfCache() });
  await call(app, "snapshot"); // the app has started: the poll's 5 s count from here, not from launch
  await expect.poll(async () => (await modelStatus(app)).kind).toBe("error");
  // The connection dropped half way through Silero VAD, the first file it asked for, and what arrived was kept.
  expect(await modelStatus(app)).toMatchObject({ kind: "error", cause: "download", resumable: true });
  expect(hub.requests).toHaveLength(1);
  const userData = await app.evaluate(() => process.env.AVANZEL_USER_DATA ?? "");
  const part = path.join(userData, "models", SILERO, "silero_vad.onnx.part");
  const kept = statSync(part).size;
  expect(kept).toBeGreaterThan(0);
  expect(kept).toBeLessThan(pinnedSize(SILERO));
  const capsule = await windowFor(app, "capsule");
  await call(app, "toggleDictate");
  await expect(capsule.getByText(/Typing works meanwhile, and Try again continues where it stopped\.$/)).toBeVisible();
  await expect(capsule.getByText(/downloads it again/)).toHaveCount(0);
  await call(app, "showSettings");
  const settings = await windowFor(app, "panel");
  await toolbarItem(settings, "Voice").click();
  await expect(settings.getByRole("alert").getByText(/Try again continues where it stopped\.$/)).toBeVisible();

  // Try again asks for the rest alone ...
  await capsule.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => hub.requests.length).toBe(2);
  expect(hub.ranges).toEqual([undefined, `bytes=${kept}-`]);
  // ... and the file as a whole is checked. The hub's bytes are zeros, so it fails its SHA-256: the part goes, and the
  // next try starts from zero, which the card now says.
  await expect.poll(() => modelStatus(app)).toMatchObject({ kind: "error", resumable: false });
  expect(existsSync(part)).toBe(false);
  await expect(capsule.getByText(/silero_vad\.onnx: what arrived was damaged\. Typing works meanwhile, and Try again downloads it again\.$/)).toBeVisible();
  await expect(capsule.getByText(/continues where it stopped/)).toHaveCount(0);
  await app.close();
});

test("voice settings Avanzel can't use are named at the shortcut, and nothing downloads", async () => {
  const hub = await fakeModelHub("stall");
  const library = await makeLibrary();
  const config = loadSettings(library);
  saveSettings(library, { ...config, voice: { ...config.voice, model: "parakeet-v9" } });
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: emptyHfCache() });
  expect(await modelStatus(app)).toMatchObject({ kind: "error", cause: "settings" });
  const capsule = await windowFor(app, "capsule");
  await call(app, "toggleDictate");
  // What happened, where; then why, and what is safe meanwhile: a typed thought is saved to the inbox (it needn't be filed: a config
  // file that doesn't parse stops a filing too). The one fix is Settings → Voice, where the config file's [voice] settings are named
  // (Try again can't help: nothing downloads).
  const title = "Avanzel can't use the voice settings in this library's config file.";
  const why = /^Speech model 'parakeet-v9' is not supported; .*\. Typed thoughts are still saved to the inbox\.$/;
  await expectProblem(capsule, { title, lines: [why], fix: "Open Settings" });
  const state = (await call(app, "capsuleStateForTests")) as { detail: string };
  expect(state).toEqual({
    kind: "error",
    message: title,
    detail: expect.stringMatching(why),
    action: "open-settings:voice",
    actionLabel: "Open Settings",
  });
  // Its button opens Settings on the Voice pane, which tells it in the very words of the card (one builder, `voiceSettingsProblem`),
  // and the card goes.
  await capsule.getByRole("button", { name: "Open Settings", exact: true }).click();
  const settings = await windowFor(app, "panel");
  await expect(toolbarItem(settings, "Voice")).toHaveAttribute("aria-selected", "true");
  const alert = settings.getByRole("alert");
  await expect(alert).toHaveText(`${title}${state.detail}`); // the title, then the body: one Notice, no button
  await expect(settings.getByRole("button", { name: "Try again" })).toHaveCount(0); // trying again can't help
  await expect.poll(() => capsuleKind(app)).toBe("hidden");
  expect(hub.requests).toEqual([]);
  await app.close();
});

test("a fixed [voice] setting works on the next press", async () => {
  const hub = await fakeModelHub("stall");
  const library = await makeLibrary();
  const config = loadSettings(library);
  saveSettings(library, { ...config, voice: { ...config.voice, model: "parakeet-v9" } });
  const app = await launch({ AVANZEL_LIBRARY: library, AVANZEL_MODELS_URL: hub.url, HF_HUB_CACHE: emptyHfCache() });
  const capsule = await windowFor(app, "capsule");
  await call(app, "toggleDictate");
  await expect(capsule.getByRole("alert").getByText("Avanzel can't use the voice settings in this library's config file.")).toBeVisible();
  expect(hub.requests).toEqual([]);
  saveSettings(library, config); // fixed by hand, with Avanzel running
  await call(app, "toggleDictate");
  await expect(capsule.getByRole("progressbar", { name: "Downloading the speech model" })).toBeVisible();
  await expect(capsule.getByText("The speech model is still downloading.", { exact: true })).toBeVisible();
  await expect.poll(() => hub.requests.length).toBeGreaterThan(0);
  await app.close();
});
