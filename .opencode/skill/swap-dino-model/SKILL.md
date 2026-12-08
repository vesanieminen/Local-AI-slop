---
name: swap-dino-model
description: Replace or upgrade a 3D character model in the Dino Brawl 3D example (examples/dinobrawl-3d) — swapping a species' .glb, integrating a skinned GLB that ships its own animation clips, or adding a new species. Use whenever a .glb is dropped for Dino Brawl 3D, a model/asset swap or rigged-model issue comes up there, or clip animation (AnimationMixer, MODEL_FIX, clips like idle/walk/run/attack) is at stake — even when the ask is just "try this model in place of X".
---

# Swapping a model in Dino Brawl 3D

`examples/dinobrawl-3d` ships one GLB per species (`assets/<key>.glb`,
`ASSET` maps a key to a shared file) and animates **two incompatible ways**.
Diagnose which regime the incoming GLB belongs to *before* touching code.

## 1. Diagnose the GLB first

Parse the JSON chunk (a ~30-line node script: GLB = 12-byte header + chunks,
0x4E4F534A = JSON) and report per file: meshes, materials (textures?
vertex-color attrs?), skin/bone count, animation clip names + durations,
triangles. Then measure in-browser (Playwright + `vendor/GLTFLoader.js` on a
tiny served page — GLTFLoader needs a real browser for image decode):

- **bind-pose bounding box** — feet must sit at y≈0, note height/length;
- **facing axis** — head side of the longest axis (e.g. average XZ of the
  top few % of mesh vertices = the skull). The game expects **forward = +X**
  (yaw 0 walks +x).

Regimes:

- **Procedural rig** (most of the roster): rigid meshes named
  `thighL/shinL/head/jaw/tail1…`, no animations. `poseChar()` writes joint
  rotations each frame; the model must keep that exact naming or it freezes.
- **Clip-driven** (skinned, has `animations[]`): plays its own clips through
  a THREE `AnimationMixer`. The game looks clips up **by name** — it needs
  `idle/walk/run/attack/hit/jump/death` (death/jump optional but cheap to
  demand from the exporter). No joint naming applies; do not also pose it
  procedurally.

## 2. Size and facing via MODEL_FIX (never edit the GLB)

`MODEL_FIX={key:{rotY,s}}` in index.html holds a permanent yaw + scale per
clip-driven species; it lives on a wrapper group between `root` (yaw) and
`model`, so the game's own model resets (`model.rotation.set(0,0,0)`,
`model.scale.set(s,s,s)` in resetEnemy/revive) stay harmless.

Match the old asset's gameplay box, not raw units: measure the old GLB's
bbox × its `SPECIES[key].scale` (e.g. old raptor 2.04 tall × 0.72 → target
1.47) and pick `s` so `bindHeight × scale × s` equals it. `ch.tall/len` feed
camera framing, hitboxes and saddle heights — keep them close. For facing:
rotY = +π/2 maps bind +Z forward to +X. Verify with the `boneBox()` probe:
long span on X, feet ≈ ground.

## 3. Integration points in index.html

- `loadSpecies` caches `{scene, clips: g.animations}`.
- `makeChar`: clip models **must** clone via `SkeletonUtils.clone`
  (vendored) — `proto.clone(true)` leaves every extra copy bound to the
  first skeleton (packs and Raptor Winter spawn many raptors!). Material
  clone: set `vertexColors` only `if(o.geometry.attributes.color)` —
  forcing it renders a textured/skinned mesh **black**.
- Per char: `ch.mixer = new THREE.AnimationMixer(model)`, `ch.act[name]`
  actions, a `finished` listener handing one-shots back to the gait.
- `poseChar` dispatches to `poseClips` first (`if(ch.mixer)`), which must
  also run the timers the procedural path decayed (`strikeT/roarT/stompT/
  spinT/goreT/flareT`) — skipping this latches `attack` forever (real bug).
- Gait picks live in `baseClip` (speed thresholds **with hysteresis** so the
  walk/run boundary never chatters); `CLIP_TS` compresses one-shot clips
  into the game's attack windows (attack clip 1.96 s plays ~0.55 s ≈ ts 2.4).
- Gameplay hooks: `mountHost` → jump clip hold; `unmountRider` flung →
  hit clip; death plays once with `clampWhenFinished` and respawn resets.
- Probes for tests: `clips()`, `boneBox()`, `boneMotion()` (bone travel
  between calls proves the skin actually moves).

## 4. Verify

- `node verify.mjs` — the per-species body loop takes a clip branch for
  mixer models: assert the clip set loaded, one is playing, and
  `boneMotion() > 0.02`. Extend it for any new species.
- Pixel-proof animation is on screen: two ~200 ms-apart screenshot crops of
  the hero region (pngjs diff) — idle ≈ ~1% churn, running ≈ ~15–20%.
- **The suite has pre-existing timing flakes** (venom AI, pad menu apply,
  mount gallop/saddle, ridgeline peak counts) that fail 1–3 random checks
  per run on untouched `main`. When a check fails, grep whether it touches
  your files; if not, baseline `main` in a worktree before blaming the swap
  (remove the worktree afterwards).
- The user's dropped source `.glb` is the *same bytes* as the asset — never
  commit a second copy; the old model lives in git history.

## 5. Asset budget for what's coming

Keep ≤1 MB per GLB: **1024×1024 RGB JPEG skin q~85** (PNG costs 10× the
download; in-VRAM cost is dimensions² × 4 regardless of format — 2K RGBA
= 16 MB/species), rotation-only skeletal channels at export (TRS-keyed
exports bloat JSON ~3×), ≤60–64 bones (WebGL1 uniform margin).

## Known follow-ups

`assets/select/<key>.png` pick cards and `tools/cardshot.mjs` are
vertex-color only — a textured/skinned swap leaves the card stale; regenerating
cards (or extending cardshot to sample textures) is a separate change, flag it.
