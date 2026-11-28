# PSI–Infinitode 2: observation and task-memory prototype

**Artifact ID:** `PSI-INFINITODE-OBSERVATION-01`  
**Status:** experimental software; observation path manually exercised; semantic HUD parsing and autonomous gameplay are not implemented  
**Review status:** `IMPLEMENTATION_ONLY`  
**Disclosure:** `PUBLIC` — this note, the controller source and its usage guide only. Local screenshots, run journals, account data and gameplay traces are excluded.

## Question

Can a task-specific control loop reduce repeated reconstruction by keeping a persistent record of observations, decisions, actions and confirmed outcomes?

The experiment uses Infinitode 2 as a concrete interactive task. It does not treat a game result as a test of PSI's mathematical validity.

## Implemented scope

The prototype attaches to the running Windows game window through Codex Computer Use, archives image captures locally, fingerprints them, and appends observation and control events to a JSONL journal. It represents game state through explicit readbacks instead of silently inferring semantic values from pixels. Its action interface is limited to one input followed by a new observation and confirmation.

The current source fixes a process-discovery failure mode: Windows may expose the live executable as a process entry while the Steam catalog entry remains marked as not running.

## Evidence and limits

The read-only attach-and-capture path has been exercised on a local instance. The observed UI Automation tree did not expose the rendered game HUD, so the image remains the source for visual interpretation. The saved screenshot and local run journal are deliberately not included in the repository.

No OCR/CV parser, complete tower catalog, battle simulator, or autonomous planner has been validated. A screenshot does not establish wave composition, tower level, perk activation, target policy, kills or causal synergy. Those fields remain unknown until explicitly read and recorded with evidence.

## Next bounded steps

1. Build a versioned tower/perk catalog from verified tooltips and game assets, preserving source and confidence.
2. Calibrate fixed screen regions for the HUD, tower panel, perk choices and upcoming-wave panel.
3. Measure recognition errors on labeled screenshots; leave ambiguous fields `UNKNOWN`.
4. Replay recorded state transitions offline before enabling any longer control sequence.

The controller is a local interaction prototype. Passing an attachment or capture check is not a system-level success, a gameplay result, or a PSI theorem result.

