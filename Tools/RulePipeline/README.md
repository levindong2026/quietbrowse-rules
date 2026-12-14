# 规则流水线

每天自动更新全部 37 种规则语言：拉取上游过滤列表 → 编译 Safari 内容拦截规则（4 组）和增强扩展数据 → 签名 → 上传到 Cloudflare R2。Worker 优先从 R2 读规则，R2 里没有的才回退到部署包里的静态文件。

| 文件 | 作用 |
| --- | --- |
| `sources.json` | 每种语言用哪些上游列表、许可证。GitHub 来源在构建时解析到默认分支的最新提交，发布的 catalog 里记录确切提交和 SHA-256。 |
| `preprocess.mjs` | 展开 `!#include` / `%include%`，按 Safari 环境求值 `!#if` |
| `build.mjs` | 拉取、编译、构建增强数据、签名，输出待上传目录和 `report.json` |
| `dns-blocklist.mjs` | 从 EasyList + EasyPrivacy、`baseline.tail` 中标了 `"dns": true` 的条目（QuietBrowse Illegal Ads）以及 `dns.extra` 的仅 DNS 列表提取整域名规则（`\|\|domain^`，无选项或只有 `$third-party`；hosts 格式 `0.0.0.0 域名` 也按整域名读取；来源标 `dnsNoOptionsOnly` 时只取无选项规则），处理 `@@` 例外，生成 DNS 过滤服务（`Services/DNS`）用的名单，放在 `r2/content/dns/`；也可单独运行：`node Tools/RulePipeline/dns-blocklist.mjs --output <目录> easylist.txt easyprivacy.txt` |
| `source-filters.mjs` | `local` 来源（本仓库 `lists/` 下的自有列表）读取，以及 `filter: "domain-rules"`：只保留某个列表的整域名网络规则（广告服务器、弹窗域名，选项只限请求类型和第三方），用于把地区列表的广告服务器部分放进所有语言 |
| `lists/quietbrowse-illegal-ads.txt` | QuietBrowse 自有列表（CC-BY-SA-3.0），见下文「违法广告覆盖」 |
| `lists/quietbrowse-site-fixes.txt` | QuietBrowse 自有列表（CC-BY-SA-3.0）：对比测试发现的「在 App 中打开」提示、App 安装横条、网站自营广告和空广告位（163、新浪、搜狐、Yahoo Japan、Naver、Bild、UOL、Le Monde），选择器均为自己阅读网站移动版标记所得 |
| `lists/quietbrowse-consent-walls.txt` | QuietBrowse 自有列表（GPL-3.0-only）：隐藏全屏 Cookie/「付费或同意」墙并恢复页面滚动，见下文「Cookie 墙」 |
| `archive-sources.mjs` | 把本次构建的对应源码（每种语言的 catalog、编译器实际读取的输入和其未过滤的上游原文、导出的构建源码）放进公开仓库 `sources` 分支的工作树；工作流在上传 R2 之前推送，见 `GPL.md` |
| `publish.mjs` | 上传到 R2：先传不可变快照，最后才更新各语言的 manifest 指针和 DNS 名单指针 `content/dns/current.json`；删除 14 天前的旧快照 |
| `.github/workflows/rules.yml` | 每天 03:17 UTC 运行，也可手动触发（可指定语言、可只构建不上传） |

## 规则来源

每种语言的规则 = `baseline.head` + 该语言的区域列表 + `baseline.tail`。基础部分的许可证：CC-BY-SA-3.0（EasyList 系列）、MIT（NoCoin）、GPL-3.0-only（uBlock filters、AdGuard 列表）、CC-BY-3.0 AND GPL-3.0-only（LMA 邮件跟踪像素）。App、增强扩展和 Worker 按 `Extensions/Enhanced/Resources/rule-metadata.js` 里每种语言的许可证表达式精确校验，基础部分每引入一种新许可证，所有语言的表达式都要改，旧版 App 会拒收新规则（`sources.test.mjs` 会检查）。2026-12 先后两次改动：NoCoin 进入基础部分后各语言加了 `MIT`；GPL 列表进入后加了 `CC-BY-3.0` 和 `GPL-3.0-only`（zh 另加 CJX 的 `LGPL-3.0-only`）。改动前编译的规则（App 内置的、已发布的快照）仍按原表达式（`rule-metadata.js` 的 `earlier`，每种语言可有多个）接受。GPL 来源的合规要求见下文「GPL 来源」和 `GPL.md`。

