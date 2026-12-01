# 从全新安装到第一条单跳订阅

首次只需要控制端和一台启用入口角色的统一节点。客户端直接连接该入口并从同一台节点出网。需要固定出口时，再添加落地角色和双跳线路。迁移现有账本请走[离线接管](../tools/legacy-export/README.md)。

## 准备入口和控制端

在 Vastora 的应用商店安装 Glivela 控制端和一台统一节点端。节点端安装后等待角色登记。开始离线初始化前，先记录下面四项。

| 要准备的值 | 从哪里取得 |
| --- | --- |
| 控制端配置和持久目录 | 查看 Vastora 中该控制端的安装记录，核对启动命令 `-config` 指向的文件以及容器的持久挂载。离线命令的路径按实际执行环境填写。示例中的 `/etc/glivela/controller.json` 是示例路径。 |
| 节点配置和私网控制地址 | 在节点端安装记录找该服务的持久配置及私网控制地址。对应服务的 `-config` 路径填给 `node_config`，先确认节点能访问控制端的私网监听。 |
| 节点 CA 和入口证书 | 使用控制端实际信任的节点 CA，由其管理者为这台入口签发独立的 TLS 客户端认证证书。将公开证书 `entry.crt` 交给控制端登记。证书和对应私钥合并为仅节点 root 可读的 `0600` 文件 `entry-identity.pem`。Vastora 面板的管理证书由另一套信任关系管理。参见[面板访问](panel-access.md)。 |
| HTTPS 订阅地址 | 在自己的 DNS 和 HTTPS 发布入口分配一个客户端可达的域名。发布入口将 `/sub/` 请求转发给控制端独立的私有订阅监听，并保留请求路径和查询参数。把外部 HTTPS 源地址填给 `subscription_origin`，把内部监听地址填给 `subscription_listen`。入口节点的接入地址另填在拓扑中。 |

本例使用入口节点已有的公网 IPv6 和 TCP 443。确认自己的客户端有 IPv6 路径，并核对节点监听地址和端口。按既有部署方式使用其他受支持的入口时，同步替换示例中的地址和端口。

### 填写一份拓扑文件

将 [first-entry-topology.json](examples/first-entry-topology.json) 复制到控制端的私有目录，保存为 `fresh-topology.json`，权限设为 `0600`。文件中的文档地址和 `REPLACE_WITH_…` 值必须替换后才能使用。

| 字段 | 填什么 |
| --- | --- |
| `reality.listenAddress` | 示例使用节点上实际配置的公网 IPv6。不要填写入口域名。 |
| `reality.advertiseHost` | 客户端连接的入口域名或公网地址。使用域名时，示例的 AAAA 记录要指向该 IPv6。 |
| `listenPort`、`advertisePort`、`hostPort` | 示例三处均为 `443`。确认端口可用，且现有服务未占用该地址和端口。 |
| `reality.target`、`reality.serverNames` | 分别填已验证可由入口访问的 REALITY TLS 目标及证书覆盖的 SNI。示例的 `target.example.test` 不可直接使用。 |
| `reality.privateKey`、`reality.publicKey`、`reality.shortIds` | 用节点所安装版本的 `xray x25519` 生成一对 REALITY 密钥。short ID 可使用 `openssl rand -hex 8` 生成。 |
| `entryId` 和引用里的应用 ID | 示例统一使用 `entry-example`。若改名，同步修改应用键、服务的 `applicationId` 及登记命令。 |
| `createdAt`、`updatedAt` | 填本次配置的实际 UTC 时间，例如 `date -u +%Y-%m-%dT%H:%M:%SZ` 的输出。 |

例中的 `vlessEnabled: true`、`quotaAppliedEnabled: true` 和 `previousStatus: "pending"` 表示入口允许发布单跳节点、初始无入口额度限制且尚无应用回执。账户额度可在面板里另设。完成后的拓扑包含 REALITY 私钥，请留在私有目录。

## 离线初始化和登记

停止已安装的控制端。准备一个独立的原始 32 字节业务密钥文件，权限为 `0600`。可对一个尚不存在的路径运行 `(umask 077; set -C; openssl rand 32 > "$storage_key")`，其中 `storage_key` 为该文件的绝对路径。密钥和拓扑需要让控制端服务 UID/GID（默认 `65532:65532`）读取。用实际的持久路径设置下列变量，并在控制端业务命令可访问这些文件的环境中逐条执行。

