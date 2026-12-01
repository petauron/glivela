# Managed public REALITY 443 and dual-stack ingress

One owned public IPv6 endpoint can use TCP443 directly. An optional exact public
IPv4 socket uses the same443, credentials, REALITY keys, route authorization and
user counters. Its advertised hostname remains the original independent ingress
name, with managed AAAA/A records. SNI and egress address-family policy do not change.
SS24000 and UDP443 policy are outside this operation.

## Preparation and transition

1. Keep a consistent pre-change controller recovery point and record the current
   endpoint revision and website mode. Do not copy live databases directly.
2. The website manager explicitly delegates its public TLS socket while retaining
   the existing certificate, content and loopback TLS backend127.0.0.1:24483.
   The existing REALITY target must already use that backend. Unauthenticated
   HTTPS then falls through Xray to the same owned Caddy site.
3. Prepare the ingress hostname and the same-host TLS site's SNI hostname.
   Use the platform's paired managed DNS operation when both names are managed.
   For dual stack, both hostnames must resolve to the selected A and AAAA
   addresses. Wait for the managed resources and authoritative DNS, then pass
   the ingress resource object to Glivela. Glivela uses no DNS provider credentials.
4. Use administrator-only `POST /v1/admin/public-ingress` with `entryId`,
   `action: apply`, `expectedRevision` (decimal string), and `resource` containing
   `id`, `hostname`, `address`, `type`, optional `secondaryAddress`, `revision`,
   `appliedRevision` and `status: ready`. Both DNS families must resolve exactly
   to this resource. Omitted secondary address means IPv6 only.
5. Await the normal node receipt and startup warmup. Check the actual retained
   subscription and real proxy access through each family, plus ordinary HTTPS
   by the SNI hostname without overriding DNS.
   Inspect uses the same endpoint with `action: inspect` and `entryId`.

The private administrator `POST /v1/admin/entry-dns` accepts `entryId` and
optional `check: true`. It returns the configured server and SNI names, the
owned host reference, whether the entry uses the managed local TLS origin and
the public DNS problem if one is found. New entries at that origin can be staged
unpublished. Enabling publication requires matching DNS, including when
`/v1/admin/endpoints` is retried to enable the staged entry or an administrator
manually resumes an entry. The DNS check is
bounded and reports missing A or AAAA records. A lagging resolver can be retried
after its cache refreshes. Subscriptions continue serving existing entries.
For a controller initialized from a fresh topology, creating its first account
also checks the selected managed local SNI origins before issuing credentials.

The apply operation is revision checked and retryable after a lost response.
It retains account plans, tokens, protocol IDs, REALITY keys, resets and usage.
The node verifies ownership of both sockets and warms both before readiness.
This does not add runtime periodic end-to-end probes or automatic withdrawal.

## Forward recovery

Stop the unsuccessful candidate through the existing managed node lifecycle.
Restore DNS to the previously recorded address set and wait for its ready resource.
Use `action: revert` with the current revision and that exact resource; this
creates a new revision restoring only the previous port/socket tuple. Restore
Caddy public TLS through its explicit managed mode if needed. Never downgrade a
database or manually edit generated configuration, credentials or traffic data.

The optional Linux real-engine lab uses synthetic state in a NIC-free container
and a separate network namespace. It is opt-in; never enable its lab flags on a
production host. Installed service lifecycle and external network reachability
still require separately authorized deployment acceptance.