| 来源 | 位置 | 内容 | 许可证 |
| --- | --- | --- | --- |
| EasyList、EasyPrivacy | head（也用于 DNS） | 广告、跟踪器；EasyPrivacy 含挖矿服务器小节 `easyprivacy_trackingservers_mining.txt` | CC-BY-SA-3.0 |
| EasyList Cookie（10 个片段） | tail | Cookie 提示 | CC-BY-SA-3.0 |
| Fanboy's Annoyance：annoyance / notifications / newsletter / social（`easylist/easylist` 的 `fanboy-addon/`，按官方 `fanboy-annoyance.template` 的片段，另加 `fanboy_notifications_specific_uBO.txt`） | tail | 烦扰元素、App 推广与「在 App 中打开」横幅、通知授权提示、订阅弹窗、社交分享/关注组件、网页音效 | CC-BY-SA-3.0 |
| Adblock Warning Removal List（`easylist/antiadblockfilters`，非空的 7 个语言文件） | tail | 「请关闭广告拦截」提示 | CC-BY-SA-3.0 |
| 各语言区域列表 | 中间 | 见 `sources.json` 的 `locales` | 各自许可证，须与 rule-metadata.js 一致 |
| NoCoin Filter List（`hoshsadiq/adblock-nocoin-list`） | DNS（`dns.extra`，整份）；tail（`filter: "domain-rules"`，约 190 条整域名规则） | 网页挖矿脚本与矿池域名 | MIT |
| QuietBrowse Consent Walls（`lists/quietbrowse-consent-walls.txt`，自有，`filter: "compatible"`） | tail | 全屏 Cookie/「付费或同意」墙：`##` 由 Safari 内容拦截器隐藏，`#$#` 由增强扩展恢复滚动 | GPL-3.0-only |
| QuietBrowse Illegal Ads（`lists/quietbrowse-illegal-ads.txt`，自有） | tail，且 `dns: true` 也进 DNS | 成人/博彩/诈骗广告网络漏网的广告服务器与弹窗域名、1xBet 推广链接（`/L?tag=d_`、`refpa*`） | CC-BY-SA-3.0 |
| uBlock filters：Quick fixes、Unbreak、Privacy、Ads、Cookie Notices、Other Annoyances（`uBlockOrigin/uAssets` 的 `filters/`） | tail（`filter: "compatible"`） | 修复、跟踪器、广告、Cookie 提示、烦扰元素 | GPL-3.0-only |
| AdGuard Tracking Protection、Mobile Ads、Cookie Notices、Widgets、Mobile App Banners、Other Annoyances、Popups（`filters.adtidy.org/ios/filters/<id>.txt`，iOS 版本） | tail（`filter: "compatible"`） | 跟踪器、移动端广告、Cookie 提示、社交组件、App 横幅、烦扰元素、弹窗 | GPL-3.0-only |
| LMA's email tracking pixels and read-receipts（`leavemealone-app/email-trackers`） | tail（`filter: "compatible"`） | 网页邮件里的跟踪像素与已读回执 | 列表头 CC-BY-3.0，仓库 LICENSE GPL-3.0，两者都遵守 |
| 地区列表的广告服务器域名（EasyList China、Germany、Liste FR、Italy、Dutch、Spanish、Polish、Portuguese、Hebrew、Liste AR、IndianList、ABPindo，`filter: "domain-rules"`） | tail（已整份使用该列表的语言自动跳过） | 各地区第三方广告服务器、弹窗/弹底域名，包括中文成人/博彩「广告联盟」轮换域名 | CC-BY-SA-3.0 |
| EasyList China（`dnsNoOptionsOnly`） | 仅 DNS | 中文广告联盟（含成人/博彩广告轮换域名） | CC-BY-SA-3.0 |
| RU AdList `advblock/adservers.txt`（`dnsNoOptionsOnly`） | 仅 DNS | 俄语区广告/弹窗/诱导网络 | CC-BY-3.0 |
| YousList（`dnsNoOptionsOnly`，与 ko 的 Safari 来源相同） | 仅 DNS | 韩国广告服务器 | CC-BY-4.0 |

