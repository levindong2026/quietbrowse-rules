// Protocol capability is separate from published-feed availability. These
// declarations preserve the complete reviewed license expression per locale;
// a new feed still needs source provenance, a valid signature and exact hashes.
// Every feed carries the shared baseline and its regional list; terms are sorted.
// Since December 2026 the baseline is CC-BY-SA-3.0 (EasyList family), MIT (NoCoin
// mining domains), GPL-3.0-only (uBlock filters, AdGuard lists) and CC-BY-3.0 AND
// GPL-3.0-only (LMA email trackers). GPL-derived data reaches the app only as these
// server-delivered feeds; the rules bundled into the app are built from non-GPL
// sources (Tools/RulePipeline/GPL.md).
const BASE = 'CC-BY-3.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND MIT';
const DANDELION = 'CC-BY-SA-3.0 AND GPL-3.0-only AND LicenseRef-Dandelicence-1.4';
const declarations = Object.freeze({
    en:BASE, de:BASE, fr:BASE, it:BASE, nl:BASE, he:BASE, hi:BASE, es:BASE, id:BASE, ms:BASE, pl:BASE,
    pt:BASE, ar:BASE, ro:BASE, vi:BASE, mk:BASE, ru:BASE, uk:BASE, sv:BASE, tr:BASE,
    zh:'CC-BY-3.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND LGPL-3.0-only AND MIT',
    cs:'CC-BY-3.0 AND CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND GPL-3.0-only AND MIT',
    sk:'CC-BY-3.0 AND CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND GPL-3.0-only AND MIT',
    el:'CC-BY-3.0 AND CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND GPL-3.0-only AND MIT',
    ja:'CC-BY-3.0 AND CC-BY-SA-3.0 AND CC0-1.0 AND GPL-3.0-only AND MIT',
    et:'CC-BY-3.0 AND CC-BY-SA-3.0 AND CC0-1.0 AND GPL-3.0-only AND MIT',
    ko:'CC-BY-3.0 AND CC-BY-4.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND MIT',
    hu:'CC-BY-3.0 AND CC-BY-4.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND MIT',
    fi:'CC-BY-3.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND MIT AND Unlicense',
    th:'Apache-2.0 AND CC-BY-3.0 AND CC-BY-SA-3.0 AND GPL-3.0-only AND MIT',
    bs:'CC-BY-3.0 AND ' + DANDELION + ' AND MIT', hr:'CC-BY-3.0 AND ' + DANDELION + ' AND MIT',
    cnr:'CC-BY-3.0 AND ' + DANDELION + ' AND MIT', sr:'CC-BY-3.0 AND ' + DANDELION + ' AND MIT',
    da:'CC-BY-3.0 AND ' + DANDELION + ' AND MIT', is:'CC-BY-3.0 AND ' + DANDELION + ' AND MIT',
    no:'CC-BY-3.0 AND ' + DANDELION + ' AND MIT'
});
// Feeds compiled earlier keep their exact bytes (bundled snapshots, already-published
// snapshots), so their exact earlier expressions stay admissible; new builds use the above.
// First: before the NoCoin domains joined the baseline. Second: before the GPL baseline
// lists (uBlock filters, AdGuard, LMA) joined it. sv and tr were added with the latter.
const noCoin = Object.freeze({
    en:'CC-BY-SA-3.0', zh:'CC-BY-SA-3.0', de:'CC-BY-SA-3.0', fr:'CC-BY-SA-3.0', it:'CC-BY-SA-3.0',
    nl:'CC-BY-SA-3.0', he:'CC-BY-SA-3.0', hi:'CC-BY-SA-3.0', es:'CC-BY-SA-3.0',
    id:'CC-BY-SA-3.0', ms:'CC-BY-SA-3.0', pl:'CC-BY-SA-3.0',
    cs:'CC-BY-SA-3.0 AND CC-BY-SA-4.0', sk:'CC-BY-SA-3.0 AND CC-BY-SA-4.0', el:'CC-BY-SA-3.0 AND CC-BY-SA-4.0',
    ja:'CC-BY-SA-3.0 AND CC0-1.0', et:'CC-BY-SA-3.0 AND CC0-1.0',
    ko:'CC-BY-4.0 AND CC-BY-SA-3.0', hu:'CC-BY-4.0 AND CC-BY-SA-3.0',
    fi:'CC-BY-SA-3.0 AND Unlicense', th:'Apache-2.0 AND CC-BY-SA-3.0', ru:'CC-BY-3.0 AND CC-BY-SA-3.0',
    ro:'CC-BY-SA-3.0 AND MIT', vi:'CC-BY-SA-3.0 AND MIT', mk:'CC-BY-SA-3.0 AND MIT',
    bs:DANDELION, hr:DANDELION, cnr:DANDELION, sr:DANDELION, da:DANDELION, is:DANDELION, no:DANDELION
});
const beforeGPL = Object.freeze({
    en:'CC-BY-SA-3.0 AND MIT', zh:'CC-BY-SA-3.0 AND MIT', de:'CC-BY-SA-3.0 AND MIT', fr:'CC-BY-SA-3.0 AND MIT',
    it:'CC-BY-SA-3.0 AND MIT', nl:'CC-BY-SA-3.0 AND MIT', he:'CC-BY-SA-3.0 AND MIT', hi:'CC-BY-SA-3.0 AND MIT',
    es:'CC-BY-SA-3.0 AND MIT', id:'CC-BY-SA-3.0 AND MIT', ms:'CC-BY-SA-3.0 AND MIT', pl:'CC-BY-SA-3.0 AND MIT',
    pt:'CC-BY-SA-3.0 AND MIT', ar:'CC-BY-SA-3.0 AND MIT',
    cs:'CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND MIT', sk:'CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND MIT', el:'CC-BY-SA-3.0 AND CC-BY-SA-4.0 AND MIT',
    ja:'CC-BY-SA-3.0 AND CC0-1.0 AND MIT', et:'CC-BY-SA-3.0 AND CC0-1.0 AND MIT',
    ko:'CC-BY-4.0 AND CC-BY-SA-3.0 AND MIT', hu:'CC-BY-4.0 AND CC-BY-SA-3.0 AND MIT',
    ro:'CC-BY-SA-3.0 AND MIT', vi:'CC-BY-SA-3.0 AND MIT', mk:'CC-BY-SA-3.0 AND MIT',
    fi:'CC-BY-SA-3.0 AND MIT AND Unlicense', th:'Apache-2.0 AND CC-BY-SA-3.0 AND MIT',
    ru:'CC-BY-3.0 AND CC-BY-SA-3.0 AND MIT', uk:'CC-BY-3.0 AND CC-BY-SA-3.0 AND MIT',
    bs:DANDELION + ' AND MIT', hr:DANDELION + ' AND MIT', cnr:DANDELION + ' AND MIT', sr:DANDELION + ' AND MIT',
    da:DANDELION + ' AND MIT', is:DANDELION + ' AND MIT', no:DANDELION + ' AND MIT'
});
const earlier = Object.freeze(Object.fromEntries(Object.keys(declarations).map(locale =>
    [locale, Object.freeze([...new Set([noCoin[locale], beforeGPL[locale]])].filter(expression => expression !== undefined))])));
export const ruleLocales = Object.freeze(Object.keys(declarations));
export const validRuleLocale = locale => typeof locale === 'string' && Object.hasOwn(declarations, locale);
export const ruleLicense = locale => validRuleLocale(locale) ? declarations[locale] : undefined;
export const earlierRuleLicenses = locale => validRuleLocale(locale) ? earlier[locale] : [];
export const validRuleLicense = (expression, locale) => validRuleLocale(locale) &&
    (expression === declarations[locale] || earlier[locale].includes(expression));