```sh
controller_config=/etc/glivela/controller.json
topology=/etc/glivela/fresh-topology.json
storage_key=/etc/glivela/business.key
entry_cert=/etc/glivela/entry.crt
subscription_listen=127.0.0.1:7444
subscription_origin=https://subscribe.example.test

glivela initialize-business -config "$controller_config" \
  -topology "$topology" -storage-key "$storage_key"

glivela activate-controller -config "$controller_config" \
  -storage-key "$storage_key" -subscriptions-listen "$subscription_listen" \
  -public-subscription-origin "$subscription_origin"

glivela enroll-nodes -config "$controller_config" \
  -entry-id entry-example -certificate "$entry_cert"
```

使用实际发布的 HTTPS 订阅地址替换 `subscription_origin`。示例回环监听需要发布端与监听处于同一网络命名空间；否则填写发布端可访问的私有监听地址。每步成功后再执行下一步：

- `initialize-business` 返回 `initialized-activate-controller-and-enroll-nodes-required`。
- `activate-controller` 返回 `controller-configured-start-and-route-verification-required`。
- `enroll-nodes` 返回 `nodes-enrolled-awaiting-runtime-and-route-verification` 并报告 `count: 1`。首个入口的运行配置由已初始化的拓扑生成。同一入口和证书可重试；不同证书不能覆盖已登记身份。已有账户后，如需登记新的节点，使用常规 `-inventory` 或管理接口。

## 启用入口并导入订阅

启动控制端。到统一节点端所在主机，用实际安装记录中的持久 bootstrap 路径与证书文件启用入口角色：

```sh
node_config=/path/to/installed/node.json
entry_identity=/private/entry-identity.pem
sudo glivela activate-node-role -config "$node_config" \
  -role entry -identity "$entry_identity"
```

命令提示 `Glivela entry identity saved` 后，到面板等待入口上报应用状态。

1. 在 Vastora 桌面双击 Glivela，或选中后按 Enter。进入「节点」。刷新后确认入口上报「已应用」，点击「创建首个账户」，勾选该入口并保存。
2. 在账户的「订阅访问」查看可发布节点。确认有单跳节点后，点击「查看订阅链接」并复制。新客户端选择新增 URL 订阅，粘贴链接并导入。
3. 选中刚创建的单跳节点，从客户端打开一个 HTTPS 页面。确认成功访问，且客户端显示走的是该节点。这一步用来确认真实连通。

入口仍未应用时，先检查节点证书是否已启用，以及控制端和节点能否通过私网互通。账户已保存但订阅仍为空时，在账户页同步状态，按页面指出的入口或账户状态排查。需要指定独立出口时，在「线路 → 新增线路」选择「单条转发 · 指定出口」。

## 初始化约束和已有环境

The storage key is an independently generated, private 32-byte file. Never reuse
production credentials. The private topology JSON contains `endpoints` and
`references` using the existing typed endpoint/reference models. Initial endpoints
must be pending at revision 1 with no applied observation, usage, retirement or
migration runtime binding. Fresh VLESS endpoints require matching REALITY keys
and a valid target before the ledger is created. No accounts, protocol credentials or traffic history
are imported. Create accounts through the existing management API/UI afterward.

Stop the controller first so its directory lease can be acquired. Run maintenance
with the state volume's service UID, or preserve that UID when privileged
maintenance creates files. The controller container runs as UID/GID 65532; private
files must remain readable only by their intended service/operator. Bootstrap
activation also requires write access to its containing directory.

Initialization refuses existing nodes, pending business, owned business, adoption
intent or handover acknowledgement. It creates an encrypted native-origin ledger
and a durable creation intent; it does not invent a stopped writer or legacy
schema. A failed/incomplete transaction is retained for explicit recovery. Never
remove an intent to force initialization or regenerate a storage key after state
has been created. Repeating initialization must not reset accounts or counters.

Continue with `activate-controller` (the storage key, private subscription listen
address and an actually published HTTPS origin), then `enroll-nodes` with separately
issued node certificates and reviewed plans. Enrollment authorizes exact peer
identities before the first account route; it does not grant a client access.
REALITY target verification, authenticated private-peer checks, firewall source
restrictions and runtime receipts still govern live readiness. The publishable
list reflects subscription policy. Verify traffic in the client before using it.

A development binary override is not a signed release. Do not present an installed
package version as proof that locally overridden code has been published.
Real acceptance requires a generated subscription and a client HTTPS request.

The `owned` inventory state confirms ledger ownership only. Node runtime readiness
and route verification remain separate live checks. Account applied revisions
retained from migration are not fabricated as runtime acceptance receipts.
