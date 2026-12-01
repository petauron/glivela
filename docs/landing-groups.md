# Landing groups

A landing group is an ordered list of enrolled landing identities. Manage groups in **Routes → Advanced management → Landing groups**. Use **Create group route** for a new direct route, a route via a relay pool, or a split route with separate IPv6 and IPv4 landing groups. A fixed landing is still available in the regular route creation flow.

## Move an existing route

1. Create the group and put the preferred landing first. Each included runtime must have its own enrolled identity.
2. Open the route details, select the group for the relevant exit leg, and choose **Prepare landing group**. Select **Use each member's exit IP** when replacing a fixed public IP that the group is not supposed to retain. The entry continues routing that credential via its existing destination during preparation.
3. Wait until every selected group has at least one passing path from that entry, then choose **Switch to landing group**. The grant, client credential, issued subscription identity, and accounting keys carry over.
4. Verify the route from the client, then use **Retire fixed transport** to withdraw the replaced fixed path. Other routes keep their access to shared transport resources. Use node retirement only after the group is serving and that node's other dependencies are cleared.

A composite route applies its existing IPv6 and IPv4 policy independently. Fixed exit IPs remain in effect by default. When the operator opts into member exits, the explicit exit family is retained and each eligible member uses its designated exit. Connections between managed nodes use compatible enrolled addresses independently of the exit family. End-to-end application acceptance should verify the actual public address where it is operationally significant.

## Path selection and application

The controller projects individual SS2022 EIH authorizations scoped to the entry, account, transport, and permitted exit. Relayed routes also bind the relay user's exact downstream destination. A candidate enters the entry plan only after the applicable listener and identity receipts. A supporting native entry runtime observes HTTPS probes through the complete authorized paths and updates each active leg's target through the root-only loopback Xray API. New connections prefer the first healthy member, and a relayed route can choose any healthy relay path to that member. An empty or fully unhealthy group sends the route to the blocked outbound. Each connection follows one routing dispatch so the existing per-user counters record the traffic once.

Updates to group order or membership and an explicit activation change the entry configuration. Applying a changed configuration can reload the worker and reset its probe samples. Health-driven failover within the applied configuration selects another member for new connections. Existing connections on a failed member require a reconnect.

Deploy the supporting controller before updating participating native entry runtimes. Landings and relays need EIH listener support and compatible transport addresses. An address occupied by a legacy listener on port 24000 becomes a candidate after the existing controlled socket cutover.
