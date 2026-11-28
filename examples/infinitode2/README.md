# Infinitode 2 capture and control prototype

This experimental Node.js module attaches to an already-running Infinitode 2 window through the Codex Computer Use client (`@oai/sky`). It separates observation, recorded state, planning, input dispatch and post-action confirmation.

## Current capabilities

- Finds the running game by its `infinitode-2.exe` process, with Steam/app-name fallbacks.
- Captures a window image and accessibility text through the Computer Use API.
- Saves supported PNG, JPEG or WebP screenshots locally, records dimensions and SHA-256 in an append-only JSONL journal, and deduplicates identical frames within one controller session.
- Defaults to read-only attachment: it does not launch the game or activate its window when attaching.
- Exposes guarded, single-action controls and requires an observation after an action before proceeding.

## Use from a Codex `node_repl`

Open the game yourself first. In a Node REPL with Computer Use enabled, replace `<checkout>` with the local checkout path:

```js
if (!globalThis.sky) {
  globalThis.sky = (await import("@oai/sky")).sky;
}

const { pathToFileURL } = await import("node:url");
const moduleUrl = pathToFileURL(
  String.raw`<checkout>\examples\infinitode2\infinitode2-control.mjs`,
);
const { createInfinitodeController } = await import(moduleUrl.href);

globalThis.game = createInfinitodeController({
  sky: globalThis.sky,
  activateOnAttach: false,
  persistScreenshots: true,
  maxGameSpeed: 1,
  resetAfterLostLives: 20,
  minimumWaveHorizon: 3,
});

await game.attach();
const observation = await game.observe();
observation.captureArtifacts;
```

Captures and the journal are written beside the module under its `captures/` directory. Treat them as local run data; they are not part of this public source package.

## Important limits

- The module does not implement OCR or computer vision for the game HUD. An image is not yet a semantic game-state readback; visible fields must be interpreted and submitted through `recordReadback`.
- No game simulator or autonomous strategy is included. Tower effectiveness and synergy require evidence from comparable runs; a damage multiplier alone does not establish kills or survival.
- The control routines are experimental. A single successful capture does not validate tactical decisions or continuous gameplay.
- A minimized window may not yield an image. UI Automation can return only the application frame, without text rendered inside the game.
- The module does not read process memory, inject code, or transmit captured images.

This is an implementation artifact, not evidence for or against a mathematical claim in PSI.

