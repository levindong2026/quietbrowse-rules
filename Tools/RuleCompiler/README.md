# RuleCompiler (build tool only)

This GPL-3.0 build tool is separate from the App and its runtime dependencies. It pins the official SafariConverterLib commit and verifies every source against the catalog before conversion. Retained source text makes the pinned baseline reproducible. Refreshing upstream lists requires reviewing new source hashes and licenses, then producing a new signed version.

```
swift run --package-path Tools/RuleCompiler -c release RuleCompiler \
  --sources Tools/RuleCompiler/Catalog/baseline.json \
  --output Resources/Rules/en --safari-version 17
```

The minimum supported Safari syntax is 17, matching the application's iOS 17/macOS 14 floor. Explicitly passing a newer Safari version requires separate versioned output; it must not replace the baseline for older clients.

`Catalog/zh.json` combines the pinned English sources with the separately licensed and pinned EasyList China input. It produces the distinct `20261017-zh-1` Chinese supplemental snapshot in `Resources/Rules/zh` using the same Safari 17 floor and app signing pin. Its coverage report distinguishes 134,024 converted Safari rules, the exception replication across four lists, 847 advanced rules and 124 audited unsupported inputs. Advanced executor coverage and actual iOS Safari acceptance are separate gates. Other regional datasets remain to be supplied and verified; resolving a language identifier alone does not establish regional filtering.

Output includes `rules-1.json` through `rules-4.json`, advanced-rule text, unsigned manifest payload and coverage/audit reports. Signing requires `--signing-key-file /private/path/raw-ed25519-key` (32 raw bytes), and produces `manifest-envelope.json` and `public-key.txt`. Keep private signing keys outside the repository. App runtime code consumes only authenticated envelopes and matching rule files.

The catalog now points to the user-authorized `https://quietbrowse-api.levingpt.com` Cloudflare service. The first online snapshot, `20261016-en-3`, preserves the previously authenticated four shard byte streams and signs new version/host metadata. A same-source converter rebuild reordered cosmetic rules and redistributed output, so byte reproducibility remains a release gate; do not replace immutable published bytes by rebuilding the same version. Use a new version for later changes, verify its signature/content and retain prior snapshot routes for clients in flight. The custom-domain snapshot `20261017-en-4` re-signs version/time/URLs with the same pin and keeps all four en3 shard byte streams unchanged. The old origin and immutable en3 paths are retained separately. Use [the rehost tool](../../Scripts/rehost_signed_rules.md) for metadata-only changes; do not rebuild identical version labels. Release-key custody and identifiers remain release work. Local tests or backend publication do not prove Safari permissions or release readiness.

All exception rules are repeated in every shard at their original positions relative to the ordinary rules assigned to that shard. If converter limits discard rules or replicated exceptions exceed shard capacity, conversion fails instead of publishing a truncated list. Unsupported inputs are recorded with their source and line number; advanced rule data require the separately implemented extension executor.
