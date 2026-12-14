#!/usr/bin/env node
// DNS blocklist for the DoH filtering service (Services/DNS), derived from the
// EasyList + EasyPrivacy text that build.mjs has already fetched, plus the
// DNS-only lists in sources.json `dns.extra`.
//
// Only whole-domain network rules survive: `||domain^` with no options or only
// `$third-party` / `$3p`. Anything with a path, wildcard, other options (including
// `$domain=`), cosmetic rules and comments is skipped. `@@||domain^` exceptions (any
// options except site-scoped `$domain=`) remove that exact domain; an exception below a still-blocked parent is
// kept as an `@@domain` line so the resolver can let it through. Blocked subdomains
// already covered by a blocked parent are dropped. Hosts-file lines (`0.0.0.0 name`)
// are read as whole-domain blocks, for DNS-only sources published in that format.
//
// Output text: sorted blocked domains, one per line, then sorted `@@domain` lines.
//
// Standalone (reads local list files, writes the two artifacts):
//   node Tools/RulePipeline/dns-blocklist.mjs --output <dir> easylist.txt easyprivacy.txt
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const DNS_BLOCKLIST_SCHEMA = 1;
// Gate: fewer domains than this means a truncated or broken upstream download.
export const MINIMUM_DOMAINS = 1000;

const RULE = /^(@@)?\|\|([^\s/^*|$]+)\^(?:\$(.*))?$/;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const PARTY_OPTIONS = new Set(['third-party', '3p']);
const COSMETIC = /#[@?$%]?#|#\+js\(/;
// Hosts-file lines (`0.0.0.0 name` / `127.0.0.1 name`), for DNS-only sources published in that format.
const HOSTS_LINE = /^(?:0\.0\.0\.0|127\.0\.0\.1)\s+([^\s#]+)/;
const HOSTS_PLACEHOLDERS = new Set(['localhost', 'localhost.localdomain', 'local', 'broadcasthost', '0.0.0.0']);

export function validDomain(domain) {
    if (domain.length > 253) return false;
    const labels = domain.split('.');
    // Require at least two labels: a bare TLD block would take out a whole namespace.
    return labels.length >= 2 && labels.every(label => LABEL.test(label)) && !/^\d+$/.test(labels.at(-1));
}

// Returns {blocked: Set, allowed: Set} of raw extracted entries for one list text.
// `noOptionsOnly` skips `$third-party` blocks too: regional lists often mark whole websites
// third-party (embeds, betting sites), which a resolver would turn into blocking the site itself.
export function extractRules(text, into = {blocked: new Set(), allowed: new Set()}, {noOptionsOnly = false} = {}) {
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('!') || line.startsWith('[') || line.startsWith('#') || COSMETIC.test(line)) continue;
        const host = HOSTS_LINE.exec(line);
        if (host) {
            const domain = host[1].toLowerCase().replace(/\.$/, '');
            if (!HOSTS_PLACEHOLDERS.has(domain) && validDomain(domain)) into.blocked.add(domain);
            continue;
        }
        const match = RULE.exec(line);
        if (!match) continue;
        const [, exception, rawDomain, options] = match;
        const domain = rawDomain.toLowerCase().replace(/\.$/, '');
        if (!validDomain(domain)) continue;
        // Site-scoped exceptions (`$domain=` / `$from=`) unbreak one website only; a resolver
        // cannot tell which site a lookup is for, so they must not reopen the domain everywhere.
        if (exception) { if (!/(^|,)\s*~?(domain|from)=/.test(options ?? '')) into.allowed.add(domain); continue; }
        if (options !== undefined && (noOptionsOnly || !options.split(',').every(option => PARTY_OPTIONS.has(option.trim())))) continue;
        into.blocked.add(domain);
    }
    return into;
}

function* ancestors(domain) {
    for (let index = domain.indexOf('.'); index !== -1; index = domain.indexOf('.', index + 1)) {
        const parent = domain.slice(index + 1);
        if (parent.includes('.')) yield parent;
    }
}

