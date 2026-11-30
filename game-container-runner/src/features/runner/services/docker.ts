import { isIPv4 } from 'node:net';
import { lobbyIdPattern } from '../../../../../protocol/lobbies.ts';
import type { LobbyDocker, LobbyNetwork } from './lobbies.ts';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { DockerGame, GameDocker, GameTarget } from '../types/docker.ts';
import { gameProfiles } from './games.ts';
import { prepareSnapshots, removeSnapshots } from '../../../../../telemetry/snapshots.ts';

const exec = promisify(execFile);
const runnerLabel = 'io.game-stream.runner';
const profileLabel = 'io.game-stream.profile';
const gameLabel = 'io.game-stream.game';
const instanceLabel = 'io.game-stream.instance';
const agentPort = '8080';
const lobbyLabel = 'io.game-stream.lobby';
const networkHelper = 'game-stream/lobby-network:dev';
const readyFile = '/run/game-stream-network/ready';
const lobbyName = (runnerId: string, lobbyId: string) => `game-stream-${runnerId}-lobby-${lobbyId}`;
const networkArgs = (network: string, device: string) => [
  '--network',
  `name=${network},gw-priority=${device === 'stream0' ? 1 : 0},driver-opt=com.docker.network.endpoint.ifname=${device}`,
];

interface ContainerInfo {
  Id: string;
  Name: string;
  Config: { Labels: Record<string, string> | null };
  NetworkSettings: { Networks: Record<string, { NetworkID: string }> | null };
  State: { Status: string; ExitCode: number; StartedAt: string; Running: boolean; Pid?: number };
}

async function runDocker(args: string[], timeout = 10_000, env?: NodeJS.ProcessEnv) {
  const { stdout } = await exec('docker', args, { timeout, env });
  return stdout.trim();
}

export async function resolveDockerNetwork(
  name?: string,
  vps = false,
  engine?: { host: string; bridge: string },
): Promise<string> {
  if (!name) return 'none';

  const details = await runDocker([
    ...(engine ? ['--host', engine.host] : []),
    'network',
    'inspect',
    '--format',
    '{{.Driver}} {{.Internal}} {{.ID}} {{index .Options "com.docker.network.bridge.name"}} {{.EnableIPv6}}',
    name,
  ]).catch((error: unknown) => {
    throw new Error(
      `Could not inspect RUNNER_DOCKER_NETWORK=${name}. Check that Docker is reachable and the network exists.`,
      { cause: error },
    );
  });
  const [driver, internal, id, bridgeName, ipv6] = details.split(' ');
  if (vps) {
    if (
      driver !== 'bridge' ||
      internal !== 'false' ||
      !id ||
      bridgeName !== (engine?.bridge ?? 'br-game-vps') ||
      ipv6 !== 'false'
    ) {
      throw new Error(
        `VPS games require the IPv4 Docker bridge ${engine?.bridge ?? 'br-game-vps'}.`,
      );
    }
  } else if (driver !== 'bridge' || internal !== 'true' || !id) {
    throw new Error(`RUNNER_DOCKER_NETWORK=${name} must be an internal Docker bridge.`);
  }
  return id;
}

function containerMissing(error: unknown) {
  const failure = error as { stderr?: string };
  return (
    typeof failure?.stderr === 'string' && /No such (?:container|object):/i.test(failure.stderr)
  );
}

async function inspectContainer(id: string, host?: string): Promise<ContainerInfo | null> {
  try {
    return JSON.parse(
      await runDocker([
        ...(host ? ['--host', host] : []),
        'container',
        'inspect',
        '--format',
        '{{json .}}',
        id,
      ]),
    ) as ContainerInfo;
  } catch (error) {
    if (containerMissing(error)) return null;
    throw error;
  }
}

