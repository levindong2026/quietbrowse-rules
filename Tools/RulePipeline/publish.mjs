#!/usr/bin/env node
// Uploads a build.mjs output to the R2 bucket the Worker reads rules from.
//
//   node Tools/RulePipeline/publish.mjs --input <build output> [--bucket quietbrowse-rules] [--dry-run true]
//
// With CLOUDFLARE_API_TOKEN (R2 object read/write) and CLOUDFLARE_ACCOUNT_ID set, it uses
// R2's S3-compatible API (CI). Otherwise it uses wrangler from Services/Cloudflare with the
// local `wrangler login` session. Immutable snapshots go first; each locale's manifest
// pointer is written only after all of that locale's files are in place, so clients
// never see a manifest whose shards are missing. Snapshots older than RETENTION_DAYS
// and no longer referenced are deleted. The DNS blocklist (content/dns/) follows the same
// order: immutable list + metadata first, then the content/dns/current.json pointer.
import {createHash, createHmac} from 'node:crypto';
import {execFile} from 'node:child_process';
import {readFile, writeFile, mkdtemp} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WRANGLER = path.join(ROOT, 'Services/Cloudflare/node_modules/.bin/wrangler');
const RETENTION_DAYS = 14;
const POINTER = /^content\/(?:(?:v2\/)?locales\/|dns\/current\.json$)/;
const DNS = 'dns';
// Same gate as build.mjs uses for rule counts, against the live DNS pointer.
const MAXIMUM_DNS_DROP = 0.2;

function args(argv) {
    const options = {bucket: 'quietbrowse-rules'};
    for (let i = 0; i < argv.length; i += 2) options[argv[i].replace(/^--/, '')] = argv[i + 1];
    if (!options.input) throw new Error('Usage: publish.mjs --input <build output> [--bucket name] [--dry-run true]');
    return options;
}

async function wrangler(argv, attempt = 1) {
    try {
        return await run(WRANGLER, [...argv, '--remote'], {cwd: path.join(ROOT, 'Services/Cloudflare'), maxBuffer: 16 * 1024 * 1024});
    } catch (error) {
        if (attempt >= 3) throw new Error(`wrangler ${argv.slice(0, 4).join(' ')} failed: ${(error.stderr || error.message).trim().slice(-500)}`);
        await new Promise(resolve => setTimeout(resolve, 3000 * attempt));
        return wrangler(argv, attempt + 1);
    }
}

// R2 bucket-scoped tokens work only through the S3-compatible endpoint. Its credentials
// derive from the token: access key = token id, secret = SHA-256 of the token value.
// https://developers.cloudflare.com/r2/api/tokens/#get-s3-api-credentials-from-an-api-token
async function createS3Store(bucket, token, account) {
    const verify = await fetch('https://api.cloudflare.com/client/v4/user/tokens/verify', {headers: {authorization: `Bearer ${token}`}});
    const tokenId = (await verify.json())?.result?.id;
    if (!verify.ok || !tokenId) throw new Error(`Cloudflare token verification failed (${verify.status})`);
    const accessKey = tokenId, secretKey = createHash('sha256').update(token).digest('hex');
    const host = `${account}.r2.cloudflarestorage.com`, region = 'auto', service = 's3';
    const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
    const hash = data => createHash('sha256').update(data).digest('hex');
    const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    async function call(method, key, body = Buffer.alloc(0), extra = {}, attempt = 1) {
        const pathname = `/${bucket}/${key.split('/').map(encode).join('/')}`;
        const time = new Date().toISOString().replace(/[-:]|\.\d{3}/g, ''), date = time.slice(0, 8);
        const headers = {host, 'x-amz-content-sha256': hash(body), 'x-amz-date': time, ...extra};
        const names = Object.keys(headers).map(n => n.toLowerCase()).sort();
        const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
        const canonical = [method, pathname, '', ...names.map(n => `${n}:${lower[n]}`), '', names.join(';'), lower['x-amz-content-sha256']].join('\n');
        const scope = `${date}/${region}/${service}/aws4_request`;
        const toSign = ['AWS4-HMAC-SHA256', time, scope, hash(canonical)].join('\n');
        const signingKey = hmac(hmac(hmac(hmac('AWS4' + secretKey, date), region), service), 'aws4_request');
        const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${hmac(signingKey, toSign).toString('hex')}`;
        const {host: _, ...sent} = headers;
        const response = await fetch(`https://${host}${pathname}`, {method, body: method === 'PUT' ? body : undefined,
            headers: {...sent, authorization}, signal: AbortSignal.timeout(120_000)});
        if (response.ok || (method === 'GET' && response.status === 404)) return response;
        const detail = (await response.text()).slice(0, 300);
        if (attempt >= 3 || [400, 401, 403].includes(response.status)) throw new Error(`R2 ${method} ${key}: ${response.status} ${detail}`);
        await new Promise(resolve => setTimeout(resolve, 3000 * attempt));
        return call(method, key, body, extra, attempt + 1);
    }
    return {
        put: async (key, file, contentType, cacheControl) => { await call('PUT', key, await readFile(file), {'content-type': contentType, 'cache-control': cacheControl}); },
        get: async key => { const response = await call('GET', key); return response.status === 404 ? null : Buffer.from(await response.arrayBuffer()); },
        delete: async key => { await call('DELETE', key); }
    };
}

