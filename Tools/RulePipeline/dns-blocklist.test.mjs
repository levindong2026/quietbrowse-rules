import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {buildDnsBlocklist, extractRules, resolveRules, stageDnsBlocklist, validDomain} from './dns-blocklist.mjs';

const fixture = name => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const sources = async () => [
    {name: 'EasyList', url: 'https://easylist.to/easylist/easylist.txt', version: '1', sha256: 'a', license: 'CC-BY-SA-3.0', text: await fixture('dns-easylist.txt')},
    {name: 'EasyPrivacy', url: 'https://easylist.to/easylist/easyprivacy.txt', version: '2', sha256: 'b', license: 'CC-BY-SA-3.0', text: await fixture('dns-easyprivacy.txt')}
];

test('only pure ||domain^ rules with no options or third-party are extracted', async () => {
    const {blocked, allowed} = extractRules(await fixture('dns-easylist.txt'));
    assert.deepEqual([...blocked].sort(), [
        'ads.example.com', 'deep.sub.doubleclick.example', 'doubleclick.example', 'excepted.example',
        'sub.doubleclick.example', 'tracker.example.net'
    ]);
    assert.deepEqual([...allowed].sort(), ['allowed.doubleclick.example', 'excepted.example']);
});

test('site-scoped exceptions do not reopen a domain on DNS', () => {
    const {allowed} = extractRules('@@||a.example^$domain=site.example\n@@||b.example^$script,domain=~x.example|y.example\n@@||c.example^$from=site.example\n@@||d.example^$script\n@@||e.example^\n');
    assert.deepEqual([...allowed].sort(), ['d.example', 'e.example']);
});

test('CRLF line endings and surrounding whitespace are tolerated', () => {
    const {blocked} = extractRules('||crlf.example^\r\n  ||space.example^  \r\n');
    assert.deepEqual([...blocked].sort(), ['crlf.example', 'space.example']);
});

test('exceptions remove domains, redundant children are dropped, needed exceptions are kept', async () => {
    const collected = {blocked: new Set(), allowed: new Set()};
    for (const source of await sources()) extractRules(source.text, collected);
    const {domains, exceptions} = resolveRules(collected);
    assert.deepEqual(domains, ['ads.example.com', 'analytics.example', 'cdn.allowed.doubleclick.example', 'crlf.example', 'doubleclick.example', 'metrics.example', 'tracker.example.net']);
    // metrics.example: its only exception is site-scoped ($domain=news.example), which a resolver
    // cannot honour, so it stays blocked everywhere.
    // Kept so the resolver lets allowed.doubleclick.example through its blocked parent.
    assert.deepEqual(exceptions, ['allowed.doubleclick.example']);
});

test('domain validation', () => {
    for (const domain of ['a.example', 'x-y.example.co.uk', 'xn--bcher-kva.example']) assert.ok(validDomain(domain), domain);
    for (const domain of ['com', '-a.example', 'a-.example', 'a..example', '10.0.0.1', 'a_b.example', 'a'.repeat(64) + '.example']) assert.ok(!validDomain(domain), domain);
});

test('artifact text, metadata and staged files', async () => {
    const {text, metadata} = buildDnsBlocklist(await sources(), {version: 'v1', generatedAt: '2026-12-10T00:00:00Z'});
    assert.equal(text, 'ads.example.com\nanalytics.example\ncdn.allowed.doubleclick.example\ncrlf.example\ndoubleclick.example\nmetrics.example\ntracker.example.net\n@@allowed.doubleclick.example\n');
    assert.equal(metadata.count, 7);
    assert.equal(metadata.exceptionCount, 1);
    assert.equal(metadata.sha256, createHash('sha256').update(text).digest('hex'));
    assert.deepEqual(metadata.sources.map(source => source.name), ['EasyList', 'EasyPrivacy']);
    assert.equal('text' in metadata.sources[0], false);

    const r2 = await mkdtemp(path.join(os.tmpdir(), 'dns-blocklist-'));
    await assert.rejects(stageDnsBlocklist({sources: await sources(), r2, version: 'v1', generatedAt: '2026-12-10T00:00:00Z'}), /only 7 domains/);
    const many = Array.from({length: 1200}, (_, i) => `||host${i}.example^`).join('\n');
    const entry = await stageDnsBlocklist({sources: [{name: 'Big', text: many}], r2, version: 'v2', generatedAt: '2026-12-10T00:00:00Z'});
    assert.deepEqual(entry.files, ['content/dns/blocklists/v2.txt', 'content/dns/blocklists/v2.json', 'content/dns/current.json']);
    const pointer = JSON.parse(await readFile(path.join(r2, 'content/dns/current.json'), 'utf8'));
    assert.equal(pointer.key, 'content/dns/blocklists/v2.txt');
    assert.equal(pointer.count, 1200);
    const staged = await readFile(path.join(r2, pointer.key));
    assert.equal(createHash('sha256').update(staged).digest('hex'), pointer.sha256);
});

test('a DNS-only list (NoCoin-style) merges with the baseline and keeps its license in metadata', async () => {
    const nocoin = {name: 'NoCoin Filter List', url: 'https://raw.githubusercontent.com/hoshsadiq/adblock-nocoin-list/x/nocoin.txt', version: '3', sha256: 'c', license: 'MIT',
        text: '||miner.example^$third-party\n||pool.example^\n||ads.example.com^\n/coinhive.min.js\n||csp.example^$csp=worker-src \'none\'\n@@||tracker.example.net^\n'};
    const {text, metadata} = buildDnsBlocklist([...await sources(), nocoin], {version: 'v3', generatedAt: '2026-12-10T00:00:00Z'});
    const domains = text.split('\n').filter(line => line && !line.startsWith('@@'));
    assert.deepEqual(domains, ['ads.example.com', 'analytics.example', 'cdn.allowed.doubleclick.example', 'crlf.example', 'doubleclick.example', 'metrics.example', 'miner.example', 'pool.example']);
    // An exception in any list applies to the merged result.
    assert.equal(domains.includes('tracker.example.net'), false);
    assert.deepEqual(metadata.sources.map(source => [source.name, source.license]),
        [['EasyList', 'CC-BY-SA-3.0'], ['EasyPrivacy', 'CC-BY-SA-3.0'], ['NoCoin Filter List', 'MIT']]);
});

test('hosts-file lines are whole-domain blocks; placeholders and comments are ignored', () => {
    const {blocked, allowed} = extractRules('# comment\n127.0.0.1 localhost\n0.0.0.0 0.0.0.0\n0.0.0.0 Ads.Hosts.Example # inline\n127.0.0.1\tpop.hosts.example\n0.0.0.0 bare\n||adblock.example^\n');
    assert.deepEqual([...blocked].sort(), ['adblock.example', 'ads.hosts.example', 'pop.hosts.example']);
    assert.equal(allowed.size, 0);
});

test('noOptionsOnly sources contribute only option-less domain rules', () => {
    const sources = [
        {name: 'Regional', text: '||adserver.example^\n||betting-site.example^$third-party\n', license: 'CC-BY-3.0', dnsNoOptionsOnly: true},
        {name: 'Main', text: '||tracker.example^$third-party\n', license: 'CC-BY-SA-3.0'}
    ];
    const {text, metadata} = buildDnsBlocklist(sources, {version: 't', generatedAt: '2026-12-10T00:00:00Z'});
    assert.deepEqual(text.trim().split('\n'), ['adserver.example', 'tracker.example']);
    assert.equal(metadata.sources[0].dnsNoOptionsOnly, true);
    assert.equal('dnsNoOptionsOnly' in metadata.sources[1], false);
});
