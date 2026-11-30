# Glivela

Glivela manages proxy entries, landings, routes and subscriptions through an
independent control panel. It integrates with Vastora for application installation,
updates and access to the panel.

## What it provides

- Account credentials, quotas and subscription generation.
- VLESS/REALITY entries, SS2022 forwarding, dynamic relay pools (port 24000 EIH) and three-column topology.
- Entry and landing inventory, route configuration and availability controls.
- IP quality and unlock results, route latency and node-to-node speed tests.
- Network-optimization status and explicitly requested configuration changes.

The controller and panel run as a nonroot Docker application. Entry and landing
roles run as native services with the reviewed official Xray core. Nodes use the
private authenticated control channel; proxy traffic stays on its configured path.

## Getting started

### 角色区分（先看你是谁）

- **订阅用户（仅在客户端使用）**：无需安装 Glivela，也无需登录控制面板。向面板管理者获取个人订阅链接后，按客户端导入并测试连通性即可；若使用附带分流规则的配置，请保留本地 DNS 与公司/内网自定义规则并置于分流规则之前。
- **面板管理者（首次部署、接管迁移与日常运维）**：按下方前置清单与最短路径完成控制端就绪、节点角色启用、账户/线路配置与客户端实测。

### 面板管理者最小前置清单

1. **Vastora 管理环境**：用于安装、升级受签名的 Glivela 应用并提供同源面板入口（详见 [Panel access](docs/panel-access.md)）。
2. **控制端宿主与独立业务密钥**：已通过 Vastora 安装 Glivela 控制端（非 root Docker 应用，UID/GID `65532`），并准备独立的 32 字节私有业务密钥文件（`0600`，置于源码仓与仓库备份之外）。
3. **节点主机与受信任身份**：目标 Linux 节点（systemd 或 OpenRC）已由 Vastora 安装统一的 `Glivela Node` 节点端，且具备私网控制通道、受信任 CA 与各角色独立证书。**Glivela 面板不会自动向空白主机远程安装节点程序**。入口与落地角色**可按隔离要求共主机部署**（独立证书、独立 worker UID/GID 与独立状态目录，详见 [Entry and landing on one host](docs/node-pair.md) 与 [Installing a unified node](docs/operator-configuration.md#installing-a-unified-node)），也可分机部署，不强行预设最低机器数。
4. **公网发布前提**：已备妥实际发布的 HTTPS 订阅源地址，以及经核验的 REALITY 目标与入口域名/端口配置。

> **重要状态区分**：应用已安装 ≠ 控制端业务已初始化/已接管（`owned`） ≠ 节点角色已启用并上报就绪（`已应用`） ≠ 线路可用。订阅清单反映发布授权，实际连通还需在客户端验证。

### 面板管理者最短路径（以当前实现为准）

**第一次使用**可以先跑通单跳代理，只启用入口角色。在「节点」创建首个账户，然后直接到「订阅访问」导入客户端。需要独立出口时，在「线路概览」点击「新增双跳线路」。[从全新安装到第一条单跳订阅](docs/fresh-install.md)

1. **安装控制端与统一节点端**：通过 Vastora 安装 Glivela 控制端和统一 `Glivela Node` 节点端。统一节点端安装后仅等待登记，**不会自动启动任何代理 worker**，后续按需启用入口或落地角色（见 [Installing a unified node](docs/operator-configuration.md#installing-a-unified-node)）。
2. **让控制端业务进入 `owned` 状态（二选一）**：
   - **全新部署**：停用控制端后离线依次执行：
     1. `glivela initialize-business`：使用私有拓扑 JSON 创建原生业务账本；**创建首个账户前，初始化拓扑中须已包含至少 1 个非退役入口 endpoint**（仅登记节点 runtime 或依赖既有账户的管理接口无法从零补出首个入口 endpoint）。
     2. `glivela activate-controller`：绑定业务密钥、私网订阅监听与实际发布的 HTTPS 订阅源。
     3. `glivela enroll-nodes`：首个单跳入口传入 `-entry-id` 和公开节点证书 `-certificate`，从拓扑生成运行配置。登记其他首批角色可使用 `-inventory`。
     完成后启动控制端，详见 [Fresh controller initialization](docs/fresh-install.md)。
   - **既有环境迁移**：停止旧写入方，按 [One-time offline legacy export](tools/legacy-export/README.md) 抓取终态快照、离线导出并执行 `adopt-final` 完成数据接管；若是 `transport-only` 控制端，接管后仍须按该文档离线执行 `glivela activate-controller`（并视节点是否已在控制端完成登记决定是否执行 `glivela enroll-nodes`），再启动控制端。
   - 若控制端尚未初始化也未加载暂存快照，面板会显示 `empty`；若已加载暂存快照尚未完成接管，面板会显示 `awaiting-handover`。两者均为只读保护，面板不会自动初始化或覆盖已有数据。
3. **按需启用节点角色并确认上报**：
   - 已离线登记的首批角色，在对应节点主机用 `glivela activate-node-role` 启用。首次单跳选 `-role entry`，并指定节点安装记录里的持久 bootstrap 和该角色的证书、私钥 PEM。
   - 仅当后续上线**新增/未登记**角色时，再先通过已有管理入口完成登记，随后在节点主机执行 `glivela activate-node-role`。
   - 在 Vastora 打开 Glivela 面板，进入「节点」页确认目标节点已出现且状态为「已应用」。
4. **在面板建账户、建线路并核验**：
   - 节点就绪后，在「节点」点击「创建首个账户」，勾选至少一个入口并保存。勾选入口会为账户授权单跳代理，可在创建前设置额度与到期时间。已有账户时继续从「账户与订阅」管理。
   - 如需将流量从入口转发到固定出口或中转池，进入「线路」点击「新增线路」，创建双跳代理（入口 → 出口）、三跳代理（经中转池）或落地组线路。配置保存后在「账户与订阅」同步确认该线路已进入可发布清单，并查看节点应用与线路核验状态。
5. **获取链接并从客户端导入验证**：在「账户与订阅」手动点击「查看订阅链接」显式读取凭据，按客户端选择复制链接（`通用订阅（仅节点）`、`OpenClash / Mihomo` 或 `Shadowrocket 小火箭` 两步配置），在客户端刷新订阅并发起真实 HTTPS 访问验证。控制端「已应用 / 已核验」不能替代真实客户端连通验收。

Keep bootstrap files, certificates, protocol credentials and state outside the source checkout.

- [Fresh controller initialization](docs/fresh-install.md)
- [Unified node & operator configuration](docs/operator-configuration.md)
- [One-time offline legacy export (migration)](tools/legacy-export/README.md)
- [Native init adapters](docs/native-init.md)
- [Panel access](docs/panel-access.md)
- [Entry and landing on one host](docs/node-pair.md)
- [IPv6-priority composite routes](docs/composite-routes.md)
- [Landing groups](docs/landing-groups.md)
- [Server-owned transport resources](docs/server-transport-ownership.md)
- [Dynamic relay pools and topology](docs/relay-pools.md)
- [Managed UDP forwarding](docs/udp-forwarding.md)
- [Manual subscription order](docs/subscription-order.md)
- [REALITY target changes](docs/reality-target-change.md)
- [Startup readiness](docs/startup-readiness.md)
- [Public443 and dual-stack ingress](docs/public-ingress-443.md)

## Diagnostics

- [IP quality and unlock details](docs/ip-quality.md)
- [Node-to-node speed tests](docs/link-speed.md)
- [Network optimization](docs/network-optimization.md)
- [Path MTU](docs/path-mtu.md)
- [Public egress policy](docs/public-egress.md)
- [Temporary availability](docs/temporary-availability.md)
- [Controller ledger storage and recovery](docs/controller-ledger-storage.md)

## Development

The Go module requires Go 1.26; the UI uses the locked dependencies in `ui/`.
See [UI development](ui/README.md) and [release publication](RELEASING.md).
Existing CI checks the backend, native distribution, UI and dependencies.

`control/` owns orchestration and the management API, `landing/` owns the landing
runtime, and `ui/` owns the panel. The offline tool in `tools/legacy-export/` is
separate from installed runtimes; see its README before importing existing data.

Public examples use synthetic node labels and documentation addresses. Operational
records, deployments, credentials, subscription URLs and real fleet inventory do
not belong in this repository. Node labels are operator-provided; Glivela does not
maintain a vendor-specific alias list.

## License

Apache-2.0. Bundled third-party programs retain their own licenses and notices.

Retaining issued subscription labels and an existing host guard during upgrades:
[operator-owned configuration](docs/operator-configuration.md).

- [Server forwarding through a shared public SS2022 listener](docs/server-public-transport.md)

### Proxy route types

Glivela supports three route types.

| Panel label | Route type | Path |
| --- | --- | --- |
| 单跳代理 | Single-hop proxy | Entry also serves as the exit |
| 双跳代理 | Two-hop proxy | Entry → exit |
| 三跳代理 | Three-hop proxy | Entry → relay pool member → exit |

An exit is also called a landing node in the panel.

### Retired client-side chains

Client-side chains (`POST /v1/admin/client-chains`, `dialer-proxy` / `chain=` subscription output, and the UI chain mode) have been retired. Subscriptions publish only direct native entries and server-forwarded routes (including server-owned two-hop, three-hop, and provider-LAN transports under `ServerTransports`). Historical ledger tombstones remain read-only compatible on controller load.

## Managed ingress DNS resources

An administrator may supply a non-secret DNS resource in the authenticated
`advertise-host` request's `resource` field, alongside `entryId`, `action: apply`
and the exact `expectedRevision` string. The resource contains `id`, `hostname`,
`address`, `type` (`A` or `AAAA`), `revision`, `appliedRevision`, and `status`.
It must be ready, fully applied, and resolve to the same public address as the
current entry. Exact successful retries are idempotent. SNI remains separate.

The host manager owns domain allocation and provider access. Glivela receives no
DNS-provider key or host-manager administrator session, does not read its database,
and retains its own identities, permissions and task state. This optional portable
provisioning input does not add a runtime dependency on Vastora. DNS propagation
and real subscription access must be verified before accepting a migration.

### Subscription profiles

After clicking **查看订阅链接** on the account page, the panel guides users by client first: **通用订阅（仅节点 · 自动适配客户端）** (keeps the exact issued URL, format negotiation and node order), **OpenClash / Mihomo（附带 Aethersailor 分流规则）** (`?format=mihomo&profile=aethersailor`), and **Shadowrocket 小火箭（附带 Aethersailor 原生配置）**. All links share the same subscription identity and published inventory; `profile=nodes` or omitting `profile` retains existing behavior, and URI output with the Full profile is rejected.

The Full profile includes policy groups and rules, without DNS, TUN, listeners or local network settings. It does not edit installed client profiles. Keep local company/private-network overrides ahead of imported rules; clients need compatible geosite/geoip data and access to rule-provider downloads. See [template provenance and adaptation](subscription_profiles/README.md).

Shadowrocket 重度分流：在客户端选择「Shadowrocket 小火箭（附带 Aethersailor 原生配置）」后，先点击「复制节点订阅链接」在首页导入配套节点订阅（`?format=shadowrocket&profile=nodes`），再点击「复制原生配置链接」在配置页下载原生 `.conf`（`?format=shadowrocket&profile=aethersailor`）。保留原配置并合并已有 DNS、公司与内网优先规则后使用；下载配置不会自动完成本地合并。

小火箭原生兼容范围：保留分类、策略组及规则顺序；不支持上游 `DOMAIN-REGEX` 和 `SRC-PORT`。未匹配流量继续匹配后续规则或兜底策略，不保证与 OpenClash 完全等价。
