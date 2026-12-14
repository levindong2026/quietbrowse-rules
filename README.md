# QuietBrowse rule feeds

Build pipeline and upstream sources for the Safari content-blocker rule feeds that the
QuietBrowse app downloads from https://quietbrowse-api.levingpt.com. Several feeds are derived from filter lists
licensed under the GNU GPL (uBlock filters, AdGuard filters, regional lists); this repository is
their Corresponding Source. It contains only the rule build, not the app. `main` is exported
automatically from the app's repository whenever one of these files changes.

| Path | What it is |
| --- | --- |
| `Tools/RulePipeline/` | Fetches the upstream lists in `sources.json`, builds every rule locale, signs and stages the feeds (`build.mjs`) |
| `Tools/RuleCompiler/` | Compiles filter lists to Safari content-blocker JSON; links AdGuard's SafariConverterLib (`Vendor/`, GPL-3.0) |
| `Scripts/build_remote_extra.mjs`, `Scripts/lib/` | Builds the "Extra" data (cosmetic and scriptlet rules) from the compiler output |
| `Extensions/Enhanced/Resources/` | The rule parsers of the Extra engine, used to keep only rules it supports |
| `Services/Cloudflare/remote-rule-assets.mjs` | The service's feed validator, used to check signed feeds before upload |
| `Packages/QuietBrowseCore/` | The rule types (manifest, sharding, locales) the compiler shares with the app |

## Build

Requires macOS 14 or later with Xcode 16 (Swift 6) and Node.js 24.

```bash
swift build --package-path Tools/RuleCompiler -c release
node Tools/RulePipeline/build.mjs --output out --locales en,sv
node --test Tools/RulePipeline/*.test.mjs
```

Without `--locales` every locale is built. Without a signing key (`--signing-key-file` or
`RULE_SIGNING_KEY_BASE64`) the build is unsigned: `out/r2/` then holds the same rule shards and
Extra data as a published feed, without the signature envelopes. Only the app's own key can sign
feeds the app accepts. The compiler inputs of each locale are in `out/work/<locale>/sources/`,
listed with URL, revision and SHA-256 in `out/work/<locale>/catalog.json`; the unfiltered upstream
texts are in `out/work/upstream/`. A GitHub token in `GITHUB_TOKEN` avoids API rate limits.

## Exact inputs of a published feed

`build.mjs` resolves each source to its latest upstream version at build time, so a later build can
differ. Before any feed is uploaded, the release's corresponding source is pushed to the branch
[`sources`](https://github.com/levindong2026/quietbrowse-rules/tree/sources) (`Tools/RulePipeline/archive-sources.mjs`); if that
push fails, nothing is published. For every release still served it holds:

- `releases/<version>/catalogs/<locale>.json`: the catalog the compiler read (upstream URL,
  revision, licence and SHA-256 of every input);
- `releases/<version>/inputs/<locale>.json`: for each catalog entry, the exact compiler input and the
  unfiltered upstream text it came from, both stored once in `inputs/<sha256>.txt`;
- `releases/<version>/release.json`, naming `source/<sha256>.tar.gz`: this repository's tree as used
  for the build.

`<version>` is the 12-digit UTC timestamp at the start of every feed version name (feed
`202612100317-sv` is in `releases/202612100317/`). Releases are kept as long as their feeds are
served (14 days, or longer for a locale's latest feed).

## Licences

The build scripts and tools in this repository are GPL-3.0-or-later (see `NOTICE` and `LICENSE`),
except `Tools/RuleCompiler/Vendor/SafariConverterLib` (GPL-3.0, AdGuard). QuietBrowse's own filter
lists in `Tools/RulePipeline/lists/`: `quietbrowse-illegal-ads.txt` and `quietbrowse-site-fixes.txt` are CC-BY-SA-3.0,
`quietbrowse-consent-walls.txt` is GPL-3.0-only, `quietbrowse-dns-exceptions.txt` is CC0-1.0. Each upstream filter
list keeps its own licence; `Tools/RulePipeline/sources.json` records it per source and
`Tools/RulePipeline/GPL.md` lists the GPL-licensed ones. The lists bundled in
`Tools/RuleCompiler/Catalog/` are EasyList family snapshots (CC-BY-SA-3.0).