// Object operations: S3 API with an API token (CI), or wrangler with the local login.
async function createStore(bucket) {
    const token = process.env.CLOUDFLARE_API_TOKEN, account = process.env.CLOUDFLARE_ACCOUNT_ID;
    if (token && account) return createS3Store(bucket, token, account);
    return {
        put: (key, file, contentType, cacheControl) => wrangler(['r2', 'object', 'put', `${bucket}/${key}`, '--file', file, '--content-type', contentType, '--cache-control', cacheControl]),
        get: async key => {
            const scratch = await mkdtemp(path.join(os.tmpdir(), 'quietbrowse-publish-')), file = path.join(scratch, 'object');
            try { await wrangler(['r2', 'object', 'get', `${bucket}/${key}`, '--file', file]); return await readFile(file); } catch { return null; }
        },
        delete: key => wrangler(['r2', 'object', 'delete', `${bucket}/${key}`])
    };
}

async function pool(items, limit, task) {
    let next = 0;
    await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
        while (next < items.length) await task(items[next++]);
    }));
}

function cacheControl(key) {
    if (POINTER.test(key) || key.startsWith('content/pipeline/status')) return 'no-cache';
    return 'public, max-age=86400, immutable';
}

async function main() {
    const options = args(process.argv.slice(2));
    const dryRun = options['dry-run'] === 'true';
    const input = path.resolve(options.input), r2 = path.join(input, 'r2');
    const report = JSON.parse(await readFile(path.join(input, 'report.json')));
    if (!report.signed) throw new Error('Refusing to publish an unsigned build.');
    const ready = Object.entries(report.locales).filter(([, entry]) => entry.status === 'ready');
    const store = dryRun ? null : await createStore(options.bucket);
    const put = async key => {
        if (dryRun) { console.log(`put ${key}`); return; }
        await store.put(key, path.join(r2, key), key.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'application/json', cacheControl(key));
    };

    // 1. Shared and immutable objects for every ready locale.
    const immutable = ready.flatMap(([, entry]) => entry.files.filter(key => !POINTER.test(key)));
    await put('content/v2/public-key.txt');
    await pool(immutable, 8, put);
    // 2. Pointers last.
    await pool(ready.flatMap(([, entry]) => entry.files.filter(key => POINTER.test(key))), 8, put);

    // 3. DNS blocklist: immutable files, then its pointer, unless it shrank too much.
    const dns = report.dns?.status === 'ready' ? {...report.dns} : null;
    if (dns) {
        const live = dryRun ? null : await store.get('content/dns/current.json');
        const previousCount = live ? JSON.parse(live).count : null;
        if (previousCount && dns.count < previousCount * (1 - MAXIMUM_DNS_DROP)) {
            dns.status = 'failed';
            dns.error = `DNS blocklist fell from ${previousCount} to ${dns.count} domains`;
            console.error(dns.error);
            process.exitCode = 1;
        } else {
            for (const key of dns.files.filter(key => !POINTER.test(key))) await put(key);
            for (const key of dns.files.filter(key => POINTER.test(key))) await put(key);
        }
    }
    const dnsPublished = dns?.status === 'ready';

    // 4. History, retention and a public status summary.
    let history = {schemaVersion: 1, releases: []};
    const previous = dryRun ? null : await store.get('content/pipeline/history.json');
    if (previous) history = JSON.parse(previous);
    else console.error('No previous history; starting a new one.');
    history.releases.push(...ready.map(([locale, entry]) => ({locale, publishedAt: report.publishedAt, version: entry.version, extraVersion: entry.extraVersion,
        keys: entry.files.filter(key => !POINTER.test(key) && !key.startsWith('content/pipeline/'))})));
    if (dnsPublished) history.releases.push({locale: DNS, publishedAt: report.publishedAt, version: dns.version, keys: dns.files.filter(key => !POINTER.test(key))});
    const cutoff = Date.parse(report.publishedAt) - RETENTION_DAYS * 86400_000;
    const latest = new Map();
    for (const release of history.releases) if (!latest.has(release.locale) || release.publishedAt > latest.get(release.locale).publishedAt) latest.set(release.locale, release);
    const expired = history.releases.filter(release => Date.parse(release.publishedAt) < cutoff && latest.get(release.locale) !== release);
    await pool(expired.flatMap(release => release.keys), 8, async key => {
        if (dryRun) { console.log(`delete ${key}`); return; }
        try { await store.delete(key); } catch (error) { console.error(error.message); }
    });
    history.releases = history.releases.filter(release => !expired.includes(release));
    const status = {schemaVersion: 1, checkedAt: report.publishedAt,
        locales: Object.fromEntries([...latest].filter(([locale]) => locale !== DNS).sort().map(([locale, release]) => [locale, {version: release.version, publishedAt: release.publishedAt}])),
        dns: latest.has(DNS) ? {version: latest.get(DNS).version, publishedAt: latest.get(DNS).publishedAt} : null,
        failedThisRun: [...Object.entries(report.locales).filter(([, entry]) => entry.status !== 'ready').map(([locale, entry]) => ({locale, error: entry.error?.split('\n')[0]})),
            ...(report.dns && !dnsPublished ? [{locale: DNS, error: (dns?.error ?? report.dns.error)?.split('\n')[0]}] : [])]};
    for (const [name, value] of [['history.json', history], ['status.json', status]]) {
        const file = path.join(r2, 'content/pipeline', name);
        await writeFile(file, JSON.stringify(value, null, 1) + '\n');
        await put(`content/pipeline/${name}`);
    }
    console.log(JSON.stringify({published: ready.map(([locale]) => locale), dns: dnsPublished ? dns.version : null, deletedReleases: expired.length, failed: status.failedThisRun}));
}

main().catch(error => { console.error(error.stack ?? error); process.exitCode = 1; });