export function createDocker(
  runnerId: string,
  gpuArgs: string[],
  network: string,
  holocureGameDir?: string,
  vps?: { ip: string; origin: string },
  lobbyStreaming?: { ip: string; port: string; agentIp: string },
  telemetryDirectory?: string,
  dockerHost?: string,
): GameDocker & { lobbyNetworks: LobbyDocker; countLobbyNetworks(): Promise<number> } {
  const docker = (args: string[], timeout?: number, env?: NodeJS.ProcessEnv) =>
    runDocker([...(dockerHost ? ['--host', dockerHost] : []), ...args], timeout, env);
  const inspect = (id: string) => inspectContainer(id, dockerHost);
  const owner = `${runnerLabel}=${runnerId}`;
  const name = (game: Pick<GameTarget, 'profileId' | 'gameId'>) =>
    `game-stream-${runnerId}-${game.profileId}-${game.gameId}`;

  function own(container: ContainerInfo): DockerGame | null {
    const labels = container.Config.Labels;
    const id = labels?.[instanceLabel];
    const profileId = labels?.[profileLabel];
    const gameId = labels?.[gameLabel];
    if (
      labels?.[runnerLabel] !== runnerId ||
      !gameId ||
      !gameProfiles.has(gameId) ||
      !profileId ||
      !/^user-[1-9][0-9]*$/.test(profileId) ||
      !id ||
      !/^[\da-f-]{36}$/i.test(id) ||
      container.Name !== '/' + name({ gameId, profileId })
    ) {
      return null;
    }
    return {
      id,
      gameId,
      profileId,
      dockerId: container.Id,
      status: container.State.Status,
      exitCode: container.State.ExitCode,
      startedAt: Date.parse(container.State.StartedAt),
      pid: container.State.Pid,
    };
  }

  async function ownedContainers() {
    const ids = await docker([
      'container',
      'ls',
      '--all',
      '--no-trunc',
      '--filter',
      `label=${owner}`,
      '--format',
      '{{.ID}}',
    ]);
    if (!ids) return [];
    return (await Promise.all(ids.split('\n').map(inspect))).flatMap((container) => {
      const game = container && own(container);
      return game && container ? [{ game, container }] : [];
    });
  }

  const lobbyNetworks: LobbyDocker = {
    async inventory() {
      const ids = await docker([
        'network',
        'ls',
        '--no-trunc',
        '--filter',
        `label=${owner}`,
        '--filter',
        `label=${lobbyLabel}`,
        '--format',
        '{{.ID}}',
      ]);
      if (!ids) return [];
      const networks = JSON.parse(await docker(['network', 'inspect', ...ids.split('\n')])) as {
        Id: string;
        Name: string;
        Driver: string;
        Internal: boolean;
        EnableIPv6: boolean;
        Labels: Record<string, string>;
        Options: Record<string, string>;
      }[];
      const containers = await ownedContainers();
      return networks.map((network): LobbyNetwork => {
        const lobbyId = network.Labels[lobbyLabel];
        if (
          !lobbyIdPattern.test(lobbyId) ||
          network.Labels[runnerLabel] !== runnerId ||
          network.Name !== lobbyName(runnerId, lobbyId) ||
          network.Driver !== 'bridge' ||
          network.Internal ||
          network.EnableIPv6 ||
          network.Options['com.docker.network.bridge.inhibit_ipv4'] !== 'true' ||
          network.Options['com.docker.network.bridge.enable_ip_masquerade'] !== 'false'
        )
          throw new Error('Unexpected lobby network configuration.');
        const profiles = containers.flatMap(({ game, container }) =>
          container.NetworkSettings.Networks?.[network.Name]
            ? [{ dockerId: game.dockerId, profileId: game.profileId }]
            : [],
        );
        return { id: network.Id, lobbyId, profiles };
      });
    },

    async create(lobbyId) {
      await docker([
        'network',
        'create',
        '--driver',
        'bridge',
        // Docker drops same-bridge multicast on internal bridges with bridge netfilter.
        '--ipv6=false',
        '--opt',
        'com.docker.network.bridge.inhibit_ipv4=true',
        '--opt',
        'com.docker.network.bridge.enable_ip_masquerade=false',
        '--label',
        owner,
        '--label',
        `${lobbyLabel}=${lobbyId}`,
        lobbyName(runnerId, lobbyId),
      ]);
    },

    async detach(networkId, dockerId) {
      try {
        await docker(['network', 'disconnect', '--force', networkId, dockerId]);
      } catch (error) {
        const container = await inspect(dockerId);
        if (
          container &&
          Object.values(container.NetworkSettings.Networks ?? {}).some(
            ({ NetworkID }) => NetworkID === networkId,
          )
        )
          throw error;
      }
    },

    async remove(networkId) {
      await docker(['network', 'rm', networkId]);
    },
  };

  return {
    lobbyNetworks,
    async countLobbyNetworks() {
      const ids = await docker(
        [
          'network',
          'ls',
          '--filter',
          `label=${owner}`,
          '--filter',
          `label=${lobbyLabel}`,
          '--filter',
          'driver=bridge',
          '--format',
          '{{.ID}}',
        ],
        800,
      );
      return ids ? ids.split('\n').length : 0;
    },
    async inventory() {
      return (await ownedContainers()).map(({ game }) => game);
    },

    async create(game, launch) {
      const profile = gameProfiles.get(game.gameId);
      if (!profile) throw new Error(`Unknown game ID: ${game.gameId}`);

      const gameArgs: string[] = [];
      if (profile.resources) {
        const memory = `${profile.resources.memoryMiB}m`;
        gameArgs.push(
          '--cpus',
          String(profile.resources.cpus),
          '--memory',
          memory,
          '--memory-swap',
          memory,
        );
      }
      if (profile.javaHeapMiB) {
        gameArgs.push('--env', `MINECRAFT_MAX_HEAP_MIB=${profile.javaHeapMiB}`);
      }
      if (profile.offlineName) {
        const username = launch?.username;
        // Account logins are lowercase. The uppercase prefix keeps the ID-based fallback distinct.
        const playerName =
          username && /^[a-z0-9_]{3,16}$/.test(username)
            ? username
            : `P_${BigInt(game.profileId.slice('user-'.length)).toString(36)}`;
        gameArgs.push('--env', `MINECRAFT_OFFLINE_NAME=${playerName}`);
      }
      if (profile.gameFilesPath) {
        if (!holocureGameDir)
          throw new Error('Set HOLOCURE_GAME_DIR to the extracted HoloCure folder.');
        const source = await realpath(holocureGameDir);
        for (const file of ['HoloCure.exe', 'data.win']) {
          await access(join(source, file), constants.R_OK);
        }
        // Docker parses mount options as CSV, so quote the whole source field.
        gameArgs.push(
          '--mount',
          `type=bind,"src=${source.replaceAll('"', '""')}",dst=${profile.gameFilesPath},readonly`,
        );
      }

      const containerName = name(game);
      const agent = network === 'none' ? undefined : launch?.agent;
      if (vps) {
        const endpoint = agent && new URL(agent.url);
        if (!endpoint || endpoint.origin !== vps.origin) {
          throw new Error('Agent registration must use the configured VPS origin.');
        }
        // Pin DNS to the firewall's destination while TLS still verifies the hostname.
        gameArgs.push('--add-host', `${endpoint.hostname}:${vps.ip}`);
        if (!lobbyStreaming) gameArgs.push('--dns', '127.0.0.1');
      }
      const lobbyNetwork =
        launch?.lobbyId && lobbyStreaming
          ? await docker([
              'network',
              'inspect',
              '--format',
              '{{.Id}}',
              lobbyName(runnerId, launch.lobbyId),
            ])
          : undefined;
      let command: string[] = [];
      if (lobbyStreaming) {
        const endpoint = agent && new URL(agent.url);
        if (
          !endpoint ||
          (!vps && (endpoint.protocol !== 'ws:' || endpoint.hostname !== lobbyStreaming.agentIp))
        )
          throw new Error('LAN lobby registration requires the configured streaming endpoint.');
        const imageCommand: unknown = JSON.parse(
          await docker(['image', 'inspect', '--format', '{{json .Config.Cmd}}', profile.image]),
        );
        if (
          !Array.isArray(imageCommand) ||
          !imageCommand.length ||
          !imageCommand.every((part) => typeof part === 'string')
        ) {
          throw new Error('The game image has no default command.');
        }
        command = [
          'sh',
          '-c',
          'for attempt in $(seq 1 45); do if [ -f "$1" ]; then shift; exec "$@"; fi; sleep 1; done; exit 1',
          'network-startup',
          readyFile,
          ...imageCommand,
        ];
      }
      // Pass the secret through the Docker CLI environment to keep it out of its command line.
      const env = agent ? { ...process.env, GAME_STREAM_LAUNCH_TOKEN: agent.token } : undefined;
      if (telemetryDirectory) {
        const directory = await prepareSnapshots(telemetryDirectory, game.id).catch(() => {
          console.error('Could not prepare frame and encoder telemetry for the game.');
          return undefined;
        });
        if (directory) {
          gameArgs.push(
            '--mount',
            `type=bind,"src=${directory.replaceAll('"', '""')}",dst=/run/game-stream-telemetry`,
            '--env',
            'GAME_STREAM_TELEMETRY_DIR=/run/game-stream-telemetry',
          );
        }
      }
      try {
        return await docker(
          [
            'container',
            'create',
            '--name',
            containerName,
            '--pull',
            'never',
            ...(lobbyStreaming
              ? [
                  ...networkArgs(network, 'stream0'),
                  ...(lobbyNetwork ? networkArgs(lobbyNetwork, 'lobby0') : []),
                  '--tmpfs',
                  '/run/game-stream-network:mode=0755',
                  '--cap-drop',
                  'NET_RAW',
                  '--security-opt',
                  'no-new-privileges',
                  '--env',
                  'ENABLE_SSH=0',
                  '--dns',
                  '127.0.0.1',
                ]
              : ['--network', network]),
            '--stop-timeout',
            '15',
            '--ulimit',
            'core=0',
            '--label',
            owner,
            '--label',
            `${profileLabel}=${game.profileId}`,
            '--label',
            `${gameLabel}=${game.gameId}`,
            '--label',
            `${instanceLabel}=${game.id}`,
            ...gpuArgs,
            '--env',
            `CONTAINERZ_AGENT_PORT=${agentPort}`,
            '--env',
            'CONTAINERZ_AGENT_BIND_ADDRESS=127.0.0.1',
            ...(agent
              ? ['--env', `GAME_STREAM_AGENT_URL=${agent.url}`, '--env', 'GAME_STREAM_LAUNCH_TOKEN']
              : []),
            '--mount',
            `type=volume,src=${containerName}-saves,dst=${profile.savePath}`,
            ...gameArgs,
            profile.image,
            ...command,
          ],
          30_000,
          env,
        );
      } catch (error) {
        // The daemon may have created the container even if the CLI timed out.
        const container = await inspect(containerName).catch(() => null);
        const recovered = container && own(container);
        if (recovered?.id === game.id) return recovered.dockerId;
        if (telemetryDirectory) await removeSnapshots(telemetryDirectory, game.id).catch(() => {});
        throw error;
      }
    },

    async start(dockerId, launch) {
      await docker(['container', 'start', dockerId], 30_000);
      if (!lobbyStreaming || !launch?.agent) return;
      const endpoint = new URL(launch.agent.url);
      await docker(
        [
          'run',
          '--rm',
          '--pull',
          'never',
          '--network',
          `container:${dockerId}`,
          '--cap-drop',
          'ALL',
          '--cap-add',
          'NET_ADMIN',
          networkHelper,
          lobbyStreaming.agentIp,
          endpoint.port || (endpoint.protocol === 'wss:' ? '443' : '80'),
          lobbyStreaming.ip,
          lobbyStreaming.port,
          launch.lobbyId ? '1' : '0',
        ],
        20_000,
      );
      await docker(['exec', '--user', '0', dockerId, 'touch', readyFile]);
    },

    async remove(dockerId) {
      const container = await inspect(dockerId);
      if (!container) return;
      const game = own(container);
      if (!game) throw new Error('Docker container does not belong to this runner.');
      try {
        if (container.State.Running) await docker(['container', 'stop', dockerId], 30_000);
        await docker(['container', 'rm', dockerId]);
      } catch (error) {
        if (!containerMissing(error)) throw error;
      }
      if (telemetryDirectory) await removeSnapshots(telemetryDirectory, game.id).catch(() => {});
    },

    async ready(dockerId) {
      try {
        const status = await docker(
          [
            'container',
            'exec',
            dockerId,
            'curl',
            '--silent',
            '--noproxy',
            '*',
            '--max-time',
            '1',
            '--output',
            '/dev/null',
            '--write-out',
            '%{http_code}',
            `http://127.0.0.1:${agentPort}/offer`,
          ],
          3_000,
        );
        return status === '405';
      } catch {
        return false;
      }
    },
  };
}

export async function checkLobbyStreaming(
  network: string,
  turn: { ip: string; port: string },
  vps?: { ip: string },
) {
  await runDocker(['image', 'inspect', '--format', '{{.Id}}', networkHelper]).catch(() => {
    throw new Error('Build the lobby network helper before starting the runner.');
  });
  if (vps) return { ...turn, agentIp: vps.ip };
  const gateway = await runDocker([
    'network',
    'inspect',
    '--format',
    '{{range .IPAM.Config}}{{println .Gateway}}{{end}}',
    network,
  ]);
  if (!isIPv4(gateway) || turn.ip === gateway)
    throw new Error('Invalid local streaming bridge gateway.');
  const addresses = await runDocker([
    'network',
    'inspect',
    '--format',
    '{{range .Containers}}{{println .IPv4Address}}{{end}}',
    network,
  ]);
  if (!addresses.split('\n').some((address) => address.split('/')[0] === turn.ip)) {
    throw new Error(
      'Start local coturn on the configured streaming bridge before starting the runner.',
    );
  }
  return { ...turn, agentIp: gateway };
}
