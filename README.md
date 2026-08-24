# MURK

A first-person underwater survival horror game built with Three.js. One diver enters a drowned freshwater landscape to recover evidence of something far too large for the lake. This revised web build adds a restrained camcorder-style grade, higher-resolution antialiased rendering, a continuous bobbing waterline the diver can surface through, stable dense over-water fog, terrain-conforming drowned roads, and a creature that stays secluded for its opening minute before fleeing direct sight or unwanted proximity.

The world, creature, effects, map illustrations, and true-grid pixel icon are generated in code. Creature calls use the supplied, conservatively cleaned WAV recordings; suit, water, breath, and interaction sounds remain procedural.

## Controls

- `WASD` swim; mouse or arrow keys look
- `Space` jump from the boat, then rise
- `Shift` descend
- `F` raise or stow the carried floodlight
- `L` main lamp
- `Q` raise or stow the camera
- `E` camera shutter (while the camera is raised)
- `M` raise or fold the field map
- `C` hold breath
- `G` directional sonar ping
- `X` take evidence
- `R` deploy a sinking marker light
- `B` emergency air boost
- `Esc` pause the game and all audio; use Continue to resume

Restart resets the dive in place and returns the player to the boat without leaving the pause menu active.

## Run locally

```bash
pnpm install
pnpm dev
```

Build the hosted version with `pnpm build`.

## Installable PWA

MURK includes a web app manifest, maskable and Apple app icons, and an offline service worker. Build the standalone static PWA with:

```bash
pnpm build:pwa
```

The deployable static files are written to `pwa-dist/`.

## Publish with GitHub Pages

The repository includes `.github/workflows/deploy-pwa.yml`. Push the project to a GitHub repository, then choose **GitHub Actions** as the Pages source in the repository settings. Pushes to `main` build and publish the standalone PWA automatically.

The Sites build and GitHub Pages PWA share the same game source, controls, procedural visuals, and spatialized audio library.
