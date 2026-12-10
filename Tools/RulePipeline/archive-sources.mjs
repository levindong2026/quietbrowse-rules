#!/usr/bin/env node
// Adds a build's corresponding source to a checkout of the `sources` branch of the public
// repository (https://github.com/levindong2026/quietbrowse-rules), before the feeds are uploaded:
//
//   node Tools/RulePipeline/archive-sources.mjs --input <build.mjs output> --export <export_public_rules.mjs output> \
//        --tree <sources branch work tree> --revision <commit the build ran from> [--retention-days 14]
//
// Layout of the branch (files are deduplicated by SHA-256 across releases):
//   inputs/<sha256>.txt                     every input the compiler read, and the unfiltered upstream text it came from
//   source/<sha256>.tar.gz                  the build source (export tree) that produced a release
//   releases/<version>/release.json         publishedAt, feed versions per locale, which source archive
//   releases/<version>/catalogs/<l>.json    the locale's catalog as built (upstream URL, revision, licence, SHA-256 per input)
//   releases/<version>/inputs/<l>.json      catalog entry -> inputs/ file, plus the unfiltered upstream file
// <version> is the 12-digit UTC stamp that starts every feed version of the build (202612100317-sv).
// Releases older than the retention (the age at which publish.mjs deletes feeds) are removed unless
// one is still the latest release of some locale; files no release references are removed too.
// Git is left to the caller.
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {copyFile, lstat, mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const DIGEST = /^[a-f0-9]{64}$/;
const LOCALE = /^[a-z]{2,3}$/;

function args(argv) {
    const options = {'retention-days': '14'};
    for (let i = 0; i < argv.length; i += 2) {
        if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`Bad argument ${argv[i]}`);
        options[argv[i].slice(2)] = argv[i + 1];
    }
    for (const required of ['input', 'export', 'tree', 'revision']) if (!options[required]) {
        throw new Error('Usage: archive-sources.mjs --input <build output> --export <export dir> --tree <sources work tree> --revision <commit> [--retention-days 14]');
    }
    if (!/^[a-f0-9]{40}$/.test(options.revision)) throw new Error('--revision must be a full commit SHA.');
    return options;
}

const exists = async file => { try { await lstat(file); return true; } catch { return false; } };
const json = value => JSON.stringify(value, null, 1) + '\n';