## GPL 来源

2026-12 起规则来源可以用 GPL/LGPL 许可的过滤列表（仍优先 Apache、MIT、CC 列表）。详细说明、各来源和合规要求在 `GPL.md`，要点：

- 只用规则数据，不复制 uBlock Origin 或 AdGuard 的代码（scriptlet 实现、资源、转换器运行时）。GPL 来源一律用 `filter: "compatible"`（`source-filters.mjs` 的 `compatibleRules`）：去掉 Safari 转换器和增强引擎都无法执行的规则（`$redirect`、`$removeparam`、`$csp`、HTML 过滤、原始 JavaScript 等），统一 uBO 选项拼写，并且绝不整站拦截（丢弃带 `$document` 的拦截规则，`$all` 收窄到子资源）。编译后 `supportedAdvancedRules` 再用增强引擎自己的解析器去掉它不支持的 scriptlet 和高级规则，丢弃的行写在工作目录的 `advanced-dropped.txt`，数量记在 `report.json` 的 `advancedDropped`。
- 增强数据（`advanced.txt`）上限 512KB（App、扩展、Worker 同步，2026-12-13 从 256KB 提高）。所有来源的高级规则（脚本片段、CSS 注入、程序化选择器）逐条竞争预算：例外和页面级网络规则全部保留；QuietBrowse 自有列表（`local`）全部加入；其余先加入对所有网站生效的规则，再按规则所针对网站在 Tranco 热门网站榜（`site-ranking.mjs`，每次构建取最新的前 5 万）中的最高排名依次加入，估算值到 480KB 为止。`report.json` 记录所用榜单 id（`siteRanking`），每种语言的 `advanced.coveredRank` 表示排名在此之前的网站规则全部收录（2026-12-13 约前 4,300 名）。每个网页和框架都要编译全部增强数据，所以不再按整份列表收录，也没有继续放大上限。
- 所有服务端下发的规则（每种语言的 Safari 分片和增强数据）都含 GPL 衍生数据。每个快照的 catalog 记录每个输入的上游 URL、提交或版本、SHA-256 和许可证 URL（`licenseURL`）。
- 本流水线以 GPL-3.0 公开在 https://github.com/levindong2026/quietbrowse-rules ，让每个收到 GPL 衍生规则的人都能拿到对应源码。`main` 分支是构建源码：`Scripts/export_public_rules.mjs` 按 import 计算闭包导出（越界即失败，并扫描密钥和私有 URL），`public-rules-sync.yml` 在相关文件变动时自动推送。`sources` 分支是每次仍在提供的发布的确切输入和构建源码：`rules.yml` 的「Publish corresponding source」步骤在「Publish to R2」之前运行 `archive-sources.mjs` 并推送，失败则不上传任何规则。两个工作流都用公开仓库的写入 deploy key（Secret `PUBLIC_RULES_DEPLOY_KEY`）。
- App 二进制不含 GPL 材料：App 内置的规则（`Resources/Rules/*`、`Resources/RemoteRules/*`）和编进 Safari 扩展的增强数据都是 `Tools/RuleCompiler` 从非 GPL 的固定快照构建的；每日流水线不写 `Resources/`。`bundled-rules.test.mjs` 检查这一点。App 只在运行时从规则服务下载 GPL 衍生规则（作为数据），随 App 附带的只是许可证文本和声明（`Resources/Licenses/`、`Resources/ThirdPartyNotices.md`）。

## Cookie 墙

