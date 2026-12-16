# Corresponding source of the published QuietBrowse rule feeds

This branch holds, for every rule feed release still served, the exact inputs and the build
source. It is rewritten by each release (a single commit), so it only contains current releases.

- `releases/<version>/release.json`: when the release was built, the feed versions of each locale
  and the build source archive. `<version>` is the 12-digit UTC stamp that starts each feed version
  (feed `202612100317-sv` belongs to `releases/202612100317/`).
- `releases/<version>/catalogs/<locale>.json`: the catalog the compiler read: upstream URL, revision,
  licence and SHA-256 of every input.
- `releases/<version>/inputs/<locale>.json`: for each catalog entry, the file in `inputs/` with the
  exact compiler input (`file`) and the unfiltered upstream text it was derived from (`upstreamFile`).
- `inputs/<sha256>.txt`: input files, named by their SHA-256.
- `source/<sha256>.tar.gz`: the build source (this repository's `main` tree as used for the build).

To rebuild a locale, unpack its source archive, build the compiler, then run
`Tools/RuleCompiler/.build/release/RuleCompiler --sources catalog.json --output out --safari-version 17`
with each input copied to the `path` its catalog entry names (relative to the catalog).
