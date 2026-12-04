# Changelog

## [0.12.2](https://github.com/petauron/glivela/compare/v0.12.1...v0.12.2) (2026-12-04)


### Bug Fixes

* clarify single-hop subscription entry authorization ([#345](https://github.com/petauron/glivela/issues/345)) ([4f713fc](https://github.com/petauron/glivela/commit/4f713fc10e3fb1a74d1008580eea9bb6cae0813e))

## [0.12.1](https://github.com/petauron/glivela/compare/v0.12.0...v0.12.1) (2026-12-03)


### Bug Fixes

* **ui:** clarify subscription publication and route diagnostics ([#333](https://github.com/petauron/glivela/issues/333)) ([b17b212](https://github.com/petauron/glivela/commit/b17b212973acc4b6095d6fa5b79314fd14d47be6)), closes [#332](https://github.com/petauron/glivela/issues/332)

## [0.12.0](https://github.com/petauron/glivela/compare/v0.11.0...v0.12.0) (2026-12-01)


### Features

* **release:** publish native Glivela and dependencies separately ([532e925](https://github.com/petauron/glivela/commit/532e925c28537d807db3dff94f16908b9ff1fcb6))
* **ui:** display inline hop-chain details, per-leg latency, and route traffic ([15ca4fe](https://github.com/petauron/glivela/commit/15ca4feb3abf92e66a04767c034775a6eec9fc3d))


### Bug Fixes

* validate ingress and same-host SNI DNS ([35ed57d](https://github.com/petauron/glivela/commit/35ed57d6cd49c52f6b8ad1658c776b974ea9549f)), closes [#320](https://github.com/petauron/glivela/issues/320)


### Performance Improvements

* **control,ui:** decouple heartbeats from business SSE and stop idle panel polling ([#331](https://github.com/petauron/glivela/issues/331)) ([7b1a757](https://github.com/petauron/glivela/commit/7b1a7572e058c86a1b024abb84a00ee149b65b83))

## [0.11.0](https://github.com/petauron/glivela/compare/v0.10.2...v0.11.0) (2026-12-01)


### Features

* add batch egress checks to the node workspace ([#316](https://github.com/petauron/glivela/issues/316)) ([fe66a37](https://github.com/petauron/glivela/commit/fe66a37e86c08489a9a60d40590bf23af5261538)), closes [#311](https://github.com/petauron/glivela/issues/311)
* **controller:** support Center retirement hooks ([#315](https://github.com/petauron/glivela/issues/315)) ([ebea561](https://github.com/petauron/glivela/commit/ebea561d33a3e92673bc43ee5b11de3f2f0d97ef))
* store controller business in SQLite ([7f09186](https://github.com/petauron/glivela/commit/7f091862c22254623208f9e62dc7fca05710f81b))
* **ui:** add route path diagnostics ([#314](https://github.com/petauron/glivela/issues/314)) ([593593c](https://github.com/petauron/glivela/commit/593593cc92e5ceec06a7d99101e7cd93050860b1)), closes [#313](https://github.com/petauron/glivela/issues/313)
* **ui:** show landing members and chain overview ([30e4d77](https://github.com/petauron/glivela/commit/30e4d775bc080dadbdc4eb4d3acce6c2115cad2e)), closes [#307](https://github.com/petauron/glivela/issues/307)


### Bug Fixes

* **ui:** distinguish subscription and forwarding status ([2c42406](https://github.com/petauron/glivela/commit/2c424063b22ce7384650fa80a6c54d6b26e9f487)), closes [#309](https://github.com/petauron/glivela/issues/309)

## [0.10.2](https://github.com/petauron/glivela/compare/v0.10.1...v0.10.2) (2026-12-01)


### Bug Fixes

* **ui:** clarify first-use setup and route diagnostics ([#305](https://github.com/petauron/glivela/issues/305)) ([6930e26](https://github.com/petauron/glivela/commit/6930e26bc15ee0d2fef400ac6a677c81e4dbc293)), closes [#303](https://github.com/petauron/glivela/issues/303)

## [0.10.1](https://github.com/petauron/glivela/compare/v0.10.0...v0.10.1) (2026-12-01)


### Bug Fixes

* **routes:** complete landing group migration ([dfe63d7](https://github.com/petauron/glivela/commit/dfe63d7d3f9a2aab7a92ed43674f51034bf077c8)), closes [#301](https://github.com/petauron/glivela/issues/301)

## [0.10.0](https://github.com/petauron/glivela/compare/v0.9.0...v0.10.0) (2026-11-30)


### Features

* **cli:** support mode=node-pair in retire-node ([#300](https://github.com/petauron/glivela/issues/300)) ([037587c](https://github.com/petauron/glivela/commit/037587cac02196c728a45862820b6a260bdaf976))
* guide first-time operators to a usable subscription ([#293](https://github.com/petauron/glivela/issues/293)) ([ede7799](https://github.com/petauron/glivela/commit/ede779991dbd326f22e478ff1e267593dbfeebd8)), closes [#290](https://github.com/petauron/glivela/issues/290)
* **ui:** add global privacy eye toggle for screenshot redaction ([#296](https://github.com/petauron/glivela/issues/296)) ([c81a9ed](https://github.com/petauron/glivela/commit/c81a9edbc3355fe6a7dd1e7ece47da74605fadcc))
* **ui:** use canonical vastora-official/glivela workspace identity ([#298](https://github.com/petauron/glivela/issues/298)) ([b9188fd](https://github.com/petauron/glivela/commit/b9188fd8a6217cc0ce4744f275e2ff7a7dca1112))

## [0.9.0](https://github.com/petauron/glivela/compare/v0.8.0...v0.9.0) (2026-11-30)


### Features

* **routes:** support reusable landing groups ([#286](https://github.com/petauron/glivela/issues/286)) ([e83e4a0](https://github.com/petauron/glivela/commit/e83e4a0689a2910d431f67f54c0c7d97ccef0132)), closes [#284](https://github.com/petauron/glivela/issues/284)
* **ui:** add fixed exits to relay pools ([#287](https://github.com/petauron/glivela/issues/287)) ([8b5df5a](https://github.com/petauron/glivela/commit/8b5df5a00b52a0bb995c959b8865484beda74500)), closes [#285](https://github.com/petauron/glivela/issues/285)


### Bug Fixes

* **control:** automatically retry failed or expired route checks with backoff ([#289](https://github.com/petauron/glivela/issues/289)) ([0c6d9cd](https://github.com/petauron/glivela/commit/0c6d9cd963fa6244a5985ae7516f5ecd5b54a75e))
* **ui:** distinguish single-hop, two-hop, and three-hop routes ([6382a45](https://github.com/petauron/glivela/commit/6382a4574447e9dc957028b5b1478b268c9eef07))
* **ui:** stream route and cutover state through gRPC ([#282](https://github.com/petauron/glivela/issues/282)) ([f640988](https://github.com/petauron/glivela/commit/f64098806894b012f267c0d0370f0b669f8095cd))

## [0.8.0](https://github.com/petauron/glivela/compare/v0.7.2...v0.8.0) (2026-11-30)


### Features

* **ui:** streamline corridor add-entry picker ([#281](https://github.com/petauron/glivela/issues/281)) ([89cb68e](https://github.com/petauron/glivela/commit/89cb68e657da5d8df32dd79f60c492bc3f83adad)), closes [#280](https://github.com/petauron/glivela/issues/280)


### Bug Fixes

* **control:** allow 5s forward clock skew for node observations ([#277](https://github.com/petauron/glivela/issues/277)) ([3afa056](https://github.com/petauron/glivela/commit/3afa05602625c4ef3ed64a374e881938945dffc8))

## [0.7.2](https://github.com/petauron/glivela/compare/v0.7.1...v0.7.2) (2026-11-30)


### Bug Fixes

* **ui:** reuse managed host addresses for relay members ([#274](https://github.com/petauron/glivela/issues/274)) ([dfac5dc](https://github.com/petauron/glivela/commit/dfac5dc00fb9617291a036724eaeba636a4aee4d)), closes [#273](https://github.com/petauron/glivela/issues/273)

## [0.7.1](https://github.com/petauron/glivela/compare/v0.7.0...v0.7.1) (2026-11-30)


### Bug Fixes

* **ui:** clarify relay pool configuration ([#269](https://github.com/petauron/glivela/issues/269)) ([8b1e1b6](https://github.com/petauron/glivela/commit/8b1e1b6981fd3b108e0ecc992c26382f42a2d38e)), closes [#266](https://github.com/petauron/glivela/issues/266)
* **ui:** trim repetitive Glivela panel copy ([8d436da](https://github.com/petauron/glivela/commit/8d436da1514f07b4e2282cddd07d147fc00df95b))

## [0.7.0](https://github.com/petauron/glivela/compare/v0.6.0...v0.7.0) (2026-11-29)


### Features

* **node:** support unified installation with on-demand roles ([ff36c66](https://github.com/petauron/glivela/commit/ff36c664617cd94906b32083e941c025915563e9))

## [0.6.0](https://github.com/petauron/glivela/compare/v0.5.0...v0.6.0) (2026-11-29)


### Features

* **ui:** separate route corridors and aggregate landing links ([#264](https://github.com/petauron/glivela/issues/264)) ([c35598c](https://github.com/petauron/glivela/commit/c35598c02a120891ec1803a413ef58b603ecc248)), closes [#263](https://github.com/petauron/glivela/issues/263)

## [0.5.0](https://github.com/petauron/glivela/compare/v0.4.0...v0.5.0) (2026-11-29)


### Features

* **relay-pool:** measure and display per-leg TCP latency for three-hop routes ([#262](https://github.com/petauron/glivela/issues/262)) ([34462b9](https://github.com/petauron/glivela/commit/34462b9f00655f7582caa821e895be450740cefc))
* **subscription:** return readable placeholder node when zero nodes are publishable ([#261](https://github.com/petauron/glivela/issues/261)) ([ef21806](https://github.com/petauron/glivela/commit/ef218060427d03ee1f5028306085b95af59c6dd3))
* **ui:** display region flags on Glivela nodes ([#254](https://github.com/petauron/glivela/issues/254)) ([8cc032d](https://github.com/petauron/glivela/commit/8cc032d5de7a6ccd9fe3bab4fe12b6ac905f31b1))
* **ui:** show live route traffic and group physical hosts ([#258](https://github.com/petauron/glivela/issues/258)) ([c9a803a](https://github.com/petauron/glivela/commit/c9a803a6f470c67b3d91bea4efc3d7d21b490f89)), closes [#255](https://github.com/petauron/glivela/issues/255) [#257](https://github.com/petauron/glivela/issues/257)

## [0.4.0](https://github.com/petauron/glivela/compare/v0.3.1...v0.4.0) (2026-11-29)


### Features

* **routes:** unify route management and topology ([#251](https://github.com/petauron/glivela/issues/251)) ([9839e4d](https://github.com/petauron/glivela/commit/9839e4d815e7c9c408a7a285d6280ca32f8722ab)), closes [#250](https://github.com/petauron/glivela/issues/250) [#249](https://github.com/petauron/glivela/issues/249) [#248](https://github.com/petauron/glivela/issues/248)

## [0.3.1](https://github.com/petauron/glivela/compare/v0.3.0...v0.3.1) (2026-11-28)


### Bug Fixes

* **ui:** compact the relay topology on large deployments ([#246](https://github.com/petauron/glivela/issues/246)) ([88c91a3](https://github.com/petauron/glivela/commit/88c91a3e3b1b880d56e4c7fd7f524cb41053c67c)), closes [#245](https://github.com/petauron/glivela/issues/245)

## [0.3.0](https://github.com/petauron/glivela/compare/v0.2.1...v0.3.0) (2026-11-28)


### Features

* **relay-pool:** Phase 1 dynamic relay pools, single-port 24000 EIH, and staged cutover ([#242](https://github.com/petauron/glivela/issues/242)) ([bf3a8f1](https://github.com/petauron/glivela/commit/bf3a8f1e7db6669ed39bee9d0ce71b91d4743d1f))
* **relay-pool:** Phase 2 management panel, SVG topology, and docs ([#244](https://github.com/petauron/glivela/issues/244)) ([30925a0](https://github.com/petauron/glivela/commit/30925a00aef8a4d1760323dcf10b11a64ef0d404))

## [0.2.1](https://github.com/petauron/glivela/compare/v0.2.0...v0.2.1) (2026-11-26)


### Bug Fixes

* **control:** cache verified archive stat and coalesce steady-state heartbeat commits ([#238](https://github.com/petauron/glivela/issues/238)) ([72a2958](https://github.com/petauron/glivela/commit/72a2958a054ef42721c48bd2bc61dec4fbf9df25))

## [0.2.0](https://github.com/petauron/glivela/compare/v0.1.1...v0.2.0) (2026-11-25)


### Features

* retire client-side chains across control plane, subscriptions, and UI ([#226](https://github.com/petauron/glivela/issues/226)) ([44686e5](https://github.com/petauron/glivela/commit/44686e52dfbaeda17a0f0b0a3b8bab76d46df57a))

## [0.1.1](https://github.com/petauron/glivela/compare/v0.1.0...v0.1.1) (2026-11-22)


### Bug Fixes

* **control:** decouple speed watch snapshots and bound write deadlines ([#223](https://github.com/petauron/glivela/issues/223)) ([d435a17](https://github.com/petauron/glivela/commit/d435a17f56e51a3a86df492da6efe0ac073a0828)), closes [#14](https://github.com/petauron/glivela/issues/14)

## [0.1.0](https://github.com/petauron/glivela/compare/v0.1.0-alpha.165...v0.1.0) (2026-11-21)


### Features

* **ui:** expose hideNative toggle for server routes ([#210](https://github.com/petauron/glivela/issues/210)) ([ea9d9d5](https://github.com/petauron/glivela/commit/ea9d9d51f0ab4a1e723e75563af0e7e30e617a61))


### Bug Fixes

* **landing:** block UDP 443 in kernel firewall for XUDP egress ([#213](https://github.com/petauron/glivela/issues/213)) ([351794d](https://github.com/petauron/glivela/commit/351794d345edc0e4754e231218551f6e707e9ad1))
* **xray:** disable Xray access logging via immutable render versions and migration ([#212](https://github.com/petauron/glivela/issues/212)) ([8fe9840](https://github.com/petauron/glivela/commit/8fe9840265e681cb019377e1586f776e080b639e))


### Miscellaneous Chores

* **release:** graduate Glivela from alpha to 0.1.0 ([#219](https://github.com/petauron/glivela/issues/219)) ([9b76b5d](https://github.com/petauron/glivela/commit/9b76b5ddbc07beb3c58440a2c0860cadd1ecfa7e))

## [0.1.0-alpha.165](https://github.com/petauron/glivela/compare/v0.1.0-alpha.164...v0.1.0-alpha.165) (2026-11-21)


### Performance Improvements

* **control:** omit unchanged desired config in Exchange and enable gRPC gzip ([#207](https://github.com/petauron/glivela/issues/207)) ([a7b67a5](https://github.com/petauron/glivela/commit/a7b67a5c1f8c2d0893c09c60aa3e7761e8841256)), closes [#206](https://github.com/petauron/glivela/issues/206)

## [0.1.0-alpha.164](https://github.com/petauron/glivela/compare/v0.1.0-alpha.163...v0.1.0-alpha.164) (2026-11-16)


### Bug Fixes

* **control:** wake startup recovery when control reconnects ([714b282](https://github.com/petauron/glivela/commit/714b28227c2841dd0c0cd4bfdf76b23dc1ae62ea))

## [0.1.0-alpha.163](https://github.com/petauron/glivela/compare/v0.1.0-alpha.162...v0.1.0-alpha.163) (2026-11-16)


### Bug Fixes

* **ui:** show recovered node availability accurately ([d634e4e](https://github.com/petauron/glivela/commit/d634e4e065e3f00562bbb2b63813e30af5c1b4aa))

## [0.1.0-alpha.162](https://github.com/petauron/glivela/compare/v0.1.0-alpha.161...v0.1.0-alpha.162) (2026-11-15)


### Features

* **network:** support isolated LXC TCP buffer tuning ([#199](https://github.com/petauron/glivela/issues/199)) ([4b1032d](https://github.com/petauron/glivela/commit/4b1032d7c246501eed8796a39a986dbe0e61eefc))

## [0.1.0-alpha.161](https://github.com/petauron/glivela/compare/v0.1.0-alpha.160...v0.1.0-alpha.161) (2026-11-15)


### Features

* enable managed UDP over SS2022 TCP routes ([#195](https://github.com/petauron/glivela/issues/195)) ([166192b](https://github.com/petauron/glivela/commit/166192b4d074c6b7b7c17deb5f97a1bdd1c62c06))

## [0.1.0-alpha.160](https://github.com/petauron/glivela/compare/v0.1.0-alpha.159...v0.1.0-alpha.160) (2026-11-15)


### Bug Fixes

* **network:** apply TCP memory budgets through the managed host ([#194](https://github.com/petauron/glivela/issues/194)) ([330c60c](https://github.com/petauron/glivela/commit/330c60cff7ea2e331d0fddc5376b3be34403cd8c))

## [0.1.0-alpha.159](https://github.com/petauron/glivela/compare/v0.1.0-alpha.158...v0.1.0-alpha.159) (2026-11-15)


### Performance Improvements

* **control:** detach immutable archives from durable traffic ledger ([#192](https://github.com/petauron/glivela/issues/192)) ([4eb856e](https://github.com/petauron/glivela/commit/4eb856e14fbfea43a58e931e30b4041a0d11039e))

## [0.1.0-alpha.158](https://github.com/petauron/glivela/compare/v0.1.0-alpha.157...v0.1.0-alpha.158) (2026-11-15)


### Features

* **control:** manage TCP memory budgets by host memory tier ([#189](https://github.com/petauron/glivela/issues/189)) ([14c7b5a](https://github.com/petauron/glivela/commit/14c7b5a49ef813c0dcee32c862a0ea50ec6671f2)), closes [#18](https://github.com/petauron/glivela/issues/18)

## [0.1.0-alpha.157](https://github.com/petauron/glivela/compare/v0.1.0-alpha.156...v0.1.0-alpha.157) (2026-11-14)


### Bug Fixes

* **control:** complete returned entry retirement without stale receipts ([#184](https://github.com/petauron/glivela/issues/184)) ([0f86a6b](https://github.com/petauron/glivela/commit/0f86a6bec89eabb56b54de0ffebd9e5b58d94191))
* **control:** prune retired entry configuration without losing history ([d468f80](https://github.com/petauron/glivela/commit/d468f805d18d826e4b1f996e57b365092de3c479))

## [0.1.0-alpha.156](https://github.com/petauron/glivela/compare/v0.1.0-alpha.155...v0.1.0-alpha.156) (2026-11-14)


### Bug Fixes

* **ci:** prepare version PRs with the existing maintainer identity ([065ccc6](https://github.com/petauron/glivela/commit/065ccc6c6f8096845580da6dc03386f99a9fa6a0))
* **control:** permanently retire returned offline entries ([#182](https://github.com/petauron/glivela/issues/182)) ([d5e70fd](https://github.com/petauron/glivela/commit/d5e70fd1d334202d89c8a9ea8cf1eb47c202819b))

## [0.1.0-alpha.155](https://github.com/petauron/glivela/compare/v0.1.0-alpha.154...v0.1.0-alpha.155) (2026-11-14)


### Features

* support managed public 443 dual-stack REALITY ingress ([#176](https://github.com/petauron/glivela/issues/176)) ([f9f5838](https://github.com/petauron/glivela/commit/f9f5838fd157d573a2863ea7930172ce53b21320))

## [0.1.0-alpha.154](https://github.com/petauron/glivela/compare/v0.1.0-alpha.153...v0.1.0-alpha.154) (2026-11-14)


### Bug Fixes

* reconcile backup probe caches and current host names ([#174](https://github.com/petauron/glivela/issues/174)) ([d8b76ae](https://github.com/petauron/glivela/commit/d8b76ae806956562df2dce5885886f3cff4c4165))

## [0.1.0-alpha.153](https://github.com/petauron/glivela/compare/v0.1.0-alpha.152...v0.1.0-alpha.153) (2026-11-14)


### Bug Fixes

* **routes:** migrate existing native server landing authority ([#171](https://github.com/petauron/glivela/issues/171)) ([20e5205](https://github.com/petauron/glivela/commit/20e5205fd1ba99d48956a3baa877d61c4f1ad797))

## [0.1.0-alpha.152](https://github.com/petauron/glivela/compare/v0.1.0-alpha.151...v0.1.0-alpha.152) (2026-11-14)


### Bug Fixes

* **routes:** own server transport resources independently ([#168](https://github.com/petauron/glivela/issues/168)) ([b2cc8a9](https://github.com/petauron/glivela/commit/b2cc8a96ac71c80354f8d9070d1c7835f33f0b9f))

## [0.1.0-alpha.151](https://github.com/petauron/glivela/compare/v0.1.0-alpha.150...v0.1.0-alpha.151) (2026-11-14)


### Bug Fixes

* **routes:** preserve withdrawn credentials during record deletion ([#165](https://github.com/petauron/glivela/issues/165)) ([88b48b8](https://github.com/petauron/glivela/commit/88b48b841de1be0381b8a4443d953a02a3438a58))

## [0.1.0-alpha.150](https://github.com/petauron/glivela/compare/v0.1.0-alpha.149...v0.1.0-alpha.150) (2026-11-14)


### Bug Fixes

* **routes:** delete withdrawn disabled route records ([#162](https://github.com/petauron/glivela/issues/162)) ([9a70abf](https://github.com/petauron/glivela/commit/9a70abfb2c3b1518bc6a4314b22afd71d67a09b5))

## [0.1.0-alpha.149](https://github.com/petauron/glivela/compare/v0.1.0-alpha.148...v0.1.0-alpha.149) (2026-11-14)


### Features

* **routes:** reuse enrolled private SS2022 listeners for server forwarding ([#160](https://github.com/petauron/glivela/issues/160)) ([4cbb754](https://github.com/petauron/glivela/commit/4cbb7544f527f86791e98150e01ca7f464426acd))

## [0.1.0-alpha.148](https://github.com/petauron/glivela/compare/v0.1.0-alpha.147...v0.1.0-alpha.148) (2026-11-13)


### Bug Fixes

* safely retry failed peer startup acceptance ([#157](https://github.com/petauron/glivela/issues/157)) ([b6a5ec0](https://github.com/petauron/glivela/commit/b6a5ec07becfd09d5b440cb427d31f301a30c9ba))

## [0.1.0-alpha.147](https://github.com/petauron/glivela/compare/v0.1.0-alpha.146...v0.1.0-alpha.147) (2026-11-13)


### Bug Fixes

* render native Shadowrocket REALITY fingerprints ([#154](https://github.com/petauron/glivela/issues/154)) ([792c9c9](https://github.com/petauron/glivela/commit/792c9c9c685be14d5e5466a86bf6ed453f6364df))

## [0.1.0-alpha.146](https://github.com/petauron/glivela/compare/v0.1.0-alpha.145...v0.1.0-alpha.146) (2026-11-13)


### Features

* add native Shadowrocket routing profile ([#152](https://github.com/petauron/glivela/issues/152)) ([0879f5f](https://github.com/petauron/glivela/commit/0879f5fd48b7324feb23383e7e0533a48bbd6eb7))

## [0.1.0-alpha.145](https://github.com/petauron/glivela/compare/v0.1.0-alpha.144...v0.1.0-alpha.145) (2026-11-13)


### Features

* **subscription:** add optional Aethersailor Full profile ([#149](https://github.com/petauron/glivela/issues/149)) ([aa3cb92](https://github.com/petauron/glivela/commit/aa3cb92628091743cbae84b0f2ea5243fdb4361e))

## [0.1.0-alpha.144](https://github.com/petauron/glivela/compare/v0.1.0-alpha.143...v0.1.0-alpha.144) (2026-11-13)


### Bug Fixes

* **control:** retry transient encrypted startup probes within deadline ([#146](https://github.com/petauron/glivela/issues/146)) ([c5e2406](https://github.com/petauron/glivela/commit/c5e2406094465f5edae5a92da69394c5ef606483))

## [0.1.0-alpha.143](https://github.com/petauron/glivela/compare/v0.1.0-alpha.142...v0.1.0-alpha.143) (2026-11-13)


### Features

* **control:** accept independent managed ingress domains ([#144](https://github.com/petauron/glivela/issues/144)) ([632badf](https://github.com/petauron/glivela/commit/632badf0445f756797203213434d5fc1982094aa))

## [0.1.0-alpha.142](https://github.com/petauron/glivela/compare/v0.1.0-alpha.141...v0.1.0-alpha.142) (2026-11-13)


### Bug Fixes

* **node:** remove exact IPv6 landing policy on public interfaces ([#142](https://github.com/petauron/glivela/issues/142)) ([c25fbbf](https://github.com/petauron/glivela/commit/c25fbbf1a281ee30090b83c11be992f7279832b3))
* **subscription:** advertise TCP-only routes to URI clients ([#141](https://github.com/petauron/glivela/issues/141)) ([3e7272d](https://github.com/petauron/glivela/commit/3e7272dac7c777fcd1af343f32aa9c6c8bf309eb))

## [0.1.0-alpha.141](https://github.com/petauron/glivela/compare/v0.1.0-alpha.140...v0.1.0-alpha.141) (2026-11-13)


### Features

* **chains:** support exact private IPv4 client links ([#138](https://github.com/petauron/glivela/issues/138)) ([0630560](https://github.com/petauron/glivela/commit/0630560ce3c81cc6cc093e136aa639e3d318411d))

## [0.1.0-alpha.140](https://github.com/petauron/glivela/compare/v0.1.0-alpha.139...v0.1.0-alpha.140) (2026-11-13)


### Features

* safely add an isolated role to an existing native node ([#74](https://github.com/petauron/glivela/issues/74)) ([61d3b8c](https://github.com/petauron/glivela/commit/61d3b8c4a8869d64b418130855b257697c1e22ac))


### Bug Fixes

* **subscription:** use Taiwan flag for TW display prefix ([#135](https://github.com/petauron/glivela/issues/135)) ([00c9c2d](https://github.com/petauron/glivela/commit/00c9c2dd35be349bc592e3a22f5225dc82cba62f))

## [0.1.0-alpha.139](https://github.com/petauron/glivela/compare/v0.1.0-alpha.138...v0.1.0-alpha.139) (2026-11-13)


### Bug Fixes

* **network:** isolate gate cleanup by destination port ([226b2e6](https://github.com/petauron/glivela/commit/226b2e61fa55f20704bcffe1a1dafd0c2b54cbd3))

## [0.1.0-alpha.138](https://github.com/petauron/glivela/compare/v0.1.0-alpha.137...v0.1.0-alpha.138) (2026-11-13)


### Features

* **routes:** retain three-hop SS2022 paths in server forwarding ([#130](https://github.com/petauron/glivela/issues/130)) ([9c870c9](https://github.com/petauron/glivela/commit/9c870c9cd223ded440d3fc1c4155a1f61a8ac7d0))

## [0.1.0-alpha.137](https://github.com/petauron/glivela/compare/v0.1.0-alpha.136...v0.1.0-alpha.137) (2026-11-13)


### Bug Fixes

* **routes:** retry one timed-out startup identity proof ([#127](https://github.com/petauron/glivela/issues/127)) ([5f6b4ab](https://github.com/petauron/glivela/commit/5f6b4abb4b9e4ef35990df612c56d7de6ff2df8c))

## [0.1.0-alpha.136](https://github.com/petauron/glivela/compare/v0.1.0-alpha.135...v0.1.0-alpha.136) (2026-11-12)


### Bug Fixes

* **routes:** publish bound SS2022 server listeners end to end ([#125](https://github.com/petauron/glivela/issues/125)) ([b071dc1](https://github.com/petauron/glivela/commit/b071dc13079681c6593d01e04a8a877334fa9353))

## [0.1.0-alpha.135](https://github.com/petauron/glivela/compare/v0.1.0-alpha.134...v0.1.0-alpha.135) (2026-11-12)


### Bug Fixes

* **routes:** admit canonical public IPv6 entry peers ([#123](https://github.com/petauron/glivela/issues/123)) ([b8b93f9](https://github.com/petauron/glivela/commit/b8b93f906e0e1a08a85e615352ff2c3a7a7c3aac))

## [0.1.0-alpha.134](https://github.com/petauron/glivela/compare/v0.1.0-alpha.133...v0.1.0-alpha.134) (2026-11-12)


### Features

* **routes:** reuse enrolled public SS2022 listeners for server forwarding ([#121](https://github.com/petauron/glivela/issues/121)) ([1da4f8b](https://github.com/petauron/glivela/commit/1da4f8b226e27dc3bdb51eb997aa78e55ab87544))

## [0.1.0-alpha.133](https://github.com/petauron/glivela/compare/v0.1.0-alpha.132...v0.1.0-alpha.133) (2026-11-12)


### Bug Fixes

* **control:** authorize independently enrolled server landings ([bc96bc5](https://github.com/petauron/glivela/commit/bc96bc5a5538ac968d91a90da319245250e7d0f0))

## [0.1.0-alpha.132](https://github.com/petauron/glivela/compare/v0.1.0-alpha.131...v0.1.0-alpha.132) (2026-11-12)


### Bug Fixes

* **retirement:** preserve non-target history and service file owners ([#117](https://github.com/petauron/glivela/issues/117)) ([a2a8b1b](https://github.com/petauron/glivela/commit/a2a8b1ba8e0f50a1b8aed9257cb66e47c9cd5a85))

## [0.1.0-alpha.131](https://github.com/petauron/glivela/compare/v0.1.0-alpha.130...v0.1.0-alpha.131) (2026-11-12)


### Performance Improvements

* **control:** reduce native inspection and speed wake overhead ([#115](https://github.com/petauron/glivela/issues/115)) ([68b7074](https://github.com/petauron/glivela/commit/68b70746dc6d6ad65b3138bd13effa32a74ec8d5)), closes [#108](https://github.com/petauron/glivela/issues/108)

## [0.1.0-alpha.130](https://github.com/petauron/glivela/compare/v0.1.0-alpha.129...v0.1.0-alpha.130) (2026-11-12)


### Bug Fixes

* **retirement:** remove diagnostic history for retired pairs ([fda3b39](https://github.com/petauron/glivela/commit/fda3b39382b9a4bbf09d0f06409c993d66ed66e5))

## [0.1.0-alpha.129](https://github.com/petauron/glivela/compare/v0.1.0-alpha.128...v0.1.0-alpha.129) (2026-11-12)


### Bug Fixes

* **retirement:** allow creation of a new redaction audit ([6572ea8](https://github.com/petauron/glivela/commit/6572ea88a831f21f58638e044efdc098bccbcec5))

## [0.1.0-alpha.128](https://github.com/petauron/glivela/compare/v0.1.0-alpha.127...v0.1.0-alpha.128) (2026-11-12)


### Bug Fixes

* **retirement:** purge expired host history from retained archives ([#109](https://github.com/petauron/glivela/issues/109)) ([9fb7c9f](https://github.com/petauron/glivela/commit/9fb7c9f69089e5681a4160d42dc66cc74cea75b8))

## [0.1.0-alpha.127](https://github.com/petauron/glivela/compare/v0.1.0-alpha.126...v0.1.0-alpha.127) (2026-11-12)


### Bug Fixes

* **retirement:** clear volatile diagnostics by enrolled certificate ([#107](https://github.com/petauron/glivela/issues/107)) ([47cc65e](https://github.com/petauron/glivela/commit/47cc65e027299b99a08f988360bdfffaf29633bf))
* **retirement:** purge disabled route secrets without resetting shared usage ([#106](https://github.com/petauron/glivela/issues/106)) ([a666138](https://github.com/petauron/glivela/commit/a66613876365603fb63b8601cdb4ba69935f5abb))
* **retirement:** revoke and purge explicitly returned landings ([#104](https://github.com/petauron/glivela/issues/104)) ([6eb3b4b](https://github.com/petauron/glivela/commit/6eb3b4b72e1702a08b0c50814e29f026409d0bdc))

## [0.1.0-alpha.126](https://github.com/petauron/glivela/compare/v0.1.0-alpha.125...v0.1.0-alpha.126) (2026-11-11)


### Bug Fixes

* **control:** skip unchanged traffic checkpoint writes ([ff5bf3a](https://github.com/petauron/glivela/commit/ff5bf3a4b758469fa6341beb525738cf9b874098))

## [0.1.0-alpha.125](https://github.com/petauron/glivela/compare/v0.1.0-alpha.124...v0.1.0-alpha.125) (2026-11-11)


### Bug Fixes

* **control:** authenticate managed public forwarding through node mTLS ([5cb58cb](https://github.com/petauron/glivela/commit/5cb58cb054b0ca9c81fa99855063d6cab6ea470a))

## [0.1.0-alpha.124](https://github.com/petauron/glivela/compare/v0.1.0-alpha.123...v0.1.0-alpha.124) (2026-11-11)


### Bug Fixes

* **control:** preserve administrator network settings on reenrollment ([#97](https://github.com/petauron/glivela/issues/97)) ([9878712](https://github.com/petauron/glivela/commit/9878712f56a5f7a3f12b56046ca6e670ab1096a1))

## [0.1.0-alpha.123](https://github.com/petauron/glivela/compare/v0.1.0-alpha.122...v0.1.0-alpha.123) (2026-11-11)


### Features

* **routes:** reuse shared public SS2022 listener for server forwarding ([#95](https://github.com/petauron/glivela/issues/95)) ([3547680](https://github.com/petauron/glivela/commit/3547680e0755848e45144eb64aaf92b14778db55))

## [0.1.0-alpha.122](https://github.com/petauron/glivela/compare/v0.1.0-alpha.121...v0.1.0-alpha.122) (2026-11-11)


### Bug Fixes

* invalidate inactive pending route checks on restart ([#92](https://github.com/petauron/glivela/issues/92)) ([13bc632](https://github.com/petauron/glivela/commit/13bc632c518c68119ddcc5ec9eb9746815c992c4))

## [0.1.0-alpha.121](https://github.com/petauron/glivela/compare/v0.1.0-alpha.120...v0.1.0-alpha.121) (2026-11-10)


### Features

* bind client exits within one landing instance ([#90](https://github.com/petauron/glivela/issues/90)) ([7cbd8c1](https://github.com/petauron/glivela/commit/7cbd8c14edc0934bf27a3218c5a8b0224218774a))

## [0.1.0-alpha.120](https://github.com/petauron/glivela/compare/v0.1.0-alpha.119...v0.1.0-alpha.120) (2026-11-10)


### Features

* isolate client-only landings on shared hosts ([#88](https://github.com/petauron/glivela/issues/88)) ([99fb51a](https://github.com/petauron/glivela/commit/99fb51ad4e4b8de1d0f29a189b3b9dfdbb5f572f))

## [0.1.0-alpha.119](https://github.com/petauron/glivela/compare/v0.1.0-alpha.118...v0.1.0-alpha.119) (2026-11-10)


### Bug Fixes

* show bound host names when creating routes ([8cd837b](https://github.com/petauron/glivela/commit/8cd837bf2dbdfc582173896183da527ccc229f9d))

## [0.1.0-alpha.118](https://github.com/petauron/glivela/compare/v0.1.0-alpha.117...v0.1.0-alpha.118) (2026-11-10)


### Features

* support IPv4 entry to IPv6 relay chains ([489da09](https://github.com/petauron/glivela/commit/489da0966ea3a47d42a4cf2b9ce5338f34e092ef)), closes [#80](https://github.com/petauron/glivela/issues/80)
* support three-hop client chains ([0c0f55c](https://github.com/petauron/glivela/commit/0c0f55c23204c17101df975295b241d035ab52cb)), closes [#80](https://github.com/petauron/glivela/issues/80)


### Bug Fixes

* show unconfirmed three-hop runtime state ([aa4a7d7](https://github.com/petauron/glivela/commit/aa4a7d74eef055973739fc91d0ce874ea7b70576)), closes [#80](https://github.com/petauron/glivela/issues/80)

## [0.1.0-alpha.117](https://github.com/petauron/glivela/compare/v0.1.0-alpha.116...v0.1.0-alpha.117) (2026-11-10)


### Bug Fixes

* **control:** support explicit userspace private-network dialing ([#78](https://github.com/petauron/glivela/issues/78)) ([333c6b8](https://github.com/petauron/glivela/commit/333c6b830f8630804cd6938163fa26d071e62add))

## [0.1.0-alpha.116](https://github.com/petauron/glivela/compare/v0.1.0-alpha.115...v0.1.0-alpha.116) (2026-11-10)


### Bug Fixes

* **subscription:** configure landing region labels without changing routes ([#76](https://github.com/petauron/glivela/issues/76)) ([8e81af4](https://github.com/petauron/glivela/commit/8e81af4195a4531e9cdc6391a92f074df96faf59))

## [0.1.0-alpha.115](https://github.com/petauron/glivela/compare/v0.1.0-alpha.114...v0.1.0-alpha.115) (2026-11-08)


### Features

* **control:** configure path MTU per destination ([#30](https://github.com/petauron/glivela/issues/30)) ([e4997c2](https://github.com/petauron/glivela/commit/e4997c26567994dfd3211762b06b8ea9cb515d19))
* **panel:** restore node egress controls ([#57](https://github.com/petauron/glivela/issues/57)) ([821cba5](https://github.com/petauron/glivela/commit/821cba5efb3f204d03d6455bdb3bebc59fe12869))
* **runtime:** support OpenRC native nodes ([#55](https://github.com/petauron/glivela/issues/55)) ([50447b6](https://github.com/petauron/glivela/commit/50447b6b4e30d2165f3c145caa1e8e09a2f23fd5))
* **subscription:** add manual proxy ordering ([#26](https://github.com/petauron/glivela/issues/26)) ([b313733](https://github.com/petauron/glivela/commit/b31373380c6bf5c1644adad7f6255476809017b4))


### Bug Fixes

* **control:** allow activation retry for an unused fresh endpoint ([#48](https://github.com/petauron/glivela/issues/48)) ([9570096](https://github.com/petauron/glivela/commit/95700962a7cc8f27513efbda538122848b1b81c3))
* **control:** correct IPv6 client-chain latency and route labels ([#52](https://github.com/petauron/glivela/issues/52)) ([7949578](https://github.com/petauron/glivela/commit/79495781948d41046513f07cdbfabe04d7a7ad66))
* **control:** expire obsolete landing route checks ([#28](https://github.com/petauron/glivela/issues/28)) ([03de2d9](https://github.com/petauron/glivela/commit/03de2d93611d1bb8436dc350cea64870d1718767))
* **control:** preserve owned identity during legacy entry handover ([fa42792](https://github.com/petauron/glivela/commit/fa42792d0270127e32beb80dcbd99b8b9cb80125))
* **control:** recognize systemd-resolved ownership during entry staging ([f72fe6c](https://github.com/petauron/glivela/commit/f72fe6cdaa694dcd8d6064df9bcc882244124b0c))
* **control:** recover invalid initial local REALITY targets ([#59](https://github.com/petauron/glivela/issues/59)) ([7dcd307](https://github.com/petauron/glivela/commit/7dcd3079756e409909cc667460410c257201b81d))
* **control:** reopen partial entry inventories after restart ([#46](https://github.com/petauron/glivela/issues/46)) ([ef0f40a](https://github.com/petauron/glivela/commit/ef0f40a4a575f7cc9d653b249fd9d98240c7d919))
* **egress:** handle unreachable IP families in automatic TCP dialing ([#54](https://github.com/petauron/glivela/issues/54)) ([e1b3224](https://github.com/petauron/glivela/commit/e1b32241acbedfb05609a49745fdd1fd9171123e))
* preserve operator configuration across release handoff ([#23](https://github.com/petauron/glivela/issues/23)) ([202ca84](https://github.com/petauron/glivela/commit/202ca841334688f030c5b4c62173ff8bae9c89a5))
* recover landing firewall after public IP changes ([#34](https://github.com/petauron/glivela/issues/34)) ([461cfb6](https://github.com/petauron/glivela/commit/461cfb674d166de8211cede36b415a33f12e83d3))
* resolve IPv6 landing DNS through its fixed IPv6 exit ([d474679](https://github.com/petauron/glivela/commit/d47467951a08edd744d88f997113ab3cda25640b))
* resolve pinned runtime assets through the official API ([#71](https://github.com/petauron/glivela/issues/71)) ([87f0a9d](https://github.com/petauron/glivela/commit/87f0a9d7807c917d6f7e3f8d0a1c0af7de83bede))
* select IPv6 DNS for IPv6-only entries ([#64](https://github.com/petauron/glivela/issues/64)) ([555425f](https://github.com/petauron/glivela/commit/555425fa8f9d6807253b078fcaefb2c31ca47bd5))
* **subscription:** align labels and default order ([e7714d0](https://github.com/petauron/glivela/commit/e7714d0d321a091f91f564546fa93abf66b6ab97))
* support explicit IPv6-only client landings ([#69](https://github.com/petauron/glivela/issues/69)) ([b84073a](https://github.com/petauron/glivela/commit/b84073a80c9e25d28064763935a3cabed9c0328b))
* sync managed host display names ([b67e286](https://github.com/petauron/glivela/commit/b67e28603aa38a80f80f660dbbc99de2d0be1d62)), closes [#36](https://github.com/petauron/glivela/issues/36)
* 支持独立落地节点关联主机名称 ([00b39a1](https://github.com/petauron/glivela/commit/00b39a182a9a388efaf3546580fa4b75c8d2a9b4))

## [0.1.0-alpha.114](https://github.com/petauron/glivela/compare/v0.1.0-alpha.113...v0.1.0-alpha.114) (2026-11-08)


### Bug Fixes

* support explicit IPv6-only client landings ([#69](https://github.com/petauron/glivela/issues/69)) ([b84073a](https://github.com/petauron/glivela/commit/b84073a80c9e25d28064763935a3cabed9c0328b))

## [0.1.0-alpha.113](https://github.com/petauron/glivela/compare/v0.1.0-alpha.112...v0.1.0-alpha.113) (2026-11-08)


### Bug Fixes

* resolve IPv6 landing DNS through its fixed IPv6 exit ([d474679](https://github.com/petauron/glivela/commit/d47467951a08edd744d88f997113ab3cda25640b))

## [0.1.0-alpha.112](https://github.com/petauron/glivela/compare/v0.1.0-alpha.111...v0.1.0-alpha.112) (2026-11-08)


### Bug Fixes

* select IPv6 DNS for IPv6-only entries ([#64](https://github.com/petauron/glivela/issues/64)) ([555425f](https://github.com/petauron/glivela/commit/555425fa8f9d6807253b078fcaefb2c31ca47bd5))

## [0.1.0-alpha.111](https://github.com/petauron/glivela/compare/v0.1.0-alpha.110...v0.1.0-alpha.111) (2026-11-06)


### Bug Fixes

* **subscription:** align labels and default order ([e7714d0](https://github.com/petauron/glivela/commit/e7714d0d321a091f91f564546fa93abf66b6ab97))

## [0.1.0-alpha.110](https://github.com/petauron/glivela/compare/v0.1.0-alpha.109...v0.1.0-alpha.110) (2026-11-06)


### Features

* **panel:** restore node egress controls ([#57](https://github.com/petauron/glivela/issues/57)) ([821cba5](https://github.com/petauron/glivela/commit/821cba5efb3f204d03d6455bdb3bebc59fe12869))
* **runtime:** support OpenRC native nodes ([#55](https://github.com/petauron/glivela/issues/55)) ([50447b6](https://github.com/petauron/glivela/commit/50447b6b4e30d2165f3c145caa1e8e09a2f23fd5))


### Bug Fixes

* **control:** correct IPv6 client-chain latency and route labels ([#52](https://github.com/petauron/glivela/issues/52)) ([7949578](https://github.com/petauron/glivela/commit/79495781948d41046513f07cdbfabe04d7a7ad66))
* **control:** recover invalid initial local REALITY targets ([#59](https://github.com/petauron/glivela/issues/59)) ([7dcd307](https://github.com/petauron/glivela/commit/7dcd3079756e409909cc667460410c257201b81d))
* **egress:** handle unreachable IP families in automatic TCP dialing ([#54](https://github.com/petauron/glivela/issues/54)) ([e1b3224](https://github.com/petauron/glivela/commit/e1b32241acbedfb05609a49745fdd1fd9171123e))

## [0.1.0-alpha.109](https://github.com/petauron/glivela/compare/v0.1.0-alpha.108...v0.1.0-alpha.109) (2026-11-04)


### Bug Fixes

* **control:** allow activation retry for an unused fresh endpoint ([#48](https://github.com/petauron/glivela/issues/48)) ([9570096](https://github.com/petauron/glivela/commit/95700962a7cc8f27513efbda538122848b1b81c3))

## [0.1.0-alpha.108](https://github.com/petauron/glivela/compare/v0.1.0-alpha.107...v0.1.0-alpha.108) (2026-11-03)


### Bug Fixes

* **control:** reopen partial entry inventories after restart ([#46](https://github.com/petauron/glivela/issues/46)) ([ef0f40a](https://github.com/petauron/glivela/commit/ef0f40a4a575f7cc9d653b249fd9d98240c7d919))

## [0.1.0-alpha.107](https://github.com/petauron/glivela/compare/v0.1.0-alpha.106...v0.1.0-alpha.107) (2026-11-03)


### Bug Fixes

* **control:** recognize systemd-resolved ownership during entry staging ([f72fe6c](https://github.com/petauron/glivela/commit/f72fe6cdaa694dcd8d6064df9bcc882244124b0c))

## [0.1.0-alpha.106](https://github.com/petauron/glivela/compare/v0.1.0-alpha.105...v0.1.0-alpha.106) (2026-11-03)


### Bug Fixes

* 支持独立落地节点关联主机名称 ([00b39a1](https://github.com/petauron/glivela/commit/00b39a182a9a388efaf3546580fa4b75c8d2a9b4))

## [0.1.0-alpha.105](https://github.com/petauron/glivela/compare/v0.1.0-alpha.104...v0.1.0-alpha.105) (2026-11-03)


### Bug Fixes

* **control:** preserve owned identity during legacy entry handover ([fa42792](https://github.com/petauron/glivela/commit/fa42792d0270127e32beb80dcbd99b8b9cb80125))

## [0.1.0-alpha.104](https://github.com/petauron/glivela/compare/v0.1.0-alpha.103...v0.1.0-alpha.104) (2026-11-03)


### Bug Fixes

* sync managed host display names ([b67e286](https://github.com/petauron/glivela/commit/b67e28603aa38a80f80f660dbbc99de2d0be1d62)), closes [#36](https://github.com/petauron/glivela/issues/36)

## [0.1.0-alpha.103](https://github.com/petauron/glivela/compare/v0.1.0-alpha.102...v0.1.0-alpha.103) (2026-11-02)


### Bug Fixes

* recover landing firewall after public IP changes ([#34](https://github.com/petauron/glivela/issues/34)) ([461cfb6](https://github.com/petauron/glivela/commit/461cfb674d166de8211cede36b415a33f12e83d3))

## [0.1.0-alpha.102](https://github.com/petauron/glivela/compare/v0.1.0-alpha.101...v0.1.0-alpha.102) (2026-11-01)


### Features

* **control:** configure path MTU per destination ([#30](https://github.com/petauron/glivela/issues/30)) ([e4997c2](https://github.com/petauron/glivela/commit/e4997c26567994dfd3211762b06b8ea9cb515d19))

## [0.1.0-alpha.101](https://github.com/petauron/glivela/compare/v0.1.0-alpha.100...v0.1.0-alpha.101) (2026-11-01)


### Bug Fixes

* **control:** expire obsolete landing route checks ([#28](https://github.com/petauron/glivela/issues/28)) ([03de2d9](https://github.com/petauron/glivela/commit/03de2d93611d1bb8436dc350cea64870d1718767))

## [0.1.0-alpha.100](https://github.com/petauron/glivela/compare/v0.1.0-alpha.99...v0.1.0-alpha.100) (2026-11-01)


### Features

* **subscription:** add manual proxy ordering ([#26](https://github.com/petauron/glivela/issues/26)) ([b313733](https://github.com/petauron/glivela/commit/b31373380c6bf5c1644adad7f6255476809017b4))

## [0.1.0-alpha.99](https://github.com/petauron/glivela/compare/v0.1.0-alpha.98...v0.1.0-alpha.99) (2026-11-01)


### Bug Fixes

* preserve operator configuration across release handoff ([#23](https://github.com/petauron/glivela/issues/23)) ([202ca84](https://github.com/petauron/glivela/commit/202ca841334688f030c5b4c62173ff8bae9c89a5))

## 0.1.0-alpha.98

- Consolidated source baseline for the controller, native nodes and independent UI.
- Public examples use synthetic labels; operator-specific naming aliases and
  historical development/acceptance records are not part of this source baseline.

Release Please maintains subsequent release entries.
