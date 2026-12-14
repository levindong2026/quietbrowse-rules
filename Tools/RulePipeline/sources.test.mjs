import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {earlierRuleLicenses, ruleLicense, ruleLocales, validRuleLicense} from '../../Extensions/Enhanced/Resources/rule-metadata.js';
import {readLocalSource} from './source-filters.mjs';

const registry = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
// Compound source expressions such as `GPL-3.0-only AND LicenseRef-Dandelicence-1.4` are split into their terms.
const terms = expression => expression.split(' AND ');
const feedSources = locale => [...registry.baseline.head, ...registry.locales[locale], ...registry.baseline.tail];

test('every rule locale has sources and vice versa', () => {
    assert.deepEqual(Object.keys(registry.locales).sort(), [...ruleLocales].sort());
});

// The app, the Enhanced extension and the Worker admit a feed only with its exact declared
// expression, so a new Safari source must not bring a license the declaration does not list.
test('Safari feed source licenses match the per-locale declarations in rule-metadata.js', () => {
    for (const locale of ruleLocales) {
        const used = new Set(feedSources(locale).flatMap(source => terms(source.license)));
        assert.deepEqual([...used].sort(), terms(ruleLicense(locale)).sort(), locale);
    }
});
// The baseline reaches every locale, so each of its licenses must be in every declaration (checked
// above); adding one changes all of them. CC-BY-SA-3.0 (EasyList family), MIT (NoCoin), GPL-3.0-only
// (uBlock filters, AdGuard) and CC-BY-3.0 AND GPL-3.0-only (LMA email trackers).
const BASELINE_TERMS = ['CC-BY-3.0', 'CC-BY-SA-3.0', 'GPL-3.0-only', 'MIT'];
// Regional terms added together with the GPL baseline (CJX's Annoyance List, LGPL-3.0, for zh).
const ADDED_REGIONAL = {zh: ['LGPL-3.0-only']};
test('baseline sources use only the terms that every locale declares', () => {
    for (const source of [...registry.baseline.head, ...registry.baseline.tail]) {
        for (const term of terms(source.license)) assert.ok(BASELINE_TERMS.includes(term), source.name);
    }
    for (const locale of ruleLocales) for (const term of BASELINE_TERMS) assert.ok(terms(ruleLicense(locale)).includes(term), locale);
});

// GPL-licensed lists are used as rule data only, through the `compatible` filter (no whole-site
// blocking, no rule types the converter or Extra engine cannot apply), with their own licence URL.
test('GPL sources are filtered rule data with a licence URL', () => {
    const all = [...registry.baseline.head, ...registry.baseline.tail, ...Object.values(registry.locales).flat()];
    const gpl = all.filter(source => terms(source.license).some(term => /^L?GPL-3\.0-only$/.test(term)) && !source.license.includes('Dandelicence'));
    assert.ok(gpl.length >= 15);
    for (const source of gpl) {
        assert.equal(source.filter, 'compatible', source.name);
        assert.match(source.licenseURL, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[\w.-]+\/LICENSE/, source.name);
    }
    // Extra (advanced) rules are chosen per rule by site popularity in build.mjs, not per source.
    for (const source of all) assert.equal(source.advanced, undefined, source.name);
});

test('earlier declarations stay admissible for feeds compiled before each baseline change', () => {
    for (const locale of ruleLocales) {
        assert.ok(validRuleLicense(ruleLicense(locale), locale), locale);
        const current = terms(ruleLicense(locale));
        for (const earlier of earlierRuleLicenses(locale)) {
            assert.ok(validRuleLicense(earlier, locale), locale);
            assert.notEqual(earlier, ruleLicense(locale), locale);
            // An earlier declaration lacks only baseline terms added since (MIT, CC-BY-3.0, GPL-3.0-only).
            for (const term of terms(earlier)) assert.ok(current.includes(term), `${locale}: ${term}`);
            for (const term of current.filter(term => !terms(earlier).includes(term))) assert.ok([...BASELINE_TERMS, ...(ADDED_REGIONAL[locale] ?? [])].includes(term), `${locale}: ${term}`);
            assert.deepEqual(terms(earlier), [...terms(earlier)].sort(), locale);
        }
    }
    // Before the GPL lists joined: what feeds published until December 2026 declare.
    assert.equal(earlierRuleLicenses('en').at(-1), 'CC-BY-SA-3.0 AND MIT');
    assert.equal(earlierRuleLicenses('uk').at(-1), 'CC-BY-3.0 AND CC-BY-SA-3.0 AND MIT');
    for (const locale of ['pt', 'ar', 'uk']) assert.equal(validRuleLicense('CC-BY-SA-3.0', locale), false, locale);
    for (const locale of ['sv', 'tr']) assert.deepEqual(earlierRuleLicenses(locale), [], locale);
    assert.equal(validRuleLicense('CC-BY-SA-3.0 AND MIT', 'sv'), false);
    assert.equal(validRuleLicense('CC-BY-SA-3.0 AND MIT', 'cs'), false);
    assert.equal(validRuleLicense('MIT AND CC-BY-SA-3.0', 'en'), false);
    assert.equal(validRuleLicense('CC-BY-SA-3.0 AND GPL-3.0-only AND MIT', 'en'), false);
});

