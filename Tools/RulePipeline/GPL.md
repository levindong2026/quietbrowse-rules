# GPL compliance note (rule pipeline)

Since December 2026 the rule feeds may include filter lists licensed under the GNU GPL
(Apache, MIT and Creative Commons lists remain preferred). GPL material is kept out of the
app binary.

## Which feeds contain GPL-derived data

All server-delivered rule feeds (every rule locale's Safari shards and Extra data,
`/v1/rules/...` and `/v2/rules/...`) are built by `build.mjs` from `sources.json` and contain
GPL-derived rule data:

| Source | Licence | Feeds |
| --- | --- | --- |
| uBlock filters: Quick fixes, Unbreak, Privacy, Ads, Cookie Notices, Other Annoyances (`uBlockOrigin/uAssets`) | GPL-3.0 (https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE) | every locale |
| AdGuard Tracking Protection, Mobile Ads, Cookie Notices, Popups, Mobile App Banners, Other Annoyances, Widgets (`filters.adtidy.org/ios`) | GPL-3.0 (https://github.com/AdguardTeam/AdguardFilters/blob/master/LICENSE) | every locale |
| QuietBrowse Consent Walls (`Tools/RulePipeline/lists/quietbrowse-consent-walls.txt`, own list; wall markup taken from the uBlock and AdGuard cookie lists) | GPL-3.0-only (https://github.com/levindong2026/quietbrowse-rules/blob/main/LICENSE) | every locale |
| LMA's email tracking pixels and read-receipts (`leavemealone-app/email-trackers`) | repository LICENSE GPL-3.0, list header CC-BY-3.0; both honoured | every locale |
| AdGuard Turkish | GPL-3.0 | tr |
| Frellwit's Swedish Filter (`lassekongo83/Frellwits-filter-lists`) | GPL-3.0 | sv |
| Ukrainian Ad & Privacy Filters (`ukrainianfilters/lists`) | GPL-3.0 | uk |
| CJX's Annoyance List (`cjx82630/cjxlist`) | LGPL-3.0 | zh |
| Dandelion Sprout Nordic / Serbo-Croatian (already before) | GPL-3.0 AND Dandelicence 1.4 | da, is, no, bs, hr, cnr, sr |

The All Apps DNS blocklist (`content/dns/blocklists/<version>.txt`, read only by the
`quietbrowse-dns` resolver, never shipped to devices) also takes HaGeZi's Multi NORMAL
(`hagezi/dns-blocklists`, `adblock/multi.txt`, GPL-3.0,
https://github.com/hagezi/dns-blocklists/blob/main/LICENSE), from `sources.json` `dns.extra`.
Its metadata file (`<version>.json`) records the upstream URL, version, SHA-256 and licence of
every input. The list is used on the server only and not conveyed to anyone (GPL-3.0, unlike
AGPL, attaches no duty to server-side use); its build source is in the public repository anyway.

Each published snapshot's catalog (`content/pipeline/catalogs/<version>.json`) records the
exact upstream URL, commit or version, SHA-256 and licence of every input. The licence
expression of every feed is declared in `Extensions/Enhanced/Resources/rule-metadata.js`.

Only rule data is used. No uBlock Origin or AdGuard code (scriptlet implementations,
resources, converters' runtime) is copied into the app or the Safari extension. Rules whose
scriptlets the Extra engine does not implement are dropped by the pipeline
(`compatibleRules`, `supportedAdvancedRules` in `source-filters.mjs`, using the engine's own
parsers); they are never implemented by copying. The RuleCompiler build tool links AdGuard's
SafariConverterLib (GPL-3.0) and is not part of the app.

## Publication

The pipeline is public under GPL-3.0 at https://github.com/levindong2026/quietbrowse-rules, so
every recipient of a GPL-derived feed can obtain its corresponding source:

- `main` holds the build source: `Tools/RulePipeline`, `Tools/RuleCompiler` (with the vendored
  SafariConverterLib), `Scripts/build_remote_extra.mjs`, the `Scripts/lib/` modules it imports,
  the Extra engine's rule parsers in `Extensions/Enhanced/Resources/`,
  `Services/Cloudflare/remote-rule-assets.mjs`, the app's pinned rule public key and the
  QuietBrowseCore rule types RuleCompiler needs (inside a minimal `Package.swift`).
  `Scripts/export_public_rules.mjs` builds this tree: it computes the JavaScript closure from the
  imports and the Swift closure from the core types the compiler uses, fails on anything outside
  the allowed set, and scans for secrets and private URLs. The workflow `public-rules-sync.yml`
  runs it on every push to `main` that touches these paths, tests the export on its own and
  pushes it (commit message: the private commit SHA only). Our own files in it are licensed
  GPL-3.0-or-later there (its `NOTICE`); QuietBrowse Illegal Ads stays CC-BY-SA-3.0.
- `sources` holds, for every release still served, the exact inputs and the build source:
  `releases/<version>/` (catalogs, an input map per locale, `release.json`), `inputs/<sha256>.txt`
  (each compiler input and the unfiltered upstream text it came from; `build.mjs` keeps the
  latter in `work/upstream/` and `work/<locale>/upstream.json`, because URL sources have no
  pinned revision to fetch again) and `source/<sha256>.tar.gz` (the export tree that built it).
  `<version>` is the 12-digit stamp that starts each feed version. In `rules.yml`, the step
  "Publish corresponding source" runs `archive-sources.mjs` on the build output and
  force-pushes the branch as a single commit **before** "Publish to R2"; if it fails, nothing is
  uploaded. It keeps the releases of the last 14 days (publish.mjs's retention), plus each
  locale's latest release, and drops files no kept release references.
- Both workflows push with the write deploy key of the public repository (secret
  `PUBLIC_RULES_DEPLOY_KEY`). The default `GITHUB_TOKEN` cannot write to another repository.

Each feed's catalog keeps per-source licence URLs.

## The app binary contains no GPL material

- The rule data bundled into the app (`Resources/Rules/*`, `Resources/RemoteRules/*`, which
  `Scripts/generate_project.py` copies into the IPA, and the Extra data compiled into the
  Safari extension, `Extensions/Enhanced/Resources/rules*.json` and the page bundles) is the
  pinned non-GPL snapshot set (EasyList family, CC-BY-SA-3.0) built by `Tools/RuleCompiler`
  from `Tools/RuleCompiler/Catalog/*.json`. The daily pipeline never writes into `Resources/`.
- `bundled-rules.test.mjs` enforces this: bundled catalogs and compiler catalogs list no GPL
  or LGPL source, the copied fallback is byte-identical to the bundled snapshot, the
  extension's Extra data hashes match those snapshots, and the project generator copies rule
  data only from them.
- The app only downloads GPL-derived feeds at run time from the rule service, as data. The
  app ships licence texts and notices (`Resources/Licenses/`, `Resources/ThirdPartyNotices.md`)
  that credit these sources; those are notices, not GPL-covered material.
