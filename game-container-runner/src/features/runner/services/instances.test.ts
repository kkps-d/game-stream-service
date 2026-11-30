import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { setImmediate as idle } from 'node:timers/promises';
import type { RunnerCommand } from '../../../../../protocol/runner.ts';
import type { DockerGame, GameDocker, GameTarget } from '../types/docker.ts';
import { createDocker } from './docker.ts';
import { gameProfiles } from './games.ts';
import { createGameInstances } from './instances.ts';

const target = { version: 4, gameId: 'openarena', profileId: 'user-1' } as const;
function play() {
  return { ...target, type: 'play', instanceId: randomUUID() } as const;
}

function stop(instanceId: string, profileId: string = target.profileId): RunnerCommand {
  return { ...target, type: 'stop', profileId, instanceId };
}

function fakeDocker() {
  const containers = new Map<string, DockerGame>();
  const created: GameTarget[] = [];
  const started: string[] = [];
  const removed: string[] = [];
  const ready = new Set<string>();
  const docker: GameDocker = {
    async inventory() {
      return Array.from(containers.values(), (container) => ({ ...container }));
    },
    async create(game) {
      created.push(game);
      const dockerId = 'docker-' + game.id;
      containers.set(dockerId, {
        ...game,
        dockerId,
        status: 'created',
        exitCode: 0,
        startedAt: NaN,
      });
      return dockerId;
    },
    async start(dockerId) {
      started.push(dockerId);
      const container = containers.get(dockerId)!;
      container.status = 'running';
      container.startedAt = Date.now();
    },
    async remove(dockerId) {
      removed.push(dockerId);
      containers.delete(dockerId);
    },
    async ready(dockerId) {
      return ready.has(dockerId);
    },
  };
  return { docker, containers, created, started, removed, ready };
}

await test('deduplicates Play, cancels startup and ignores stale or foreign Stop', async () => {
  const { docker, created, started, removed, ready } = fakeDocker();
  const release = Promise.withResolvers<void>();
  const create = docker.create;
  docker.create = async (game) => {
    await release.promise;
    return create(game);
  };
  const runner = createGameInstances(docker);
  await runner.reconcile();

  const command = play();
  runner.dispatch(command);
  const first = runner.snapshot()!.containers[0];
  assert.equal(first.state, 'starting');
  assert.equal(first.id, command.instanceId);
  runner.dispatch(play());
  runner.dispatch(stop(first.id));
  assert.equal(runner.snapshot()!.containers[0].state, 'stopping');
  release.resolve();
  await idle();
  assert.equal(created.length, 1);
  assert.deepEqual(started, []);
  assert.deepEqual(removed, ['docker-' + first.id]);
  assert.deepEqual(runner.snapshot()!.containers, []);

  runner.dispatch(play());
  const second = runner.snapshot()!.containers[0];
  assert.notEqual(second.id, first.id);
  runner.dispatch(stop(first.id));
  runner.dispatch(stop(second.id, 'user-2'));
  runner.dispatch({ ...play(), profileId: 'user-2' });
  await idle();
  await runner.reconcile();
  assert.deepEqual(
    runner.snapshot()!.containers.map(({ state }) => state),
    ['starting', 'starting'],
  );
  for (const id of started) ready.add(id);
  await runner.reconcile();
  assert.deepEqual(
    runner.snapshot()!.containers.map(({ state }) => state),
    ['running', 'running'],
  );
  runner.dispatch(play());
  runner.dispatch(stop(second.id));
  await idle();
  assert.equal(created.length, 3);
  assert.deepEqual(
    runner.snapshot()!.containers.map(({ profileId }) => profileId),
    ['user-2'],
  );
});

await test('recovers live containers after restart and tracks Docker outages, exits and removals', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const { docker, containers, started, ready } = fakeDocker();
  const first = createGameInstances(docker);
  await first.reconcile();
  first.dispatch(play());
  await idle();
  ready.add(started[0]);
  await first.reconcile();

  const recovered = createGameInstances(docker);
  await recovered.reconcile();
  assert.deepEqual(recovered.snapshot(), first.snapshot());

  const inventory = docker.inventory;
  docker.inventory = async () => {
    throw new Error('Docker connection lost');
  };
  await recovered.reconcile();
  assert.equal(recovered.snapshot(), null);
  docker.inventory = inventory;
  const crashed = containers.get(started[0])!;
  crashed.status = 'exited';
  crashed.exitCode = 1;
  await recovered.reconcile();
  assert.equal(recovered.snapshot()!.containers[0].state, 'failed');
  assert(recovered.snapshot()!.containers[0].error);
  containers.delete(started[0]);
  await recovered.reconcile();
  assert.deepEqual(recovered.snapshot()!.containers, []);
});

