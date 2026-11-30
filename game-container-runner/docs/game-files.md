# External game files

Keep Docker and player volumes on the internal drive. Install a large game once
on another mounted filesystem, then share its directory read-only between player
containers. Each player keeps a separate internal save volume, including Wine
state, settings, saves, and caches. No game files are copied at session startup.

## Configure

Set a JSON map in the runner environment (`.env` or its service EnvironmentFile):

```dotenv
RUNNER_GAME_FILES='{"holocure":"/srv/games/holocure","wc3":"/srv/games/wc3","cyberpunk2077":"/mnt/games/cyberpunk2077"}'
```

Paths are absolute directories on the Docker host. Files must be readable by
player UID 1000. Spaces, commas, and quotes
are supported. The runner resolves each directory and checks the profile's
required files before creating a container. A missing drive, missing setting,
or incomplete directory fails that launch without creating an empty mount source.
Other configured games remain usable. Restart the runner after changing the map.

The operating system must mount the drive at the configured path before launch.
Use the same mount path after reboot; the runner does not mount disks itself.
Do not put mutable settings or caches in the shared game directory.

For Warcraft III, point `wc3` at the extracted classic 1.26 game directory.
The runner checks `war3.exe`, `game.dll`, `war3.mpq`, `War3x.mpq`, and
`War3Patch.mpq`, then mounts it read-only at `/opt/wc3`. The launcher copies
missing files into each player's `/home/player/.wine-wc3/game` so saves,
custom maps, and replays remain writable and survive Stop. Allow up to three
minutes for first-time copying and Wine setup.

## Prepare a game

In the sibling containerz checkout:

1. Build a runtime image containing the streamer, game launcher, and runtime
   dependencies. It should launch from a fixed game directory and direct all
   player-specific writes to its save directory.
2. Use an already verified installed image to export the game once:

   ```sh
   bash scripts/export-game-files.sh containerz/my-game:dev \
     /opt/my-game /mnt/games/my-game
   cd /mnt/games/my-game
   sha256sum -c .containerz-files.sha256
   ```

   The export destination must not exist; its parent must be writable. The
   script copies through Docker's API into a staging directory, records file
   checksums, then publishes the completed directory. It honors `DOCKER_HOST`
   when exporting from another local engine.

3. Add the game's normal runner profile with its runtime image, save directory,
   and `gameFiles: { path: '/opt/my-game', requiredFiles: ['Game.exe'] }`.
   Include essential content files in `requiredFiles` as appropriate. The same
   launch code handles every profile with external files.
4. Add its host directory to `RUNNER_GAME_FILES` and restart the runner.

For Cyberpunk, build `bash images/cyberpunk2077/build.sh --runtime`; its runner
profile mounts the installed payload at `/opt/cyberpunk2077`. Keep its native
DXVK/VKD3D DLLs beside the executable in that payload. The runtime image retains
the clean new-player template; existing player volumes are never overwritten.

## Migrating existing profiles

Stop the affected game before copying its player volume. Create an empty volume
with the same name in the main engine, preserve ownership, permissions, symlinks,
and extended attributes, and verify the copy before switching over. Never merge
an existing non-empty destination automatically. Keep the old volume until the
replacement has been tested. Mount only the game payload from the external drive;
all player volumes belong to the main engine.