test('every app UI language with a licence-compatible regional list has its own rule locale', () => {
    // pt-BR/pt-PT -> pt, zh-Hant -> zh, uk -> uk (RU AdList, BitBlock, Ukrainian Filters),
    // sv (Frellwit's Swedish Filter) and tr (AdGuard Turkish) since GPL lists are allowed.
    for (const locale of ['pt', 'ar', 'uk', 'zh', 'sv', 'tr']) assert.ok(registry.locales[locale]?.length, locale);
});

test('DNS-only sources are not part of any Safari feed', () => {
    const feedNames = new Set(ruleLocales.flatMap(locale => feedSources(locale).map(source => source.name)));
    for (const source of registry.dns?.extra ?? []) {
        assert.ok(source.license && source.name, 'DNS source needs a name and license');
        assert.equal(feedNames.has(source.name), false, source.name);
    }
});

test('sources are well formed', () => {
    const all = [...registry.baseline.head, ...registry.baseline.tail, ...Object.values(registry.locales).flat(), ...(registry.dns?.extra ?? [])];
    for (const source of all) {
        assert.equal(typeof source.name, 'string');
        const origins = ['url', 'github', 'local'].filter(key => source[key]);
        assert.equal(origins.length, 1, `${source.name} needs exactly one of url, github, local`);
        if (source.url) assert.ok(source.url.startsWith('https://'), source.name);
        if (source.local) {
            assert.match(source.local.path, /^[\w.-]+(\/[\w.-]+)*$/, source.name);
            assert.ok(source.local.url.startsWith('https://'), source.name);
        }
        if (source.filter !== undefined) assert.ok(['domain-rules', 'compatible'].includes(source.filter), source.name);
        if (source.github) {
            assert.match(source.github.repository, /^[\w.-]+\/[\w.-]+$/, source.name);
            assert.ok(source.github.roots.length > 0, source.name);
            assert.equal(new Set(source.github.roots).size, source.github.roots.length, `${source.name} repeats a root`);
        }
    }
});

test('local sources exist and declare the license they are registered with', async () => {
    const all = [...registry.baseline.head, ...registry.baseline.tail, ...Object.values(registry.locales).flat(), ...(registry.dns?.extra ?? [])];
    for (const source of all.filter(source => source.local)) {
        const text = await readLocalSource(source.local.path);
        assert.match(text, new RegExp(`^! License: ${source.license.replaceAll('.', '\\.')}\\b`, 'm'), source.name);
    }
});

// Filtered baseline entries carry a regional list's ad-server domains to every locale; the locale
// that uses the list in full must be able to recognise (and skip) the duplicate by its upstream.
// NoCoin is the exception: no locale uses it in full (its path and $csp rules are too broad), but the
// DNS blocklist does, so it must stay registered there.
test('domain-rules baseline entries point at a regional list used in full by some locale (or the DNS list)', () => {
    const upstream = source => JSON.stringify(source.url ?? source.github);
    const full = new Set([...Object.values(registry.locales).flat(), ...(registry.dns?.extra ?? [])].map(upstream));
    for (const source of registry.baseline.tail.filter(source => source.filter === 'domain-rules')) assert.ok(full.has(upstream(source)), source.name);
});

test('DNS sources use only licenses cleared for App Store distribution', () => {
    const cleared = new Set(['CC-BY-SA-3.0', 'CC-BY-SA-4.0', 'CC-BY-3.0', 'CC-BY-4.0', 'CC0-1.0', 'MIT', 'Unlicense', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause']);
    const dnsSources = [...registry.baseline.head, ...registry.baseline.tail.filter(source => source.dns), ...(registry.dns?.extra ?? [])];
    // DNS-only lists (dns.extra) stay on the resolver: they are never shipped in the app or handed to
    // users, so a GPL list may serve there, with its licence URL recorded like the Safari GPL sources.
    const dnsOnly = new Set((registry.dns?.extra ?? []).map(source => source.name));
    for (const source of dnsSources) {
        if (dnsOnly.has(source.name) && source.license === 'GPL-3.0-only') {
            assert.match(source.licenseURL, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[\w.-]+\/LICENSE/, source.name);
            continue;
        }
        assert.ok(cleared.has(source.license), `${source.name}: ${source.license}`);
    }
});

test('the DNS exceptions list is the last DNS source and holds only exceptions', async () => {
    const extra = registry.dns?.extra ?? [];
    const last = extra.at(-1);
    assert.equal(last?.name, 'QuietBrowse DNS Exceptions');
    const rules = (await readLocalSource(last.local.path)).split('\n').filter(line => line && !line.startsWith('!') && !line.startsWith('['));
    assert.ok(rules.length > 0);
    for (const rule of rules) assert.match(rule, /^@@\|\|[a-z0-9.-]+\^$/, rule);
});
