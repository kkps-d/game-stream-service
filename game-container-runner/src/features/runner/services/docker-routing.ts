import type { GameDocker } from '../types/docker.ts';

export function routeDockerGames(
  primary: GameDocker,
  overrides: ReadonlyMap<string, GameDocker>,
): GameDocker {
  const engines = new Set([primary, ...overrides.values()]);
  const owners = new Map<string, GameDocker>();

  function remember(id: string, engine: GameDocker) {
    if (owners.has(id) && owners.get(id) !== engine) {
      throw new Error('The Docker engines returned a duplicate container ID.');
    }
    owners.set(id, engine);
    return id;
  }

  function owner(id: string) {
    const engine = owners.get(id);
    if (!engine) throw new Error('The container has no known Docker engine.');
    return engine;
  }

  return {
    async inventory() {
      const inventories = await Promise.all(
        Array.from(engines, async (engine) => {
          const games = await engine.inventory();
          for (const game of games) remember(game.dockerId, engine);
          return games;
        }),
      );
      return inventories.flat();
    },
    async create(game, launch) {
      const engine = overrides.get(game.gameId) ?? primary;
      return remember(await engine.create(game, launch), engine);
    },
    async start(id, launch) {
      await owner(id).start(id, launch);
    },
    async remove(id) {
      await owner(id).remove(id);
      owners.delete(id);
    },
    async ready(id) {
      return owner(id).ready(id);
    },
  };
}
