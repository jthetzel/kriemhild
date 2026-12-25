# LAN DNS: resolve home.daphnai.com to 192.168.1.31

## Context
LAN devices can't reach `https://home.daphnai.com/`: public DNS returns the WAN address and the router
doesn't do hairpin NAT. A LAN DNS server that answers with `192.168.1.31` (where Envoy Gateway already
listens on 80/443) avoids the round trip. The certificate covers the apex and wildcard, so TLS still works.

## Prerequisites (check before deploying)
- The router lets you change the DNS server handed out by DHCP. If it doesn't, each device has to be
  set by hand, or DHCP has to move off the router.
- `192.168.1.31` is reserved for this host in the router's DHCP settings (it is currently a DHCP lease).

## Design
A separate CoreDNS, `apps/lan-dns/` (pattern: the other apps). The k3s CoreDNS stays untouched.

- `hostNetwork: true`, `dnsPolicy: Default`, bound to `192.168.1.31` only. This avoids systemd-resolved
  on `127.0.0.53/54` and keeps real client addresses. A LoadBalancer Service on port 53 is avoided
  because its host port rules could also capture the host's loopback DNS.
- One replica, `Recreate`. Image `coredns/coredns`, pinned. Drop all capabilities except
  `NET_BIND_SERVICE`, read-only root filesystem. Runs as root, because a non-root user can't bind
  port 53 on the host network while privilege escalation is disallowed.
- Health and ready checks on `192.168.1.31:8053` and `:8181` (confirm both are free).

Corefile:
```
.:53 {
    bind 192.168.1.31
    errors
    health 192.168.1.31:8053
    ready 192.168.1.31:8181
    template IN A home.daphnai.com {
        answer "{{ .Name }} 60 IN A 192.168.1.31"
    }
    # Empty answer, so clients never get a public address for these names.
    template IN AAAA home.daphnai.com {
        rcode NOERROR
    }
    template IN HTTPS home.daphnai.com {
        rcode NOERROR
    }
    forward . 1.1.1.1 9.9.9.9
    cache 300
}
```
Only A, AAAA and HTTPS are overridden. TXT and other types are forwarded, so cert-manager's DNS-01
propagation checks keep working even if the node ends up using this server.

## Files
- `apps/lan-dns/base/`: `kustomization.yaml` (with `configMapGenerator` for the Corefile), `Corefile`,
  `deployment.yaml`
- `apps/lan-dns/overlays/home/`: `kustomization.yaml`, `config.json` (namespace `lan-dns`)

## Rollout
1. Commit and push (user); Argo CD syncs.
2. `dig @192.168.1.31 home.daphnai.com` and `foo.home.daphnai.com` return `192.168.1.31`;
   `dig @192.168.1.31 example.com` resolves; the `_acme-challenge` TXT query is forwarded.
3. Point one device at `192.168.1.31` and open `https://home.daphnai.com/`.
4. Only then change the router's DHCP DNS setting.

## Trade-offs
- If this host is down, devices using it lose DNS. A public secondary DNS server is not a safe fallback:
  clients may use it at any time and get the WAN address again.
- Devices using DNS-over-HTTPS, a VPN, or an IPv6 DNS server from the router bypass this server.
