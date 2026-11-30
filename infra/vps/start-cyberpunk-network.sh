#!/bin/bash
set -euo pipefail

[[ $EUID == 0 ]] || {
    echo 'Run this script as root.' >&2
    exit 1
}
: "${RUNNER_VPS_IP:?Set the VPS IPv4 address}"
: "${RUNNER_CYBERPUNK_DOCKER_HOST:?Set the local Cyberpunk Docker socket}"
: "${RUNNER_CYBERPUNK_DOCKER_NETWORK:?Set the Cyberpunk Docker network name}"
[[ $RUNNER_CYBERPUNK_DOCKER_HOST =~ ^unix:///[a-zA-Z0-9/_.-]+$ ]]
[[ $RUNNER_CYBERPUNK_DOCKER_NETWORK =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]]
IFS=. read -r -a octets <<<"$RUNNER_VPS_IP"
[[ ${#octets[@]} == 4 ]]
for octet in "${octets[@]}"; do
    [[ $octet =~ ^(0|[1-9][0-9]{0,2})$ ]] && ((octet <= 255))
done

# Install the common isolation rules before exposing a new bridge.
{
    printf 'define vps_ip = %s\n' "$RUNNER_VPS_IP"
    cat "$(dirname "$0")/game-bridge.nft"
} | nft -f -

# The second daemon leaves iptables and NAT management to the host. Keep its
# rules in our own chain, reached before the main daemon's default FORWARD drop.
iptables -w -S GAME-STREAM-CP >/dev/null 2>&1 || iptables -w -N GAME-STREAM-CP
iptables -w -F GAME-STREAM-CP
iptables -w -A GAME-STREAM-CP -i br-game-cp -d "$RUNNER_VPS_IP" -p tcp --dport 443 -j ACCEPT
iptables -w -A GAME-STREAM-CP -i br-game-cp -d "$RUNNER_VPS_IP" -p udp -m multiport --dports 3478,49160:49200 -j ACCEPT
iptables -w -A GAME-STREAM-CP -o br-game-cp -s "$RUNNER_VPS_IP" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -w -A GAME-STREAM-CP -i br-game-cp -j DROP
iptables -w -A GAME-STREAM-CP -o br-game-cp -j DROP
iptables -w -C DOCKER-USER -j GAME-STREAM-CP 2>/dev/null || iptables -w -I DOCKER-USER 1 -j GAME-STREAM-CP

nft -f - <<EOF
table ip game_stream_cyberpunk_nat
flush table ip game_stream_cyberpunk_nat
table ip game_stream_cyberpunk_nat {
    chain postrouting {
        type nat hook postrouting priority srcnat; policy accept;
        ip saddr 172.30.45.0/24 ip daddr $RUNNER_VPS_IP oifname != "br-game-cp" masquerade
    }
}
EOF

engine=(docker --host "$RUNNER_CYBERPUNK_DOCKER_HOST")
if ! "${engine[@]}" network inspect "$RUNNER_CYBERPUNK_DOCKER_NETWORK" >/dev/null 2>&1; then
    "${engine[@]}" network create --driver bridge --ipv6=false --subnet 172.30.45.0/24 \
        --opt com.docker.network.bridge.name=br-game-cp \
        --opt com.docker.network.bridge.enable_icc=false \
        --opt com.docker.network.bridge.enable_ip_masquerade=false \
        "$RUNNER_CYBERPUNK_DOCKER_NETWORK"
fi
expected='bridge false br-game-cp 172.30.45.0/24 false'
actual=$("${engine[@]}" network inspect --format '{{.Driver}} {{.Internal}} {{index .Options "com.docker.network.bridge.name"}} {{range .IPAM.Config}}{{.Subnet}}{{end}} {{.EnableIPv6}}' "$RUNNER_CYBERPUNK_DOCKER_NETWORK")
[[ $actual == "$expected" ]] || {
    echo 'Unexpected Cyberpunk bridge configuration.' >&2
    exit 1
}
