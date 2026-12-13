#!/usr/bin/env node
// Daily rule build: fetch upstream lists, compile Safari content-blocker shards and
// Enhanced (extension) data for every rule locale, sign both manifests and stage
// an R2 object tree. Nothing is uploaded here; see publish.mjs.
//
//   node Tools/RulePipeline/build.mjs --output <new dir> [--locales en,zh] \
//        [--signing-key-file <32-byte raw Ed25519 seed>]   (or RULE_SIGNING_KEY_BASE64)
//
// A locale that fails to fetch, compile or pass the quality gates is skipped and
// reported; its previously published rules stay live.
import {createHash, createPrivateKey, createPublicKey, sign, verify} from 'node:crypto';
import {execFile} from 'node:child_process';
import {mkdir, readFile, writeFile, copyFile, lstat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {preprocess} from './preprocess.mjs';
import {stageDnsBlocklist} from './dns-blocklist.mjs';
import {advancedBytes, advancedRuleLines, compatibleRules, cosmeticDomains, domainRulesOnly, keepAdvancedRules, readLocalSource, sameUpstream, supportedAdvancedRules} from './source-filters.mjs';
import {loadSiteRanking, siteRanking} from './site-ranking.mjs';
import {buildRemoteExtra} from '../../Scripts/build_remote_extra.mjs';
import {inspectRemoteEnvelope, inspectRemoteBundle} from '../../Services/Cloudflare/remote-rule-assets.mjs';
import {ruleLicense, validRuleLocale} from '../../Extensions/Enhanced/Resources/rule-metadata.js';

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const USER_AGENT = 'QuietBrowse-RulePipeline/1 (+https://quietbrowse-api.levingpt.com)';
const SPDX = id => `https://spdx.org/licenses/${id}.html`;
// sources.json `filter` values (see source-filters.mjs).
const FILTERS = Object.freeze({'domain-rules': domainRulesOnly, compatible: compatibleRules});
// Estimated advanced.txt bytes allowed (advanced.txt is limited to 512 KB by the app, the extension
// and the Worker); the margin absorbs estimate error.
const ADVANCED_BUDGET = 480 * 1024;
const advancedSizes = new WeakMap();
const advancedSize = resolved => {
    if (!advancedSizes.has(resolved)) advancedSizes.set(resolved, advancedBytes(resolved.text));
    return advancedSizes.get(resolved);
};
const advancedLineCache = new WeakMap();
const advancedLines = resolved => {
    if (!advancedLineCache.has(resolved)) advancedLineCache.set(resolved, advancedRuleLines(resolved.text));
    return advancedLineCache.get(resolved);
};
const LICENSE_URLS = {
    'CC-BY-SA-3.0': 'https://easylist.to/pages/licence.html',
    'GPL-3.0-only AND LicenseRef-Dandelicence-1.4': 'https://github.com/DandelionSprout/adfilt/blob/master/LICENSE.md'
};
// Gate: a locale whose total native rule count drops by more than this fraction
// against the live manifest is not published (upstream outage or truncation).
const MAXIMUM_DROP = 0.2;

function args(argv) {
    const options = {};
    for (let i = 0; i < argv.length; i += 2) {
        if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`Bad argument ${argv[i]}`);
        options[argv[i].slice(2)] = argv[i + 1];
    }
    if (!options.output) throw new Error('Usage: build.mjs --output <new directory> [--locales a,b] [--signing-key-file f] [--compiler path] [--jobs n]');
    return options;
}

async function http(url, {json = false, headers = {}} = {}) {
    for (let attempt = 1; ; attempt++) {
        try {
            const response = await fetch(url, {headers: {'user-agent': USER_AGENT, ...headers}, signal: AbortSignal.timeout(60_000)});
            if (!response.ok) throw new Error(`${response.status} ${url}`);
            if (json) return await response.json();
            const bytes = Buffer.from(await response.arrayBuffer());
            if (bytes.length > 8 * 1024 * 1024 || bytes.includes(0)) throw new Error(`Rejected content ${url}`);
            return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
        } catch (error) {
            if (attempt >= 3) throw error;
            await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
        }
    }
}

