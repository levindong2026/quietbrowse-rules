/// Exact data declarations from reviewed candidate metadata. Admission checks
/// neither grant rights nor publish a feed. Full notices/provenance accompany
/// release artifacts; an unlisted expression remains unavailable.
/// Keep in step with Extensions/Enhanced/Resources/rule-metadata.js.
enum EnhancedRuleLicense {
    private static let dandelion = "CC-BY-SA-3.0 AND GPL-3.0-only AND LicenseRef-Dandelicence-1.4"
    /// The shared baseline since December 2026: EasyList family (CC-BY-SA-3.0), NoCoin mining
    /// domains (MIT), uBlock filters and AdGuard lists (GPL-3.0-only), LMA email trackers
    /// (CC-BY-3.0 AND GPL-3.0-only). GPL-derived data arrives only in server-delivered feeds;
    /// the rules bundled into the app are built from non-GPL sources.
    private static let base = "CC-BY-3.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND MIT"

    /// Every current feed carries the shared baseline and its regional list; terms are sorted.
    private static let current: [String: String] = [
        "en": base, "de": base, "fr": base, "it": base, "nl": base, "he": base,
        "hi": base, "es": base, "id": base, "ms": base, "pl": base, "pt": base, "ar": base,
        "ro": base, "vi": base, "mk": base, "ru": base, "uk": base, "sv": base, "tr": base,
        "zh": "CC-BY-3.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND LGPL-3.0-only AND MIT",
        "cs": "CC-BY-3.0 AND CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND GPL-3.0-only AND MIT",
        "sk": "CC-BY-3.0 AND CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND GPL-3.0-only AND MIT",
        "el": "CC-BY-3.0 AND CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND GPL-3.0-only AND MIT",
        "ja": "CC-BY-3.0 AND CC-BY-SA-3.0 AND CC0-1.0 AND GPL-3.0-only AND MIT",
        "et": "CC-BY-3.0 AND CC-BY-SA-3.0 AND CC0-1.0 AND GPL-3.0-only AND MIT",
        "ko": "CC-BY-3.0 AND CC-BY-4.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND MIT",
        "hu": "CC-BY-3.0 AND CC-BY-4.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND MIT",
        "fi": "CC-BY-3.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND MIT AND Unlicense",
        "th": "Apache-2.0 AND CC-BY-3.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND MIT",
        "bs": "CC-BY-3.0 AND " + dandelion + " AND MIT", "hr": "CC-BY-3.0 AND " + dandelion + " AND MIT",
        "cnr": "CC-BY-3.0 AND " + dandelion + " AND MIT", "sr": "CC-BY-3.0 AND " + dandelion + " AND MIT",
        "da": "CC-BY-3.0 AND " + dandelion + " AND MIT", "is": "CC-BY-3.0 AND " + dandelion + " AND MIT",
        "no": "CC-BY-3.0 AND " + dandelion + " AND MIT"
    ]

    /// Feeds compiled before the NoCoin domains joined the baseline (December 2026),
    /// including the bundled snapshots, keep their exact earlier declaration.
    private static let beforeNoCoin: [String: String] = [
        "en": "CC-BY-SA-3.0", "zh": "CC-BY-SA-3.0", "de": "CC-BY-SA-3.0", "fr": "CC-BY-SA-3.0",
        "it": "CC-BY-SA-3.0", "nl": "CC-BY-SA-3.0", "he": "CC-BY-SA-3.0", "hi": "CC-BY-SA-3.0",
        "es": "CC-BY-SA-3.0", "id": "CC-BY-SA-3.0", "ms": "CC-BY-SA-3.0", "pl": "CC-BY-SA-3.0",
        "bs": dandelion, "hr": dandelion, "cnr": dandelion, "sr": dandelion,
        "da": dandelion, "is": dandelion, "no": dandelion,
        "cs": "CC-BY-SA-3.0 AND CC-BY-SA-4.0", "sk": "CC-BY-SA-3.0 AND CC-BY-SA-4.0",
        "el": "CC-BY-SA-3.0 AND CC-BY-SA-4.0", "fi": "CC-BY-SA-3.0 AND Unlicense",
        "ja": "CC-BY-SA-3.0 AND CC0-1.0", "et": "CC-BY-SA-3.0 AND CC0-1.0",
        "ko": "CC-BY-4.0 AND CC-BY-SA-3.0", "hu": "CC-BY-4.0 AND CC-BY-SA-3.0",
        "ro": "CC-BY-SA-3.0 AND MIT", "vi": "CC-BY-SA-3.0 AND MIT", "mk": "CC-BY-SA-3.0 AND MIT",
        "th": "Apache-2.0 AND CC-BY-SA-3.0", "ru": "CC-BY-3.0 AND CC-BY-SA-3.0"
    ]

    /// Feeds compiled after NoCoin but before the GPL baseline lists joined (already published
    /// snapshots) keep their exact declaration. sv and tr were added with the GPL lists.
    private static let beforeGPL: [String: String] = [
        "en": "CC-BY-SA-3.0 AND MIT", "zh": "CC-BY-SA-3.0 AND MIT", "de": "CC-BY-SA-3.0 AND MIT",
        "fr": "CC-BY-SA-3.0 AND MIT", "it": "CC-BY-SA-3.0 AND MIT", "nl": "CC-BY-SA-3.0 AND MIT",
        "he": "CC-BY-SA-3.0 AND MIT", "hi": "CC-BY-SA-3.0 AND MIT", "es": "CC-BY-SA-3.0 AND MIT",
        "id": "CC-BY-SA-3.0 AND MIT", "ms": "CC-BY-SA-3.0 AND MIT", "pl": "CC-BY-SA-3.0 AND MIT",
        "pt": "CC-BY-SA-3.0 AND MIT", "ar": "CC-BY-SA-3.0 AND MIT",
        "ro": "CC-BY-SA-3.0 AND MIT", "vi": "CC-BY-SA-3.0 AND MIT", "mk": "CC-BY-SA-3.0 AND MIT",
        "cs": "CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND MIT", "sk": "CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND MIT",
        "el": "CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND MIT",
        "ja": "CC-BY-SA-3.0 AND CC0-1.0 AND MIT", "et": "CC-BY-SA-3.0 AND CC0-1.0 AND MIT",
        "ko": "CC-BY-4.0 AND CC-BY-SA-3.0 AND MIT", "hu": "CC-BY-4.0 AND CC-BY-SA-3.0 AND MIT",
        "fi": "CC-BY-SA-3.0 AND MIT AND Unlicense", "th": "Apache-2.0 AND CC-BY-SA-3.0 AND MIT",
        "ru": "CC-BY-3.0 AND CC-BY-SA-3.0 AND MIT", "uk": "CC-BY-3.0 AND CC-BY-SA-3.0 AND MIT",
        "bs": dandelion + " AND MIT", "hr": dandelion + " AND MIT", "cnr": dandelion + " AND MIT",
        "sr": dandelion + " AND MIT", "da": dandelion + " AND MIT", "is": dandelion + " AND MIT",
        "no": dandelion + " AND MIT"
    ]

    static func admits(_ expression: String, locale: String) -> Bool {
        guard EnhancedRuleLocale(rawValue: locale) != nil else { return false }
        // A regional expression cannot silently omit another source's required declaration.
        return current[locale] == expression || beforeNoCoin[locale] == expression || beforeGPL[locale] == expression
    }
}
