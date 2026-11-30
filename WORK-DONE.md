# Completed work

- Added bundled Warcraft III cover art to the player library with source attribution.

- Added Warcraft III: The Frozen Throne (`wc3`) to the runner catalog with
  external game-file validation and a separate persistent Wine profile per player.
  Documented the runtime image and `RUNNER_GAME_FILES` configuration.

- Selected `game-session-service` and `game-container-runner` as the names for the game-specific services.
- Created the repository guidelines and the Express, SQLite, and TypeScript foundation for `game-session-service`.
- Added username/password sessions and separate Vite, React, shadcn/ui, and TanStack Router entry points for players and admins.
- Refactored the game session service around auth features, initialized SQLite through Drizzle, and added dedicated player and admin login routes.
- Scaffolded the game container runner and connected it to the session service over an authenticated WebSocket. Verified catalog snapshots and reconnects on loopback.
- Added simulated OpenArena Play and Stop, stable player profiles, and state recovery after reconnect and API restart.
- Adopted shared shadcn forms, cards, and feedback in the player and admin panels, and enabled component previews through the frontend npm workspace.
- Connected OpenArena Play and Stop to Docker with per-player saves, GPU selection on the runner, and recovery of live containers after runner restart.
- Added a local coturn relay on an internal Docker bridge. Verified relay-only WebRTC between host and container Chromium, plus rejection of bad and expired credentials.
- Added opt-in private bridge networking for OpenArena. Verified API health and coturn UDP reachability from the game container, loopback-only agent access, and Play and Stop with saves preserved in both network modes.
- Added agent registration over the private bridge with one-time, instance-bound launch tokens. Verified registration and teardown with the rebuilt OpenArena image and tested invalid, expired, and replayed tokens.
- Added owner-only stream signaling and short-lived TURN credentials. The registered agent uses relay-only ICE for game streams.
- Integrated the standalone viewer into the player panel. Verified 720p OpenArena video, non-silent audio, and keyboard and mouse control over TURN, denial for a second account, and viewer teardown on Stop.
- Restored local Firefox streaming by adding a host-only return route inside coturn. Verified initial playback and reconnection in Firefox.
- Made a clean OpenArena quit return to Idle and preserve saves. Verified real in-game Quit, relaunch, and a failed container exit in Firefox.
- Added Minecraft 26.3, Minecraft 1.21.11, and HoloCure to the player catalog with icons and separate save volumes for each game. Verified local streaming and Stop in Firefox.
- Added a VPS Compose project for Caddy HTTPS and coturn. Verified HTTPS routes, secure cookies, runner WSS, and authenticated TURN relay traffic locally.
- Built the responsive Paperback game library with SteamGridDB covers and controls that follow the session state.
- Added authenticated WSS agent registration and a dedicated outbound game bridge policy for VPS testing.
- Deployed the session service, Caddy, and coturn at `games.kkps.dev` with fresh test accounts. Verified trusted HTTPS, secure cookies, runner and agent WSS, launch-token replay rejection, and 720p OpenArena playback over TURN from the VPS. The on-prem game bridge allows only VPS signaling and TURN traffic. The local HTTPS regression passed.
- After the VPS reboot, verified public OpenArena video, non-silent audio, keyboard and mouse input, viewer reconnect, and Stop with saves preserved. Chromium ran on the game host to keep its load off the VPS.
- Rebuilt both Minecraft versions and HoloCure with the WSS-capable agent. Verified 720p streams through the public player panel and save retention on Stop. HoloCure now backs up an incomplete Wine prefix before initializing a fresh one.
- Set runner-launched games to 1080p60. Verified all four Docker launch configurations and decoded 1080p OpenArena video on High through the public viewer.
- Passed authenticated login usernames to both Minecraft versions for new saves. Kept the stable account-ID fallback and preserved existing offline names, UUIDs, and volume keys. Verified session and runner tests, both image builds, and isolated launcher smoke tests.
- Restored the game images’ 720p60 launch defaults during the VPS packet-loss investigation.
- Added opt-in LAN lobbies to the player panel. Verified password-protected joining, Minecraft 26.3 LAN discovery and play over a dedicated bridge with local TURN, outsider isolation, continued playback after leaving, host handoff, and empty-lobby cleanup.
- Deployed LAN lobbies to the VPS. Verified that two Minecraft 26.3 instances streamed over VPS TURN, shared one lobby bridge, and joined the same LAN world.

- Unlisted Minecraft 26.3 and capped 1.21.11 at four CPUs and 4 GiB of RAM with a 2 GiB Java heap. Five concurrent sessions on the RTX 5080 averaged 59.6 encoded FPS each while settled and 57.8–58.1 at 720p or 55.4–55.7 at 1080p while generating terrain together. None hit the RAM cap.

## Game streaming telemetry

- [x] Deploy the local Grafana and Prometheus stack. Verify host and container metrics, lobby inventory, and frame and stream telemetry. See [Telemetry](telemetry/README.md).

## VPS streaming

- [x] Investigate UDP packet loss on the return path from coturn to the player. The user confirmed that their outbound connection caused the packet loss and freezes. Investigation complete.

## Service deployment verification — 2026-11-27

- Verified service revision `05bf79f` with viewer `19c6a80`, including the session
  service and runner builds, six API tests, and twelve runner tests.
- Verified public HTTPS health, current frontend assets, and all seven
  Prometheus targets. Full interactive game playback was not retested.

## Witcher 3 and Cyberpunk 2077 catalog — 2026-11-30

- Added both games with bundled official Steam covers, separate persistent Wine
  profiles, and startup allowances for initial Wine setup.
- Added optional Cyberpunk routing to a local USB Docker engine, including
  lifecycle recovery after runner restart. Other games keep the main engine;
  Cyberpunk does not join LAN lobby networks.
- Added a dedicated VPS-only Cyberpunk bridge and setup script. Verified VPS
  HTTPS access and rejection of host, peer-container, and other Internet access.
- Verified both main menus and keyboard controls through the public VPS viewer
  at 720p60, Cyberpunk viewer reconnection and non-silent audio capture, and Stop
  with player volumes retained. Gameplay beyond the menus was not tested.
- Passed fifteen runner tests, six API tests, twelve viewer tests, telemetry
  tests, service builds, runner lint/type/format checks, and session format checks.
  The unchanged viewer reports two existing lint warnings.

## External game files — 2026-11-30

- Replaced per-game Docker-engine routing with the generic `RUNNER_GAME_FILES`
  directory map and declarative mount paths and required files in game profiles.
  HoloCure and Cyberpunk use the same read-only mount implementation.
- Kept all player volumes on the main Docker engine. Cyberpunk uses its small
  runtime image and an externally mounted installed payload without copying or
  reinstalling game files during launch. Removed the dedicated engine/network
  implementation and documented configuration for future games on other drives.
- Passed fourteen runner tests, lint, type checks, and formatting checks,
  including missing-drive/file rejection and mount/save-volume isolation.
- Verified both games' streamed video and keyboard input through the VPS,
  Cyberpunk native DLL loading, read-only payload access, writable internal player
  state, and settings retention through a warm relaunch. Gameplay beyond menus
  and initial setup screens was not tested.