// Resolves every source once; locales sharing a list share the fetch.
function createResolver() {
    const heads = new Map(), texts = new Map();
    const githubHeaders = process.env.GITHUB_TOKEN ? {authorization: `Bearer ${process.env.GITHUB_TOKEN}`} : {};
    async function head(repository, branch) {
        const key = `${repository}@${branch ?? ''}`;
        if (!heads.has(key)) heads.set(key, http(`https://api.github.com/repos/${repository}/commits/${branch ?? 'HEAD'}`,
            {json: true, headers: {accept: 'application/vnd.github+json', ...githubHeaders}}).then(commit => {
            if (!/^[a-f0-9]{40}$/.test(commit.sha)) throw new Error(`No commit for ${repository}`);
            return {sha: commit.sha, date: commit.commit?.committer?.date ?? null};
        }));
        return heads.get(key);
    }
    return async function resolve(source) {
        // Keyed by what is fetched, so differently named entries for the same list share one download.
        const key = JSON.stringify([source.filter ?? null, source.url ?? source.github ?? source.local]);
        if (texts.has(key)) return texts.get(key);
        const pending = (async () => {
            if (source.filter) {
                // Shares the download with the unfiltered source (e.g. a locale's full regional list).
                const {filter, name, license, ...upstream} = source;
                if (!Object.hasOwn(FILTERS, filter)) throw new Error(`Unknown filter ${filter} in ${name}`);
                const whole = await resolve(upstream);
                const text = FILTERS[filter](whole.text);
                if (!text) throw new Error(`Filter left nothing of ${name}`);
                return {...whole, text, upstreamText: whole.text};
            }
            if (source.local) {
                const text = await readLocalSource(source.local.path);
                const version = /^! Version: *(\S+)/m.exec(text)?.[1] ?? sha256(text).slice(0, 12);
                return {text, url: source.local.url, version, revision: sha256(text), unknownConditions: []};
            }
            if (source.url) {
                const result = await preprocess(['list.txt'], async name => {
                    if (name !== 'list.txt') throw new Error(`Include ${name} in a non-repository source ${source.url}`);
                    return http(source.url);
                });
                const text = result.text;
                const version = /^! Version: *(\S+)/m.exec(text)?.[1] ?? sha256(text).slice(0, 12);
                return {text, url: source.url, version, revision: sha256(text), unknownConditions: result.unknownConditions};
            }
            const {repository, branch, roots} = source.github;
            const commit = await head(repository, branch);
            const raw = file => `https://raw.githubusercontent.com/${repository}/${commit.sha}/${file.split('/').map(encodeURIComponent).join('/')}`;
            const result = await preprocess(roots, file => http(raw(file)), {skipIncludes: source.github.skipIncludes ?? []});
            return {text: result.text, url: roots.length === 1 ? raw(roots[0]) : `https://github.com/${repository}/tree/${commit.sha}`,
                version: commit.sha.slice(0, 12), revision: commit.sha, files: result.files, unknownConditions: result.unknownConditions};
        })();
        texts.set(key, pending);
        return pending;
    };
}

async function pool(items, limit, task) {
    const results = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
        while (next < items.length) { const index = next++; results[index] = await task(items[index], index); }
    }));
    return results;
}

function signingKey(options) {
    let seed;
    if (options['signing-key-file']) return readFile(options['signing-key-file']).then(bytes => keyFromSeed(bytes));
    if (process.env.RULE_SIGNING_KEY_BASE64) seed = Buffer.from(process.env.RULE_SIGNING_KEY_BASE64.trim(), 'base64');
    return Promise.resolve(seed ? keyFromSeed(seed) : null);
}
function keyFromSeed(seed) {
    if (seed.length !== 32) throw new Error('The signing key must be a 32-byte raw Ed25519 seed.');
    const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
    try { return createPrivateKey({key: der, format: 'der', type: 'pkcs8'}); } finally { der.fill(0); seed.fill(0); }
}
const rawPublicKey = key => createPublicKey(key).export({format: 'der', type: 'spki'}).subarray(-32);
const envelope = (payload, key) => Buffer.from(JSON.stringify({payload: payload.toString('base64'), signature: sign(null, payload, key).toString('base64')}) + '\n');

