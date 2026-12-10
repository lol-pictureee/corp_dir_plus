#!/bin/sh
set -eu

bridge_ip="$(getent hosts jitsi-jvb | awk 'NR == 1 {print $1}')"
relay_ip="$(hostname -i | awk 'NR == 1 {print $1}')"
case "$bridge_ip/$relay_ip" in
    *[!0-9./]*|/*|*/) echo 'IPv4 bridge/relay address unavailable' >&2; exit 1 ;;
esac
test "${#TURN_SECRET}" -ge 32

# TURN over TCP on the Windows loopback, with UDP only inside the media network.
# Deny every peer except the one bridge container, never relay arbitrary traffic.
set -- -c /dev/null --realm=corp-dir-plus.local --use-auth-secret --static-auth-secret="$TURN_SECRET"
set -- "$@" --listening-ip="$relay_ip" --relay-ip="$relay_ip" --listening-port=3478
set -- "$@" --no-udp --no-tls --no-tcp-relay --no-multicast-peers
set -- "$@" --denied-peer-ip=0.0.0.0-255.255.255.255 --denied-peer-ip=::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
set -- "$@" --allowed-peer-ip="$bridge_ip" --min-port=49160 --max-port=49200
exec turnserver "$@" --user-quota=4 --total-quota=40 --pidfile=/tmp/corp-turn.pid --log-file=stdout --simple-log