// Applies exceptions and drops redundant children. Returns sorted arrays.
export function resolveRules({blocked, allowed}) {
    const block = new Set([...blocked].filter(domain => !allowed.has(domain)));
    // Decision for a name: the nearest listed ancestor-or-self wins (allow beats block at the same name).
    const coveredByBlock = domain => {
        for (const parent of ancestors(domain)) {
            if (allowed.has(parent)) return false;
            if (block.has(parent)) return true;
        }
        return false;
    };
    const domains = [...block].filter(domain => !coveredByBlock(domain)).sort();
    // Only exceptions that would otherwise be caught by a blocked parent matter to a resolver.
    const exceptions = [...allowed].filter(domain => coveredByBlock(domain)).sort();
    return {domains, exceptions};
}

export function serializeBlocklist({domains, exceptions}) {
    return [...domains, ...exceptions.map(domain => '@@' + domain)].join('\n') + '\n';
}

// texts: [{name, url, version, sha256, text}] -> {text, metadata}
export function buildDnsBlocklist(sources, {version, generatedAt}) {
    const collected = {blocked: new Set(), allowed: new Set()};
    for (const source of sources) extractRules(source.text, collected, {noOptionsOnly: Boolean(source.dnsNoOptionsOnly)});
    const resolved = resolveRules(collected);
    const text = serializeBlocklist(resolved);
    const metadata = {
        schemaVersion: DNS_BLOCKLIST_SCHEMA, version, generatedAt,
        count: resolved.domains.length, exceptionCount: resolved.exceptions.length,
        bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'),
        sources: sources.map(({name, url, version: sourceVersion, sha256, license, dnsNoOptionsOnly}) =>
            ({name, url, version: sourceVersion, sha256, license, ...(dnsNoOptionsOnly ? {dnsNoOptionsOnly: true} : {})}))
    };
    return {text, metadata};
}

// Pipeline step: writes content/dns/blocklists/<version>.{txt,json} and the pointer
// content/dns/current.json under the r2 staging directory. Returns the report entry.
export async function stageDnsBlocklist({sources, r2, version, generatedAt}) {
    const {text, metadata} = buildDnsBlocklist(sources, {version, generatedAt});
    if (metadata.count < MINIMUM_DOMAINS) throw new Error(`DNS blocklist has only ${metadata.count} domains`);
    const listKey = `content/dns/blocklists/${version}.txt`, metadataKey = `content/dns/blocklists/${version}.json`;
    const pointerKey = 'content/dns/current.json';
    const pointer = {schemaVersion: DNS_BLOCKLIST_SCHEMA, version, generatedAt, key: listKey, metadataKey,
        sha256: metadata.sha256, bytes: metadata.bytes, count: metadata.count};
    const files = [[listKey, text], [metadataKey, JSON.stringify(metadata, null, 1) + '\n'], [pointerKey, JSON.stringify(pointer) + '\n']];
    for (const [key, content] of files) {
        await mkdir(path.dirname(path.join(r2, key)), {recursive: true});
        await writeFile(path.join(r2, key), content);
    }
    return {status: 'ready', version, count: metadata.count, exceptionCount: metadata.exceptionCount,
        bytes: metadata.bytes, sha256: metadata.sha256, files: files.map(([key]) => key)};
}

async function main(argv) {
    const outputIndex = argv.indexOf('--output');
    if (outputIndex === -1 || argv.length < outputIndex + 3) throw new Error('Usage: dns-blocklist.mjs --output <dir> <list.txt>...');
    const output = path.resolve(argv[outputIndex + 1]);
    const inputs = argv.filter((_, index) => index !== outputIndex && index !== outputIndex + 1);
    const sources = await Promise.all(inputs.map(async file => {
        const text = await readFile(file, 'utf8');
        return {name: path.basename(file), url: null, version: null, sha256: createHash('sha256').update(text).digest('hex'), text};
    }));
    const generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const {text, metadata} = buildDnsBlocklist(sources, {version: 'local', generatedAt});
    await mkdir(output, {recursive: true});
    await writeFile(path.join(output, 'dns-blocklist.txt'), text);
    await writeFile(path.join(output, 'dns-blocklist.json'), JSON.stringify(metadata, null, 1) + '\n');
    console.log(JSON.stringify({count: metadata.count, exceptionCount: metadata.exceptionCount, bytes: metadata.bytes, sha256: metadata.sha256}));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main(process.argv.slice(2)).catch(error => { console.error(error.stack ?? error); process.exitCode = 1; });
}