async function liveRuleCount(origin, locale) {
    try {
        const response = await fetch(`${origin}/v1/rules/${locale}/manifest`, {headers: {'user-agent': USER_AGENT}, signal: AbortSignal.timeout(20_000)});
        if (!response.ok) return null;
        const manifest = JSON.parse(Buffer.from((await response.json()).payload, 'base64'));
        return manifest.shards.reduce((sum, shard) => sum + shard.ruleCount, 0);
    } catch { return null; }
}

async function main() {
    const options = args(process.argv.slice(2));
    const registry = JSON.parse(await readFile(new URL('./sources.json', import.meta.url)));
    const origin = registry.origin;
    const output = path.resolve(options.output);
    try { await lstat(output); throw new Error(`Output ${output} already exists.`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const locales = options.locales ? options.locales.split(',') : Object.keys(registry.locales);
    for (const locale of locales) if (!validRuleLocale(locale) || !registry.locales[locale]) throw new Error(`Unknown rule locale ${locale}`);
    const compiler = path.resolve(options.compiler ?? path.join(ROOT, 'Tools/RuleCompiler/.build/release/RuleCompiler'));
    const jobs = Number(options.jobs ?? Math.max(1, Math.floor(os.cpus().length / 2)));
    const key = await signingKey(options);
    const appPin = (await readFile(path.join(ROOT, 'Resources/Rules/en/public-key.txt'), 'utf8')).trim();
    if (key && rawPublicKey(key).toString('base64') !== appPin) throw new Error('Signing key does not match the public key pinned in the app.');

    const now = new Date();
    const publishedAt = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const stamp = publishedAt.replace(/[-:]/g, '').replace('T', '').slice(0, 12);
    const work = path.join(output, 'work'), r2 = path.join(output, 'r2');
    const resolve = createResolver();
    await mkdir(path.join(work, 'upstream'), {recursive: true});
    const upstreamWrites = new Map();

    // Site popularity orders the Extra rules that compete for advanced.txt (see the locale loop).
    let ranking;
    try { ranking = await loadSiteRanking(url => http(url)); }
    catch (error) { console.error(`Site ranking unavailable (${error.message}); Extra rules keep source order.`); ranking = siteRanking(); }
    const report = {schemaVersion: 1, publishedAt, signed: Boolean(key), siteRanking: {source: 'tranco-list.eu', listId: ranking.listId, sites: ranking.size}, locales: {}};
    await pool(locales, jobs, async locale => {
        const entry = report.locales[locale] = {status: 'failed'};
        const started = Date.now();
        try {
            const version = `${stamp}-${locale}`, extraVersion = `${stamp}-x-${locale}`;
            const directory = path.join(work, locale), sources = path.join(directory, 'sources');
            await mkdir(sources, {recursive: true});
            // A filtered baseline subset of a list this locale already uses in full would only duplicate rules.
            const own = registry.locales[locale];
            const definitions = [...registry.baseline.head, ...own,
                ...registry.baseline.tail.filter(source => !(source.filter && own.some(full => sameUpstream(full, source))))];
            const catalogSources = [], upstreamSources = [], unknown = new Set();
            const resolvedSources = await Promise.all(definitions.map(definition => resolve(definition)));
            // Extra rules must fit advanced.txt. Exceptions and page-level network rules always stay, and
            // QuietBrowse's own lists (`local`) always add theirs. Every other rule competes for the rest:
            // rules for all sites first, then by the Tranco rank of the most popular site they apply to,
            // until the budget is full; the rest keep only their native Safari rules.
            let advancedEstimate = resolvedSources.reduce((sum, resolved) => sum + advancedSize(resolved).kept, 0);
            const candidates = [];
            resolvedSources.forEach((resolved, index) => {
                for (const rule of advancedLines(resolved)) {
                    const domains = cosmeticDomains(rule.line), tier = definitions[index].local ? 0 : domains.length ? 2 : 1;
                    candidates.push({...rule, index, tier, rank: tier === 2 ? ranking.rankOf(domains) : 0});
                }
            });
            candidates.sort((a, b) => a.tier - b.tier || a.rank - b.rank || a.index - b.index);
            const keep = definitions.map(() => new Set()), taken = new Set();
            let full = false, omitted = 0, coveredRank = Infinity;
            for (const candidate of candidates) {
                if (taken.has(candidate.line)) continue;
                if (candidate.tier > 0 && (full || advancedEstimate + candidate.bytes > ADVANCED_BUDGET)) {
                    if (!full) coveredRank = candidate.tier === 2 ? candidate.rank - 1 : 0;
                    full = true; omitted++; continue;
                }
                taken.add(candidate.line); keep[candidate.index].add(candidate.line); advancedEstimate += candidate.bytes;
            }
            // Sites up to `coveredRank` (Tranco) have all their Extra rules; `null`: every rule for a ranked site fit.
            entry.advanced = {estimatedBytes: advancedEstimate, rules: taken.size, omittedRules: omitted, coveredRank: Number.isFinite(coveredRank) ? coveredRank : null};
            for (const [index, definition] of definitions.entries()) {
                const resolved = resolvedSources[index];
                const text = keepAdvancedRules(resolved.text, keep[index]);
                resolved.unknownConditions.forEach(token => unknown.add(token));
                const file = `sources/${String(index).padStart(2, '0')}.txt`;
                await writeFile(path.join(directory, file), text);
                // The unfiltered upstream text, kept for the published corresponding source (archive-sources.mjs):
                // URL sources have no pinned revision to fetch it again from.
                const upstream = resolved.upstreamText ?? resolved.text, upstreamSHA256 = sha256(upstream);
                if (!upstreamWrites.has(upstreamSHA256)) upstreamWrites.set(upstreamSHA256, writeFile(path.join(work, 'upstream', `${upstreamSHA256}.txt`), upstream));
                await upstreamWrites.get(upstreamSHA256);
                upstreamSources.push({path: file, upstreamSHA256});
                catalogSources.push({name: definition.name, url: resolved.url, path: file, version: resolved.version, revision: resolved.revision,
                    sha256: sha256(text), license: definition.license,
                    licenseURL: definition.licenseURL ?? LICENSE_URLS[definition.license] ?? SPDX(definition.license), language: locale});
            }
            const catalog = {schemaVersion: 1, version, publishedAt, locale, resourceBaseURL: `${origin}/v1/rules/${version}/`, sources: catalogSources};
            await writeFile(path.join(directory, 'catalog.json'), JSON.stringify(catalog, null, 1) + '\n');
            await writeFile(path.join(directory, 'upstream.json'), JSON.stringify({schemaVersion: 1, sources: upstreamSources}, null, 1) + '\n');
            const native = path.join(directory, 'native');
            const {stdout} = await run(compiler, ['--sources', path.join(directory, 'catalog.json'), '--output', native, '--safari-version', '17'], {maxBuffer: 16 * 1024 * 1024});
            const payload = await readFile(path.join(native, 'manifest-payload.json'));
            const manifest = JSON.parse(payload);
            const ruleCount = manifest.shards.reduce((sum, shard) => sum + shard.ruleCount, 0);
            const previous = await liveRuleCount(origin, locale);
            Object.assign(entry, {version, ruleCount, previousRuleCount: previous, unknownConditions: [...unknown], compiler: stdout.trim()});
            if (previous && ruleCount < previous * (1 - MAXIMUM_DROP)) throw new Error(`Rule count fell from ${previous} to ${ruleCount}`);

            // Advanced rules the Extra engine cannot apply (e.g. unimplemented uBO/AdGuard scriptlets) are
            // dropped before the 256 KB limit; the dropped lines stay in the work directory for audit.
            const advancedFile = path.join(native, 'advanced.txt');
            const advanced = supportedAdvancedRules(await readFile(advancedFile, 'utf8'));
            await writeFile(advancedFile, advanced.text);
            await writeFile(path.join(directory, 'advanced-dropped.txt'), advanced.dropped.join('\n') + (advanced.dropped.length ? '\n' : ''));
            entry.advancedDropped = advanced.dropped.length;
            // Enhanced data requires the locale's full license expression in the baseline report.
            const coverageFile = path.join(native, 'coverage.json');
            const coverage = JSON.parse(await readFile(coverageFile));
            await writeFile(coverageFile, JSON.stringify({...coverage, advancedSHA256: sha256(advanced.text), license: ruleLicense(locale)}, null, 1));
            const extraDirectory = path.join(directory, 'extra');
            const extra = await buildRemoteExtra({inputDirectory: native, outputDirectory: extraDirectory, origin, locale, version: extraVersion, publishedAt});
            Object.assign(entry, {extraVersion, enhancedRecords: extra.sourceRecords});

            const files = [];
            const add = async (key, file) => { await mkdir(path.dirname(path.join(r2, key)), {recursive: true}); await copyFile(file, path.join(r2, key)); files.push(key); };
            for (const index of [1, 2, 3, 4]) {
                await add(`content/snapshots/${version}/rules-${index}.json`, path.join(native, `rules-${index}.json`));
                await add(`content/snapshots/${extraVersion}/rules-${index}.json`, path.join(native, `rules-${index}.json`));
            }
            await add(`content/v2/snapshots/${extraVersion}/extra.json`, path.join(extraDirectory, 'extra.json'));
            await add(`content/pipeline/catalogs/${version}.json`, path.join(directory, 'catalog.json'));
            if (key) {
                const extraPayload = await readFile(path.join(extraDirectory, 'manifest-payload.json'));
                const v1 = envelope(payload, key), v2 = envelope(extraPayload, key);
                // Check both envelopes with the server's own inspectors before staging them.
                if (!verify(null, payload, createPublicKey(key), Buffer.from(JSON.parse(v1).signature, 'base64'))) throw new Error('v1 signature check failed');
                inspectRemoteBundle(await readFile(path.join(extraDirectory, 'extra.json')), inspectRemoteEnvelope(v2, appPin, {origin, locale, version: extraVersion}));
                for (const [name, bytes] of [['v1.json', v1], ['v2.json', v2]]) await writeFile(path.join(directory, name), bytes);
                await add(`content/v2/snapshots/${extraVersion}/manifest-envelope.json`, path.join(directory, 'v2.json'));
                // Pointers are uploaded last by publish.mjs.
                await add(`content/locales/${locale}/manifest-envelope.json`, path.join(directory, 'v1.json'));
                await add(`content/v2/locales/${locale}/manifest-envelope.json`, path.join(directory, 'v2.json'));
            }
            Object.assign(entry, {status: key ? 'ready' : 'unsigned', files, seconds: Math.round((Date.now() - started) / 1000)});
        } catch (error) {
            entry.error = String(error.stderr || error.message || error).trim().slice(0, 2000);
        }
        console.error(`${locale}: ${entry.status}${entry.error ? ' - ' + entry.error.split('\n')[0] : ` ${entry.ruleCount} rules (live ${entry.previousRuleCount ?? 'n/a'})`}`);
    });
    // DNS blocklist for Services/DNS, from the baseline EasyList + EasyPrivacy (already fetched above),
    // baseline.tail entries marked `dns: true` (QuietBrowse Illegal Ads) and the DNS-only lists in
    // sources.json `dns.extra` (full NoCoin; its whole-domain rules also reach the Safari feeds via baseline.tail). Independent of the locales: a failure here only skips the DNS list.
    report.dns = {status: 'failed'};
    try {
        const dnsDefinitions = [...registry.baseline.head, ...registry.baseline.tail.filter(source => source.dns), ...(registry.dns?.extra ?? [])];
        const sources = await Promise.all(dnsDefinitions.map(async definition => {
            const resolved = await resolve(definition);
            return {name: definition.name, url: resolved.url, version: resolved.version, sha256: sha256(resolved.text), license: definition.license,
                dnsNoOptionsOnly: Boolean(definition.dnsNoOptionsOnly), text: resolved.text};
        }));
        report.dns = await stageDnsBlocklist({sources, r2, version: `${stamp}-dns`, generatedAt: publishedAt});
    } catch (error) {
        report.dns.error = String(error.message || error).slice(0, 2000);
    }
    console.error(`dns: ${report.dns.status}${report.dns.error ? ' - ' + report.dns.error : ` ${report.dns.count} domains`}`);
    if (key) {
        await mkdir(path.join(r2, 'content/v2'), {recursive: true});
        await writeFile(path.join(r2, 'content/v2/public-key.txt'), appPin + '\n');
    }
    await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 1) + '\n');
    const failed = Object.entries(report.locales).filter(([, entry]) => entry.status === 'failed').map(([locale]) => locale);
    console.log(JSON.stringify({publishedAt, ready: locales.length - failed.length, failed, dns: report.dns.status}));
    if (failed.length === locales.length) process.exitCode = 1;
}

main().catch(error => { console.error(error.stack ?? error); process.exitCode = 1; });