await test('cleans up a normal exit and permits a new launch', async () => {
  const { docker, containers, started, ready, removed } = fakeDocker();
  const runner = createGameInstances(docker);
  await runner.reconcile();
  const launch = play();
  runner.dispatch(launch);
  await idle();
  const first = started[0];
  ready.add(first);
  await runner.reconcile();
  assert.equal(runner.snapshot()!.containers[0].state, 'running');

  containers.get(first)!.status = 'exited';
  await runner.reconcile();
  assert.deepEqual(runner.snapshot()!.containers, []);
  assert.deepEqual(removed, [first]);

  const replay = play();
  runner.dispatch(replay);
  await idle();
  assert.equal(runner.snapshot()!.containers[0].id, replay.instanceId);
  const second = started[1];
  containers.get(second)!.status = 'exited';

  const recovered = createGameInstances(docker);
  await recovered.reconcile();
  assert.deepEqual(recovered.snapshot()!.containers, []);
  assert.deepEqual(removed, [first, second]);
});

await test('reports launch and readiness failures and allows a fresh instance on retry', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const { docker, created, removed } = fakeDocker();
  const create = docker.create;
  docker.create = async () => {
    throw new Error('Raw diagnostics that belong in the runner log');
  };
  const runner = createGameInstances(docker, 0);
  await runner.reconcile();
  runner.dispatch(play());
  await idle();
  await runner.reconcile();

  const failed = runner.snapshot()!.containers[0];
  assert.deepEqual(
    { state: failed.state, error: failed.error },
    {
      state: 'failed',
      error: 'OpenArena could not start. Try Play again.',
    },
  );
  docker.create = create;
  runner.dispatch(play());
  await idle();
  await runner.reconcile();
  const timeout = runner.snapshot()!.containers[0];
  assert.notEqual(timeout.id, failed.id);
  assert.equal(timeout.state, 'failed');
  assert.match(timeout.error ?? '', /did not become ready/);

  runner.dispatch(play());
  await idle();
  assert.equal(created.length, 2);
  assert.deepEqual(removed, ['docker-' + timeout.id]);
});

await test('advertises the current catalog and keeps game instances separate for one player', async () => {
  const { docker, started, ready } = fakeDocker();
  const create = docker.create;
  docker.create = async (game, launch) => {
    if (game.gameId === 'minecraft-1-21-11') assert.equal(launch?.username, 'some_player');
    return create(game);
  };
  const runner = createGameInstances(docker);
  await runner.reconcile();
  assert.deepEqual(runner.snapshot()!.games, [
    { id: 'openarena', title: 'OpenArena' },
    { id: 'minecraft-1-21-11', title: 'Minecraft 1.21.11' },
    { id: 'holocure', title: 'HoloCure' },
    { id: 'wc3', title: 'Warcraft III: The Frozen Throne' },
    { id: 'witcher3', title: 'The Witcher 3: Wild Hunt' },
    { id: 'cyberpunk2077', title: 'Cyberpunk 2077' },
  ]);

  runner.dispatch({ ...play(), gameId: 'minecraft' });
  const commands = runner.snapshot()!.games.map(({ id }) => ({ ...play(), gameId: id }));
  for (const command of commands) {
    runner.dispatch(
      command.gameId === 'minecraft-1-21-11' ? { ...command, username: 'some_player' } : command,
    );
  }
  await idle();
  for (const id of started) ready.add(id);
  const recovered = createGameInstances(docker);
  await recovered.reconcile();
  assert.equal(recovered.snapshot()!.containers.length, 6);
  assert(recovered.snapshot()!.containers.every(({ state }) => state === 'running'));

  const [openArena, minecraft] = commands;
  recovered.dispatch({ ...minecraft, type: 'stop', instanceId: openArena.instanceId });
  assert.equal(recovered.snapshot()!.containers.length, 6);
  assert(recovered.snapshot()!.containers.every(({ state }) => state === 'running'));
  recovered.dispatch({ ...minecraft, type: 'stop' });
  await idle();
  assert.deepEqual(
    recovered.snapshot()!.containers.map(({ gameId }) => gameId),
    ['openarena', 'holocure', 'wc3', 'witcher3', 'cyberpunk2077'],
  );
});