uBlock Origin 和 AdGuard 对 corriere.it、marca.com、forbes.com、spiegel.de 这类全屏 Cookie 墙用 `trusted-click-element` 自动点「接受」，等于替用户同意跟踪；增强扩展不实现这个 scriptlet（也不能复制 GPL 代码）。`lists/quietbrowse-consent-walls.txt` 改为隐藏墙本身，并在墙存在时（`:has(...)`，或 Sourcepoint 的 `html.sp-message-open`）把 html/body 的 `overflow` 恢复为 `auto`、body 的 `position` 恢复为 `static`，不替用户做任何选择。只收墙后面内容可读的网站，否则会剩一个空页面。墙的标记（类名、id、同一同意平台的网站）取自 uBlock 和 AdGuard 的 Cookie 列表，所以这份列表用 GPL-3.0-only。新增网站前先在 iPhone 对比测试里确认墙后有内容。

## 违法广告覆盖（成人、博彩、毒品、诈骗/假下载）

目标是拦截这类**广告**，不是拦截成人或博彩**网站**本身（那是家长控制，不在范围内，可作为以后的可选功能）。

- EasyList 已包含全部 `easylist_adult/` 小节（adservers、popup、thirdparty、specific、allowlist），EasyList 的 adservers / popup 小节也覆盖主要的弹窗与成人广告网络（ExoClick 系、TrafficJunky、JuicyAds、TrafficStars、PopAds、PropellerAds/Monetag、Adsterra、HilltopAds、Clickadu 等）。
- 地区列表的整域名规则（`filter: "domain-rules"`）让每种语言都拦截其他地区的广告服务器，例如中文盗版站上的成人/博彩广告联盟轮换域名、印尼的博彩横幅域名。只取 `||domain^` 加请求类型/第三方选项的规则；`$domain=`、`$document`/`$elemhide` 例外、路径规则和元素隐藏都不取，跨站误伤风险低。
- QuietBrowse Illegal Ads 只收有证据（广告网络官网/文档，或许可证兼容的独立列表）的广告域名，每条注明证据；Safari 里用 `$third-party`，网络本身的官网仍可访问，DNS 则整域名拦截。新增条目不得是成人/博彩目的地网站。
- DNS 只收广告服务器列表，并且地区列表标 `dnsNoOptionsOnly`：只取无选项的 `||domain^`。地区列表常把整个网站写成 `$third-party`（RU AdList 里的 adjarabet.com、24olimp.ru 等博彩网站，EasyList China 里的 15tianqi.com 天气站），在浏览器里只拦嵌入，到 DNS 就成了拦整个网站。ABPindo 的 `adult_thirdparty`（博彩/成人网站）因此也只进 Safari（只拦第三方加载和弹窗）。
- 现有行为（未改）：EasyList 自己的 `$third-party` 整域名规则仍进 DNS，其中包括 `easylist_adult/adult_thirdparty.txt` 里的部分成人站点；要彻底只拦广告，可以以后对 EasyList 也启用 `dnsNoOptionsOnly`（会少约一半 DNS 条目，需要评估）。

未采用：