async function files(directory, prefix = '') {
    const found = [];
    for (const entry of (await readdir(path.join(directory, prefix), {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (relative === '.git') continue;
        if (entry.isSymbolicLink()) throw new Error(`Symbolic link in ${directory}: ${relative}`);
        if (entry.isDirectory()) found.push(...await files(directory, relative));
        else found.push(relative);
    }
    return found;
}

// Content digest of the export tree (paths and bytes), independent of tar metadata.
async function treeDigest(directory) {
    const hash = createHash('sha256');
    for (const file of await files(directory)) hash.update(file + '\0').update(sha256(await readFile(path.join(directory, file))) + '\0');
    return hash.digest('hex');
}

// Copies bytes to inputs/<sha256>.txt after checking they hash to the expected digest.
async function store(tree, source, expected) {
    const bytes = await readFile(source);
    if (sha256(bytes) !== expected) throw new Error(`${source} does not match its SHA-256 ${expected}`);
    const target = path.join(tree, 'inputs', `${expected}.txt`);
    if (!await exists(target)) await writeFile(target, bytes);
    return `inputs/${expected}.txt`;
}

export async function archiveSources({input, exportDirectory, tree, revision, retentionDays = 14}) {
    const report = JSON.parse(await readFile(path.join(input, 'report.json'), 'utf8'));
    const ready = Object.entries(report.locales).filter(([, entry]) => entry.status === 'ready');
    const version = report.publishedAt.replace(/[-:]/g, '').replace('T', '').slice(0, 12);
    if (!/^\d{12}$/.test(version)) throw new Error(`Bad publishedAt ${report.publishedAt}`);
    for (const required of ['LICENSE', 'README.md', 'Tools/RulePipeline/build.mjs', 'Tools/RuleCompiler/Package.swift']) {
        if (!await exists(path.join(exportDirectory, required))) throw new Error(`Export is missing ${required}`);
    }
    await mkdir(path.join(tree, 'inputs'), {recursive: true});
    await mkdir(path.join(tree, 'source'), {recursive: true});

    const release = path.join(tree, 'releases', version);
    if (ready.length) {
        // Build source, once per distinct export tree.
        const digest = await treeDigest(exportDirectory);
        const archive = `source/${digest}.tar.gz`;
        if (!await exists(path.join(tree, archive))) {
            const entries = await files(exportDirectory);
            await run('tar', ['-czf', path.join(tree, archive), '-C', exportDirectory, ...entries], {maxBuffer: 16 * 1024 * 1024});
        }
        await rm(release, {recursive: true, force: true});
        await mkdir(path.join(release, 'catalogs'), {recursive: true});
        await mkdir(path.join(release, 'inputs'), {recursive: true});
        const locales = {};
        for (const [locale, entry] of ready) {
            if (!LOCALE.test(locale)) throw new Error(`Bad locale ${locale}`);
            const directory = path.join(input, 'work', locale);
            const catalogBytes = await readFile(path.join(directory, 'catalog.json'));
            const catalog = JSON.parse(catalogBytes);
            const upstream = JSON.parse(await readFile(path.join(directory, 'upstream.json'), 'utf8'));
            if (catalog.locale !== locale || catalog.version !== entry.version || upstream.sources.length !== catalog.sources.length) throw new Error(`Inconsistent catalog for ${locale}`);
            const inputs = [];
            for (const [index, source] of catalog.sources.entries()) {
                const original = upstream.sources[index];
                if (original.path !== source.path || !DIGEST.test(source.sha256) || !DIGEST.test(original.upstreamSHA256) || !/^sources\/\d+\.txt$/.test(source.path)) throw new Error(`Bad source ${index} of ${locale}`);
                inputs.push({name: source.name, url: source.url, revision: source.revision, license: source.license, licenseURL: source.licenseURL,
                    path: source.path, sha256: source.sha256, file: await store(tree, path.join(directory, source.path), source.sha256),
                    upstreamSHA256: original.upstreamSHA256, upstreamFile: await store(tree, path.join(input, 'work', 'upstream', `${original.upstreamSHA256}.txt`), original.upstreamSHA256)});
            }
            await writeFile(path.join(release, 'catalogs', `${locale}.json`), catalogBytes);
            await writeFile(path.join(release, 'inputs', `${locale}.json`), json({schemaVersion: 1, locale, version: entry.version, sources: inputs}));
            locales[locale] = {version: entry.version, extraVersion: entry.extraVersion, catalog: `releases/${version}/catalogs/${locale}.json`, inputs: `releases/${version}/inputs/${locale}.json`};
        }
        await writeFile(path.join(release, 'release.json'), json({schemaVersion: 1, version, publishedAt: report.publishedAt, sourceRevision: revision,
            source: archive, sourceDigest: digest, locales}));
    }

    // Retention: as publish.mjs, but a release stays while it is the latest of any locale.
    const releases = [];
    if (await exists(path.join(tree, 'releases'))) {
        for (const name of await readdir(path.join(tree, 'releases'))) {
            const file = path.join(tree, 'releases', name, 'release.json');
            if (!/^\d{12}$/.test(name) || !await exists(file)) { await rm(path.join(tree, 'releases', name), {recursive: true, force: true}); continue; }
            releases.push({name, ...JSON.parse(await readFile(file, 'utf8'))});
        }
    }
    const cutoff = Date.parse(report.publishedAt) - retentionDays * 86400_000;
    const latest = new Map();
    for (const entry of releases) for (const locale of Object.keys(entry.locales)) {
        if (!latest.has(locale) || entry.publishedAt > latest.get(locale).publishedAt) latest.set(locale, entry);
    }
    const kept = releases.filter(entry => Date.parse(entry.publishedAt) >= cutoff || [...latest.values()].includes(entry));
    const removed = releases.filter(entry => !kept.includes(entry));
    for (const entry of removed) await rm(path.join(tree, 'releases', entry.name), {recursive: true, force: true});

    const referenced = new Set();
    for (const entry of kept) {
        referenced.add(entry.source);
        for (const locale of Object.keys(entry.locales)) {
            const inputs = JSON.parse(await readFile(path.join(tree, 'releases', entry.name, 'inputs', `${locale}.json`), 'utf8'));
            for (const source of inputs.sources) { referenced.add(source.file); referenced.add(source.upstreamFile); }
        }
    }
    let pruned = 0;
    for (const directory of ['inputs', 'source']) {
        for (const name of await readdir(path.join(tree, directory))) {
            if (!referenced.has(`${directory}/${name}`)) { await rm(path.join(tree, directory, name), {force: true}); pruned++; }
        }
    }
    await writeFile(path.join(tree, 'README.md'), BRANCH_README);
    return {version: ready.length ? version : null, locales: ready.map(([locale]) => locale), releases: kept.map(entry => entry.name).sort(), removedReleases: removed.map(entry => entry.name), prunedFiles: pruned};
}

const BRANCH_README = `# Corresponding source of the published QuietBrowse rule feeds

This branch holds, for every rule feed release still served, the exact inputs and the build
source. It is rewritten by each release (a single commit), so it only contains current releases.

- \`releases/<version>/release.json\`: when the release was built, the feed versions of each locale
  and the build source archive. \`<version>\` is the 12-digit UTC stamp that starts each feed version
  (feed \`202612100317-sv\` belongs to \`releases/202612100317/\`).
- \`releases/<version>/catalogs/<locale>.json\`: the catalog the compiler read: upstream URL, revision,
  licence and SHA-256 of every input.
- \`releases/<version>/inputs/<locale>.json\`: for each catalog entry, the file in \`inputs/\` with the
  exact compiler input (\`file\`) and the unfiltered upstream text it was derived from (\`upstreamFile\`).
- \`inputs/<sha256>.txt\`: input files, named by their SHA-256.
- \`source/<sha256>.tar.gz\`: the build source (this repository's \`main\` tree as used for the build).

To rebuild a locale, unpack its source archive, build the compiler, then run
\`Tools/RuleCompiler/.build/release/RuleCompiler --sources catalog.json --output out --safari-version 17\`
with each input copied to the \`path\` its catalog entry names (relative to the catalog).
`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const options = args(process.argv.slice(2));
    archiveSources({input: path.resolve(options.input), exportDirectory: path.resolve(options.export), tree: path.resolve(options.tree),
        revision: options.revision, retentionDays: Number(options['retention-days'])})
        .then(result => console.log(JSON.stringify(result)))
        .catch(error => { console.error(error.stack ?? error); process.exitCode = 1; });
}
