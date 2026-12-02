# Manual subscription order

In **账户与订阅 → 账户详情 → 订阅排序**, move the currently publishable proxies
up or down and save. The same account's OpenClash/Mihomo proxy selection group
uses that order after the client refreshes its subscription. The link-list
format uses the same relative order for the proxy kinds it supports. `DIRECT`
remains last.

Use **线路概览 → 单跳代理** or **账户与订阅 → 订阅访问 → 单跳入口发布状态**
to compare authorized entries with the account's publishable proxies.

Names are display-only. Order is keyed by the existing native credential and
protocol or route ID (historical client-chain IDs remain read-only compatible
after client-side chain retirement). Saving changes only account presentation
data in the controller's `business.sqlite` database; it does not project node plans,
advance account policy revisions, regenerate keys/tokens, edit routes or alter
traffic. Consistent controller backups already contain this business file.

The administrator-only `POST /v1/admin/subscription-order` reads the account's
actual published inventory with `{ "accountId": "account-example" }`. It returns
`revision` as a decimal string, a metadata-only `inventory` fingerprint, and
`items` containing stable IDs, names, kinds, protocols, and an optional `entryId`
for native proxies. The response excludes connection keys and subscription URLs.
Saving adds `expectedRevision`, that `inventory`, and an
`ids` array containing each currently visible item exactly once. Stale revisions,
changed publication inventories, duplicates and foreign IDs are refused.

Existing quota, availability, authorization and runtime publication gates are
unchanged. Temporarily unavailable IDs retain their saved positions but never
become publishable because they appear in the order. Newly publishable native proxies
without a saved position follow the last currently visible saved native proxy;
if none is visible, they precede the saved items. Their own default relative
order is preserved, and saved items never move relative to one another. Other
new proxies still append in their existing default order. An absent order keeps
the current default. Re-read explicitly after a conflict; saving does not
silently overwrite another administrator's changes.