| 候选 | 原因 |
| --- | --- |
| HaGeZi（Safari）、OISD | HaGeZi Multi NORMAL 已用于 DNS（2026-12-14 评估：补上 App 内广告 SDK，如 AdMob、AppLovin、Pangle、Unity/ironSource、Vungle、InMobi、优量汇；前 1 万网站中新增拦截的 179 个逐一核对，推送、表单、托管子域名等放进 `lists/quietbrowse-dns-exceptions.txt`）。进 Safari 未评估；OISD 未评估 |
| 1Hosts | MPL-2.0（不在允许清单内），且聚合了其他列表 |
| StevenBlack 统一 hosts | 仓库 MIT，但合并了 MVPS（CC BY-NC-SA 4.0）、someonewhocares（仅限非商业）、Peter Lowe（无许可证）；porn/gambling 扩展是拦网站，不在范围内 |
| Peter Lowe 列表 | 没有许可证声明 |
| AdAway hosts | 文件头写 CC-BY-3.0，但仓库 LICENSE.md 写网站内容为 GPLv3+，许可证有冲突 |
| ShadowWhisperer Ads（Unlicense） | 过于激进：含 `push.apple.com`（会断 iOS 推送）、`ads.google.com` 等广告主后台 |
| GoodbyeAds、anudeepND | 聚合来源无法逐一核实许可证 / 一年未更新 |
| blocklistproject | 已归档 |
| hostsVN、Mochi Filter、tiuxo/hosts 进 DNS | 按浏览器语义写的整域名条目到 DNS 太宽：hostsVN 含 perimeterx.net（反爬验证，拦了会断登录/结账）、appsflyer.com、emarketer.com；Mochi 含 `app.link`（Branch 深链）；tiuxo 含 bongacams.com、pcmax.jp 等整站。hostsVN、Mochi 仍在 vi、ja 的 Safari 规则里 |
| ShadowWhisperer / StevenBlack / ABPindo 的 Adult、Gambling 网站列表 | 拦网站而非广告（家长控制，可作为以后的可选开关） |

## 地区列表选择（App 界面语言）

App 界面语言里，葡萄牙语（pt-BR、pt-PT 都用 `pt`）、阿拉伯语（`ar`）、乌克兰语（`uk`）、瑞典语（`sv`）、土耳其语（`tr`）有自己的规则语言；繁体中文（zh-Hant）用 `zh`。语言只看第一个子标签（`RuleLocale.resolve`），只有 sr-ME 例外（`cnr`）。

| 语言 | 采用 | 许可证依据 |
| --- | --- | --- |
| pt | EasyList Portuguese（`easylist/easylistportuguese`，按 easylist-downloads 生成文件的 24 个片段顺序） | 列表头指向 https://easylist.to/pages/licence.html ，取 CC-BY-SA-3.0 |
| ar | Liste AR（`easylist/listear`） | 仓库 README 和列表头：CC-BY-SA-3.0 |
| uk | RU AdList core（与 ru 相同；含约 970 个 .ua 域名的规则，如 unian、ukr.net、pravda.com.ua）、RU AdList BitBlock、Ukrainian Ad & Privacy Filters（`ukrainianfilters/lists` 的 `combined/combined.txt`，`filter: "compatible"`） | 列表头：CC-BY-3.0；ukrainianfilters 仓库 LICENSE：GPL-3.0 |
| sv | Frellwit's Swedish Filter（`lassekongo83/Frellwits-filter-lists`，`filter: "compatible"`） | 仓库 LICENSE：GPL-3.0 |
| tr | AdGuard Turkish（`filters.adtidy.org/ios/filters/13.txt`，`filter: "compatible"`） | GPL-3.0（AdguardFilters 仓库 LICENSE） |
| zh（新增） | CJX's Annoyance List（`cjx82630/cjxlist` 的 `cjx-annoyance.txt` 和 `cjx-ublock.txt`，`filter: "compatible"`） | 仓库 LICENSE：LGPL-3.0 |
| ru（新增） | RU AdList BitBlock（`easylist/ruadlist` 的 `bitblockonly.txt`） | 列表头：CC-BY-3.0 |
| ro（新增） | ROLIST（`zoso.ro/pages/rolist.txt`） | 列表头：CC-BY-3.0 |

未采用：

| 语言 | 候选 | 原因 |
| --- | --- | --- |
| sv | Dandelion Sprout Swedish List | 已用 Frellwit's Swedish Filter；另含 Dandelicence 附加条件 |
| tr | bkrucarci/turk-adlist | CC-BY-SA-3.0，但 2023-12 后无更新，只有 hosts 格式（整站拦截，含 IP、adjust.com 等）和作者自称「实验性、可能弄坏网站」的通用隐藏列表 |
| tr | Anxarden/turkish-filterlists | CC-BY-4.0、在维护，但主列表整站拦截正常网站（kaspersky.com、lastpass.com、opera.com、cnet.com、各 VPN 官网、电子烟店）并拦 syndication.twitter.com（会断嵌入推文），超出广告拦截范围 |
| tr | Fanboy's Turkish | CC-BY-3.0，但 2019 年起官方不再维护 |
| bs/cnr/hr/sr/da/is/no 的替代 | Schacks Adblock Plus liste（丹麦）、sillkongen/icelandic_adblock_filters | 前者站点无法访问、找不到许可证声明；后者无许可证且 2022 年后无更新。没有找到非 GPL 的替代列表（GPL 现已允许，这几种语言照旧用 Dandelion Sprout） |

