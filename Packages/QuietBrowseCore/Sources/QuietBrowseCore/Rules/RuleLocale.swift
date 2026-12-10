public enum RuleLocale {
    public static let enhancedIdentifiers: Set<String> = [
        "bs", "zh", "hr", "cs", "da", "nl", "et", "fi", "fr", "de", "el",
        "he", "hi", "hu", "is", "id", "it", "ja", "ko", "mk", "ms", "cnr",
        "no", "pl", "ro", "ru", "sr", "sk", "es", "th", "vi", "pt", "ar", "uk", "sv", "tr"
    ]

    /// Only the language subtag selects the list: pt-BR and pt-PT get "pt", zh-Hant-TW and
    /// zh-HK get "zh", uk-UA gets "uk", sv-SE gets "sv", tr-TR gets "tr". Montenegro (sr-ME) is the one region-specific choice.
    public static func resolve(preferredLanguages: [String]) -> String {
        let aliases = ["nb": "no", "nn": "no", "iw": "he", "in": "id"]
        for identifier in preferredLanguages {
            let parts = identifier.lowercased().split { $0 == "-" || $0 == "_" }
            guard let first = parts.first else { continue }
            let language = aliases[String(first)] ?? String(first)
            // Region follows the optional script, before extensions. A later
            // Unicode-extension subtag named "me" is not Montenegro.
            let regionIndex = parts.count > 1 && parts[1].count == 4 ? 2 : 1
            if language == "sr", parts.indices.contains(regionIndex), parts[regionIndex] == "me" { return "cnr" }
            if enhancedIdentifiers.contains(language) { return language }
        }
        return "en"
    }
}