await test('uses Minecraft login names or stable fallbacks with account-keyed saves', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'game-runner-docker-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'docker'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = [directory, path].join(delimiter);
  context.after(() => {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  });

  const docker = createDocker('local', [], 'none');
  for (const [gameId, profileId, username, expected] of [
    ['minecraft-1-21-11', 'user-36', 'p_10', 'p_10'],
    ['minecraft-1-21-11', 'user-36', 'some.player', 'P_10'],
    ['minecraft-1-21-11', 'user-37', 'some-player', 'P_11'],
    ['minecraft-1-21-11', 'user-36', 'a'.repeat(17), 'P_10'],
    ['minecraft-1-21-11', 'user-36', undefined, 'P_10'],
    ['openarena', 'user-36', 'some_player', undefined],
  ] as const) {
    const args = (await docker.create({ id: randomUUID(), gameId, profileId }, { username })).split(
      '\n',
    );
    assert.equal(
      args.find((arg) => arg.startsWith('MINECRAFT_OFFLINE_NAME=')),
      expected && `MINECRAFT_OFFLINE_NAME=${expected}`,
    );
    assert(
      args.some((arg) =>
        arg.startsWith(`type=volume,src=game-stream-local-${profileId}-${gameId}-saves,`),
      ),
    );
    if (gameId === 'minecraft-1-21-11') {
      assert.equal(args[args.indexOf('--cpus') + 1], '4');
      assert.equal(args[args.indexOf('--memory') + 1], '4096m');
      assert.equal(args[args.indexOf('--memory-swap') + 1], '4096m');
      assert(args.includes('MINECRAFT_MAX_HEAP_MIB=2048'));
    } else {
      assert(!args.includes('--cpus'));
      assert(!args.includes('--memory'));
    }
  }
});

await test('mounts configured game files read-only while keeping independent player volumes', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'runner-game-files-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const log = join(directory, 'docker-calls');
  await writeFile(
    join(directory, 'docker'),
    '#!/bin/sh\nprintf called >> "$RUNNER_TEST_DOCKER_LOG"\nprintf "%s\\n" "$@"\n',
    { mode: 0o700 },
  );
  const path = process.env.PATH;
  const previousLog = process.env.RUNNER_TEST_DOCKER_LOG;
  process.env.PATH = [directory, path].join(delimiter);
  process.env.RUNNER_TEST_DOCKER_LOG = log;
  context.after(() => {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    if (previousLog === undefined) delete process.env.RUNNER_TEST_DOCKER_LOG;
    else process.env.RUNNER_TEST_DOCKER_LOG = previousLog;
  });

  const directories = new Map<string, string>();
  for (const gameId of ['holocure', 'cyberpunk2077']) {
    const source = join(directory, 'USB SSD, "games"', gameId);
    const profile = gameProfiles.get(gameId)!;
    for (const file of profile.gameFiles!.requiredFiles) {
      const parts = file.split('/');
      parts.pop();
      await mkdir(join(source, ...parts), { recursive: true });
      await writeFile(join(source, file), 'game data');
    }
    directories.set(gameId, source);
  }
  const docker = createDocker('test', [], 'none', directories);
  for (const [gameId, source] of directories) {
    const profile = gameProfiles.get(gameId)!;
    const args = (await docker.create({ id: randomUUID(), gameId, profileId: 'user-9' })).split(
      '\n',
    );
    assert(
      args.includes(
        `type=bind,"src=${source.replaceAll('"', '""')}",dst=${profile.gameFiles!.path},readonly`,
      ),
    );
    assert(
      args.includes(
        `type=volume,src=game-stream-test-user-9-${gameId}-saves,dst=${profile.savePath}`,
      ),
    );
    assert.equal(args.at(-1), profile.image);
  }
  await writeFile(log, '');
  const missing = createDocker('test', [], 'none');
  const target = { id: randomUUID(), gameId: 'cyberpunk2077', profileId: 'user-9' };
  await assert.rejects(missing.create(target), /RUNNER_GAME_FILES/);
  await rm(join(directories.get('cyberpunk2077')!, 'bin/x64/Cyberpunk2077.exe'));
  await assert.rejects(docker.create(target), /ENOENT/);
  await writeFile(join(directories.get('cyberpunk2077')!, 'bin/x64/Cyberpunk2077.exe'), '');
  await assert.rejects(docker.create(target), /Missing or empty game file/);
  const absentDrive = createDocker(
    'test',
    [],
    'none',
    new Map([['cyberpunk2077', join(directory, 'absent-drive')]]),
  );
  await assert.rejects(absentDrive.create(target), /ENOENT/);
  assert.equal(await readFile(log, 'utf8'), '');
  assert.throws(
    () => createDocker('test', [], 'none', new Map([['unknown-game', directory]])),
    /does not support external/,
  );
});