## 保护措施

- 某种语言拉取或编译失败、或规则数比线上少 20% 以上：这种语言本次不发布，线上旧版本继续有效；工作流标记失败，GitHub 会发邮件。
- 签名密钥必须与 App 内置公钥（`Resources/Rules/en/public-key.txt`）匹配，否则整个构建拒绝运行；两种 manifest 签名后都会用服务端校验器再检查一遍。
- 未签名的构建不能上传。
- DNS 名单少于 1000 个域名不生成；比线上指针里的数量少 20% 以上不上传（旧名单继续有效，发布步骤标记失败）。DNS 名单失败不影响各语言规则的发布，反之亦然。

## 本地运行

```bash
swift build --package-path Tools/RuleCompiler -c release
```

```bash
node Tools/RulePipeline/build.mjs --output /tmp/rules --locales en,zh
```

加 `--signing-key-file <32 字节私钥>`（或环境变量 `RULE_SIGNING_KEY_BASE64`）生成签名版本。上传：

```bash
node Tools/RulePipeline/publish.mjs --input /tmp/rules --dry-run true
```

## GitHub 仓库需要的 Secrets

| 名称 | 内容 |
| --- | --- |
| `RULE_SIGNING_KEY_BASE64` | 规则签名私钥（32 字节原始 Ed25519 种子）的 base64 |
| `CLOUDFLARE_API_TOKEN` | 只有 R2 读写权限的 API Token |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账号 ID |
| `PUBLIC_RULES_DEPLOY_KEY` | 公开仓库 `levindong2026/quietbrowse-rules` 的写入 deploy key（ed25519 私钥），用于推送导出的源码和每次发布的对应源码 |

## 已知取舍

- EasyList Cookie 的 `easylist_cookie_specific_uBO.txt` 和 Fanboy 的 `fanboy_newsletter_specific_uBO.txt` 自 2026-12-13 起收录（逐条按网站热度竞争增强数据预算）；前者只经 specific_hide 引入一次，international_specific_hide 仍跳过以免重复。
- NoCoin（MIT）在 Safari 里只取整域名规则（`filter: "domain-rules"`）：它的路径规则（如 `/c.wasm`）、按顶级域匹配所有第三方脚本/WebSocket 的正则规则和 `$csp` 规则太宽，不取；没写 `^` 的几条（如 `||coinimp.com$third-party`、`||freecontent.date`）也不取（DNS 名单同样不取）。保留的 5 条 `@@||…^$websocket` 例外很窄。DNS 名单照旧用整份列表。NoCoin 的 `$third-party` 域名在 DNS 里按整域名拦截，包括少数矿池官网（如 2miners.com、herominers.com），这是有意的。
- 2026-12 起允许 GPL 列表（见「GPL 来源」），此前因 GPL 未采用的 uBlock Origin filters / annoyances / quick fixes 和 AdGuard 烦扰、移动端列表已加入基础部分。仍未采用：Adblock Plus 的 `abp-filters-anti-cv`（过半规则是 ABP `#$#` 片段语法，AdGuard 转换器会当成 CSS 注入，无法使用；GitHub 仓库也已归档）。
- 无法在 Safari 原生规则里表达的弹窗例外规则：只去掉其中的 popup 部分、保留其他类型；如果只剩 popup，整条跳过（不会扩大成对所有类型生效）。每条都记录在 coverage.json 的 unsupported 里。
