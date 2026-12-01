# Landing groups

A landing group is an ordered list of enrolled landing identities. Manage groups in **Routes → Advanced management → Landing groups**. Use **Create group route** for a new direct route, a route via a relay pool, or a split route with separate IPv6 and IPv4 landing groups. A fixed landing is still available in the regular route creation flow.

## Move an existing route

1. Create the group and put the preferred landing first. Each included runtime must have its own enrolled identity.
2. Open the route details, select the group for the relevant exit leg, and choose **Prepare landing group**. Select **Use each member's exit IP** when replacing a fixed public IP that the group is not supposed to retain. The entry continues routing that credential via its existing destination during preparation.
3. Wait until every selected group has at least one passing path from that entry, then choose **Switch to landing group**. The grant, client credential, issued subscription identity, and accounting keys carry over.
4. Verify the route from the client, then use **Retire fixed transport** to withdraw the replaced fixed path. Other routes keep their access to shared transport resources. Use node retirement only after the group is serving and that node's other dependencies are cleared.

A composite route applies its existing IPv6 and IPv4 policy independently. Fixed exit IPs remain in effect by default. When the operator opts into member exits, the explicit exit family is retained and each eligible member uses its designated exit. Connections between managed nodes use compatible enrolled addresses independently of the exit family. End-to-end application acceptance should verify the actual public address where it is operationally significant.

## 查看探活

1. 打开「线路 → 拓扑图」。在「链路一览」选中落地组，再打开对应的线路详情。需要找异常时，勾选「只看需关注」。
2. 在「落地组探活」查看各成员的端到端结果、延迟和最近采样时间。经中转的路径还会显示已有的节点间 TCP 检测结果。
3. 主用没有通过探活、但备用路径可用时，诊断页会提示。面板上的主备标签表示配置顺序。当前选路以入口实际应用的结果为准，客户端验收可复核出口 IP。

## Path selection and application

The controller projects individual SS2022 EIH authorizations scoped to the entry, account, transport, and permitted exit. Relayed routes also bind the relay user's exact downstream destination. A candidate enters the entry plan only after the applicable listener and identity receipts. A supporting native entry runtime observes HTTPS probes through the complete authorized paths and updates each active leg's target through the root-only loopback Xray API. New connections prefer the first healthy member, and a relayed route can choose any healthy relay path to that member. An empty or fully unhealthy group sends the route to the blocked outbound. Each connection follows one routing dispatch so the existing per-user counters record the traffic once.

Updates to group order or membership and an explicit activation change the entry configuration. Applying a changed configuration can reload the worker and reset its probe samples. Health-driven failover within the applied configuration selects another member for new connections. Existing connections on a failed member require a reconnect.

Deploy the supporting controller before updating participating native entry runtimes. Landings and relays need EIH listener support and compatible transport addresses. An address occupied by a legacy listener on port 24000 becomes a candidate after the existing controlled socket cutover.
