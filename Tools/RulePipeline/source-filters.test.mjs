import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {advancedBytes, compatibleRules, domainRulesOnly, readLocalSource, sameUpstream, supportedAdvancedRules, withoutAdvancedRules} from './source-filters.mjs';
import {extractRules} from './dns-blocklist.mjs';

test('domain-rules keeps cross-site whole-domain network rules only', () => {
    const text = [
        '! comment', '[Adblock Plus 2.0]', '||ads.example^', '||pop.example^$popup,third-party', '||img.example^$image,3p',
        '||scoped.example^$domain=site.example', '||redirect.example^$redirect=noopjs', '||path.example/ads/',
        'site.example##.banner', '##.generic', '@@||ok.example^$script,domain=site.example', '@@||site.example^$document',
        '@@||cosmetic.example^$elemhide', '||wild*.example^', '/regex.example/'
    ].join('\n');
    assert.deepEqual(domainRulesOnly(text).trim().split('\n'),
        ['||ads.example^', '||pop.example^$popup,third-party', '||img.example^$image,3p', '@@||ok.example^$script,domain=site.example']);
    assert.equal(domainRulesOnly('##.only-cosmetic\n'), '');
});

test('local sources are read from the lists directory only', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'qb-lists-'));
    await mkdir(path.join(directory, 'sub'));
    await writeFile(path.join(directory, 'sub/list.txt'), '||ads.example^\n');
    assert.equal(await readLocalSource('sub/list.txt', directory), '||ads.example^\n');
    await assert.rejects(readLocalSource('../outside.txt', directory), /outside/);
    await assert.rejects(readLocalSource('/etc/hosts', directory), /outside/);
    await writeFile(path.join(directory, 'nul.txt'), 'a\0b');
    await assert.rejects(readLocalSource('nul.txt', directory), /Rejected/);
});

test('sameUpstream compares what is fetched, not names or filters', () => {
    const github = {repository: 'easylist/easylistchina', roots: ['easylistchina.txt']};
    assert.ok(sameUpstream({name: 'A', github}, {name: 'B', filter: 'domain-rules', github: {...github}}));
    assert.ok(!sameUpstream({github}, {github: {...github, roots: ['other.txt']}}));
    assert.ok(!sameUpstream({url: 'https://a.example/list.txt'}, {github}));
});

test('QuietBrowse Illegal Ads parses and feeds the DNS list', async () => {
    const text = await readLocalSource('quietbrowse-illegal-ads.txt');
    assert.match(text, /^! License: CC-BY-SA-3\.0/m);
    assert.match(text, /^! Version: \d+/m);
    const {blocked} = extractRules(text);
    for (const domain of ['twinred.com', 'rollerads.com', 'admax.shinobi.jp']) assert.ok(blocked.has(domain), domain);
    // Never a whole parent service: only the AdMax host of shinobi.jp.
    assert.equal(blocked.has('shinobi.jp'), false);
});

test('compatible keeps uBO/AdGuard rule data Safari can use and never blocks a whole site', () => {
    const text = [
        '! Title: example', '[Adblock Plus 2.0]', '||ads.example^$3p,xhr,frame', '@@||cdn.example^$ghide,1p', '||doc.example^$doc',
        '||site.example^$document,third-party', '@@||bank.example^$document', '||mail.example^$all', '*$all,domain=scam.example',
        '*$script,domain=scam.example', '||r.example^$script,redirect=noopjs', '||q.example^$removeparam=utm', '||c.example^$csp=script-src',
        '/ads\\$/$script', '/wf/open^$all', 'site.example##.banner', 'site.example##^script:has-text(ad)', 'site.example#%#window.ad = 0',
        'site.example$$script[data-ad]', '[$path=/x]site.example##.ad', 'site.example##+js(set, ads, false)',
        'site.example##+js(trusted-click-element, button)', 'site.example#@#+js(trusted-click-element, button)',
        "site.example#%#//scriptlet('set-constant', 'ads', 'false')", 'site.example#?#.ad:has-text(Sponsored)'
    ].join('\n');
    const all = 'script,image,stylesheet,subdocument,xmlhttprequest,media,font,ping,websocket,other';
    assert.deepEqual(compatibleRules(text).trim().split('\n'), [
        '||ads.example^$third-party,xmlhttprequest,subdocument', '@@||cdn.example^$generichide,~third-party',
        '@@||bank.example^$document', `||mail.example^$${all}`, '*$script,domain=scam.example',
        '/ads\\$/$script', `/wf/open^$${all}`, 'site.example##.banner', 'site.example##+js(set, ads, false)',
        'site.example#@#+js(trusted-click-element, button)', "site.example#%#//scriptlet('set-constant', 'ads', 'false')",
        'site.example#?#.ad:has-text(Sponsored)'
    ]);
});

test('advanced rules: unsupported ones are dropped, budgeted lists keep their exceptions', () => {
    const advanced = ['@@||site.example^$generichide', 'site.example#%#//scriptlet("ubo-set", "ads", "false")',
        'site.example#%#//scriptlet("ubo-trusted-click-element", "button")', 'site.example#$#.ad { display: none !important; }'].join('\n');
    const {text, dropped} = supportedAdvancedRules(advanced);
    assert.deepEqual(dropped, ['site.example#%#//scriptlet("ubo-trusted-click-element", "button")']);
    assert.equal(text.split('\n').length, 3);
    const list = ['||ads.example^', 'site.example##.banner', 'site.example##+js(set, ads, false)', 'site.example#@#+js(set, ads, false)',
        'site.example#?#.ad:has-text(Sponsored)', '@@||site.example^$ghide'].join('\n');
    assert.deepEqual(withoutAdvancedRules(list).split('\n'),
        ['||ads.example^', 'site.example##.banner', 'site.example#@#+js(set, ads, false)', '@@||site.example^$ghide']);
    const size = advancedBytes(list);
    assert.ok(size.rules > 0 && size.kept > 0, JSON.stringify(size));
    assert.deepEqual(advancedBytes('||ads.example^\nsite.example##.banner\n'), {rules: 0, kept: 0});
});
