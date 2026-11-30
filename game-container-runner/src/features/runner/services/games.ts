interface GameDefinition {
  title: string;
  image: string;
  savePath: string;
  readinessMs: number;
  offlineName?: true;
  resources?: { cpus: number; memoryMiB: number };
  javaHeapMiB?: number;
  gameFiles?: { path: string; requiredFiles: readonly string[] };
}

export const gameProfiles: ReadonlyMap<string, GameDefinition> = new Map<string, GameDefinition>([
  [
    'openarena',
    {
      title: 'OpenArena',
      image: 'containerz/openarena:dev',
      savePath: '/home/player/.openarena',
      readinessMs: 20_000,
    },
  ],
  [
    'minecraft-1-21-11',
    {
      title: 'Minecraft 1.21.11',
      image: 'containerz/minecraft:1.21.11',
      savePath: '/home/player/.local/share/PineconeMC',
      readinessMs: 60_000,
      offlineName: true,
      resources: { cpus: 4, memoryMiB: 4096 },
      javaHeapMiB: 2048,
    },
  ],
  [
    'holocure',
    {
      title: 'HoloCure',
      image: 'containerz/holocure:dev',
      savePath: '/home/player/.wine-holocure',
      readinessMs: 60_000,
      gameFiles: { path: '/opt/holocure', requiredFiles: ['HoloCure.exe', 'data.win'] },
    },
  ],
  [
    'wc3',
    {
      title: 'Warcraft III: The Frozen Throne',
      image: 'containerz/wc3:dev',
      savePath: '/home/player/.wine-wc3',
      readinessMs: 180_000,
      gameFiles: {
        path: '/opt/wc3',
        requiredFiles: ['war3.exe', 'game.dll', 'war3.mpq', 'War3x.mpq', 'War3Patch.mpq'],
      },
    },
  ],
  [
    'witcher3',
    {
      title: 'The Witcher 3: Wild Hunt',
      image: 'containerz/witcher3:dev',
      savePath: '/home/player/.wine-witcher3',
      readinessMs: 180_000,
    },
  ],
  [
    'cyberpunk2077',
    {
      title: 'Cyberpunk 2077',
      image: 'containerz/cyberpunk2077:runtime',
      savePath: '/home/player/.wine-cyberpunk2077',
      gameFiles: {
        path: '/opt/cyberpunk2077',
        requiredFiles: [
          'bin/x64/Cyberpunk2077.exe',
          'archive/pc/content/basegame_1_engine.archive',
          'bin/x64/dxgi.dll',
          'bin/x64/d3d12.dll',
          'bin/x64/d3d12core.dll',
        ],
      },
      readinessMs: 180_000,
    },
  ],
]);
