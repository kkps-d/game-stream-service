import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DockerGame, GameDocker } from '../types/docker.ts';
import { routeDockerGames } from './docker-routing.ts';

function engine(name: string) {
  const games = new Map<string, DockerGame>();
  const calls: string[] = [];
  const docker: GameDocker = {
    async inventory() {
      return [...games.values()];
    },
    async create(game) {
      const dockerId = `${name}-${game.id}`;
      games.set(dockerId, { ...game, dockerId, status: 'created', exitCode: 0, startedAt: 0 });
      return dockerId;
    },
    async start(id) {
      calls.push('start:' + id);
      games.get(id)!.status = 'running';
    },
    async ready(id) {
      calls.push('ready:' + id);
      return games.get(id)?.status === 'running';
    },
    async remove(id) {
      calls.push('remove:' + id);
      games.delete(id);
    },
  };
  return { docker, games, calls };
}

await test('routes game lifecycle and recovered containers to their owning Docker engine', async () => {
  const primary = engine('primary');
  const usb = engine('usb');
  const overrides = new Map([['cyberpunk2077', usb.docker]]);
  const docker = routeDockerGames(primary.docker, overrides);
  const target = { id: 'instance', profileId: 'user-1' };
  const witcher = await docker.create({ ...target, gameId: 'witcher3' });
  const cyberpunk = await docker.create({ ...target, gameId: 'cyberpunk2077' });
  await docker.start(witcher);
  await docker.start(cyberpunk);
  assert(await docker.ready(cyberpunk));
  assert.deepEqual(primary.calls, ['start:primary-instance']);
  assert.deepEqual(usb.calls, ['start:usb-instance', 'ready:usb-instance']);

  const recovered = routeDockerGames(primary.docker, overrides);
  assert.equal((await recovered.inventory()).length, 2);
  assert(await recovered.ready(cyberpunk));
  await recovered.remove(cyberpunk);
  assert.equal(usb.games.size, 0);
  assert.equal(primary.games.size, 1);
  await recovered.remove(witcher);
  assert.equal(primary.games.size, 0);
  await assert.rejects(recovered.start('unknown'), /no known Docker engine/);
});

await test('does not report a partial inventory when an engine is unavailable', async () => {
  const primary = engine('primary');
  const usb = engine('usb');
  usb.docker.inventory = async () => {
    throw new Error('USB engine unavailable');
  };
  const docker = routeDockerGames(primary.docker, new Map([['cyberpunk2077', usb.docker]]));
  await assert.rejects(docker.inventory(), /USB engine unavailable/);
});
