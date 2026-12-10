import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readdir, readFile, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {archiveSources} from './archive-sources.mjs';

const sha256 = text => createHash('sha256').update(text).digest('hex');
const REVISION = 'a'.repeat(40);

async function fakeBuild(root, publishedAt, locales) {
    const stamp = publishedAt.replace(/[-:]/g, '').replace('T', '').slice(0, 12);
    const input = path.join(root, `build-${stamp}`), upstreamDirectory = path.join(input, 'work', 'upstream');
    await mkdir(upstreamDirectory, {recursive: true});
    const report = {schemaVersion: 1, publishedAt, signed: true, locales: {}};
    for (const [locale, status, texts] of locales) {
        const directory = path.join(input, 'work', locale), version = `${stamp}-${locale}`;
        await mkdir(path.join(directory, 'sources'), {recursive: true});
        const sources = [], upstream = [];
        for (const [index, [raw, filtered]] of texts.entries()) {
            const file = `sources/${String(index).padStart(2, '0')}.txt`;
            await writeFile(path.join(directory, file), filtered);
            await writeFile(path.join(upstreamDirectory, `${sha256(raw)}.txt`), raw);
            sources.push({name: `List ${index}`, url: `https://example.test/${index}.txt`, path: file, version: '1', revision: sha256(raw), sha256: sha256(filtered), license: 'GPL-3.0-only', licenseURL: 'https://example.test/license', language: locale});
            upstream.push({path: file, upstreamSHA256: sha256(raw)});
        }
        await writeFile(path.join(directory, 'catalog.json'), JSON.stringify({schemaVersion: 1, version, publishedAt, locale, resourceBaseURL: 'https://example.test/', sources}));
        await writeFile(path.join(directory, 'upstream.json'), JSON.stringify({schemaVersion: 1, sources: upstream}));
        report.locales[locale] = {status, version, extraVersion: `${stamp}-x-${locale}`};
    }
    await writeFile(path.join(input, 'report.json'), JSON.stringify(report));
    return input;
}

async function fakeExport(root, marker) {
    const directory = path.join(root, `export-${marker}`);
    for (const file of ['LICENSE', 'README.md', 'Tools/RulePipeline/build.mjs', 'Tools/RuleCompiler/Package.swift']) {
        await mkdir(path.dirname(path.join(directory, file)), {recursive: true});
        await writeFile(path.join(directory, file), `${file} ${marker}\n`);
    }
    return directory;
}

test('archives ready locales with deduplicated inputs, upstream texts and the build source', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'archive-sources-')), tree = path.join(root, 'tree');
    const shared = ['! shared upstream\n||ads.example^\n##.ad\n', '||ads.example^\n'];
    const input = await fakeBuild(root, '2026-12-10T03:17:00Z', [
        ['en', 'ready', [shared]], ['sv', 'ready', [shared, ['! sv\n||sv.example^\n', '! sv\n||sv.example^\n']]], ['de', 'failed', [shared]]]);
    const result = await archiveSources({input, exportDirectory: await fakeExport(root, 'one'), tree, revision: REVISION});
    assert.deepEqual(result.locales, ['en', 'sv']);
    assert.equal(result.version, '202612100317');
    const release = JSON.parse(await readFile(path.join(tree, 'releases/202612100317/release.json'), 'utf8'));
    assert.equal(release.sourceRevision, REVISION);
    assert.deepEqual(Object.keys(release.locales).sort(), ['en', 'sv']);
    assert.match(release.source, /^source\/[a-f0-9]{64}\.tar\.gz$/);
    // Shared filtered and upstream texts are stored once; every stored file hashes to its name.
    const stored = await readdir(path.join(tree, 'inputs'));
    assert.equal(stored.length, 3);
    for (const name of stored) assert.equal(sha256(await readFile(path.join(tree, 'inputs', name))) + '.txt', name);
    const inputs = JSON.parse(await readFile(path.join(tree, 'releases/202612100317/inputs/sv.json'), 'utf8'));
    assert.equal(inputs.sources[0].file, `inputs/${sha256(shared[1])}.txt`);
    assert.equal(inputs.sources[0].upstreamFile, `inputs/${sha256(shared[0])}.txt`);
    assert.equal(await readFile(path.join(tree, 'releases/202612100317/catalogs/sv.json'), 'utf8'), await readFile(path.join(input, 'work/sv/catalog.json'), 'utf8'));
    assert.match(await readFile(path.join(tree, 'README.md'), 'utf8'), /Corresponding source/);
});

test('rejects inputs that do not match their catalog digest', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'archive-sources-'));
    const input = await fakeBuild(root, '2026-12-10T03:17:00Z', [['en', 'ready', [['raw\n', 'filtered\n']]]]);
    await writeFile(path.join(input, 'work/en/sources/00.txt'), 'tampered\n');
    await assert.rejects(archiveSources({input, exportDirectory: await fakeExport(root, 'one'), tree: path.join(root, 'tree'), revision: REVISION}), /does not match/);
});

test('prunes expired releases and unreferenced files, keeping each locale\'s latest release', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'archive-sources-')), tree = path.join(root, 'tree');
    const old = await fakeBuild(root, '2026-11-01T03:17:00Z', [['en', 'ready', [['old en\n', 'old en\n']]], ['zh', 'ready', [['old zh\n', 'old zh\n']]]]);
    await archiveSources({input: old, exportDirectory: await fakeExport(root, 'old'), tree, revision: REVISION});
    const current = await fakeBuild(root, '2026-12-10T03:17:00Z', [['en', 'ready', [['new en\n', 'new en\n']]], ['zh', 'failed', []]]);
    const result = await archiveSources({input: current, exportDirectory: await fakeExport(root, 'new'), tree, revision: REVISION});
    // zh's only release is old but still the latest zh feed, so it stays (publish.mjs keeps that feed too).
    assert.deepEqual(result.releases, ['202611010317', '202612100317']);
    const later = await fakeBuild(root, '2026-12-11T03:17:00Z', [['en', 'ready', [['newer en\n', 'newer en\n']]], ['zh', 'ready', [['new zh\n', 'new zh\n']]]]);
    const pruned = await archiveSources({input: later, exportDirectory: await fakeExport(root, 'new'), tree, revision: REVISION});
    assert.deepEqual(pruned.releases, ['202612100317', '202612110317']);
    assert.deepEqual(pruned.removedReleases, ['202611010317']);
    const stored = (await readdir(path.join(tree, 'inputs'))).sort();
    assert.deepEqual(stored, [sha256('new en\n'), sha256('newer en\n'), sha256('new zh\n')].map(hash => `${hash}.txt`).sort());
    assert.equal((await readdir(path.join(tree, 'source'))).length, 1);
});
