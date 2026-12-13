// Helpers for sources.json entries that are not plain upstream downloads:
//
// - `local`: a list kept in this repository (Tools/RulePipeline/lists/), e.g. the
//   QuietBrowse-owned "QuietBrowse Illegal Ads" list. `local.url` is the public
//   provenance URL recorded in the catalog (the compiler requires https).
// - `filter: "domain-rules"`: keep only whole-domain network rules of an upstream
//   list (third-party ad servers, popunder domains), so a regional list's ad-server
//   section can go into the shared baseline without its site-specific cosmetic rules.
// - `filter: "compatible"`: for uBlock Origin / AdGuard lists (rule data only, never their
//   code). Drops rule types neither the Safari converter nor the Extra engine can apply
//   (`$redirect`, `$removeparam`, `$csp`, HTML filtering, raw JavaScript, ...) so they do
//   not bloat the audit reports, spells uBO option aliases the way the converter reads
//   them, and never blocks a whole site: blocking rules with `$document` are dropped and
//   `$all` is narrowed to subresources. Scriptlets the Extra engine does not implement are
//   dropped after compilation by `supportedAdvancedRules` (the engine's own parser decides).
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compileEnhancedRules} from '../../Extensions/Enhanced/Resources/engine.js';
import {compilePublicPageRules} from '../../Extensions/Enhanced/Resources/remote-page-source.js';

export const LISTS_DIRECTORY = fileURLToPath(new URL('./lists/', import.meta.url));
const MAXIMUM_LOCAL_BYTES = 2 * 1024 * 1024;

// Request-type and party options that keep a whole-domain rule cross-site safe.
// Anything else (`$domain=`, `$redirect`, `$removeparam`, `$csp`, `$document`, ...) drops the rule.
const NETWORK_OPTIONS = new Set(['third-party', '3p', 'first-party', '1p', '~third-party', 'popup', 'script', 'image',
    'stylesheet', 'subdocument', 'xmlhttprequest', 'media', 'object', 'font', 'ping', 'websocket', 'other', 'all',
    'important', 'match-case', '~script', '~image', '~stylesheet', '~subdocument', '~xmlhttprequest', '~media', '~object']);
const DOMAIN_RULE = /^(@@)?\|\|([a-z0-9][a-z0-9.-]*\.[a-z0-9-]+)\^(?:\$(.+))?$/i;

export function domainRulesOnly(text) {
    const kept = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        const match = DOMAIN_RULE.exec(line);
        if (!match) continue;
        const [, exception, , options] = match;
        const list = options === undefined ? [] : options.split(',').map(option => option.trim().toLowerCase());
        // Exceptions may be scoped with `$domain=` (that only narrows blocking); blocks may not.
        const allowed = option => NETWORK_OPTIONS.has(option) || (exception && option.startsWith('domain='));
        if (list.every(allowed)) kept.push(line);
    }
    return kept.length ? kept.join('\n') + '\n' : '';
}

export async function readLocalSource(relativePath, directory = LISTS_DIRECTORY) {
    const base = path.resolve(directory);
    const file = path.resolve(base, relativePath);
    if (path.isAbsolute(relativePath) || !file.startsWith(base + path.sep)) throw new Error(`Local source ${relativePath} is outside ${base}`);
    const bytes = await readFile(file);
    if (bytes.length > MAXIMUM_LOCAL_BYTES || bytes.includes(0)) throw new Error(`Rejected local source ${relativePath}`);
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
}

// A filtered baseline entry duplicates a locale source that already brings the whole list.
export const sameUpstream = (a, b) => JSON.stringify(a.url ?? a.github ?? a.local) === JSON.stringify(b.url ?? b.github ?? b.local);

// Network options the Safari converter cannot express (or that need uBO/AdGuard-only machinery).
const UNSUPPORTED_OPTIONS = new Set(['redirect', 'redirect-rule', 'rewrite', 'removeparam', 'queryprune', 'urlskip', 'uritransform',
    'urltransform', 'replace', 'csp', 'permissions', 'header', 'removeheader', 'cname', 'reason', 'strict1p', 'strict3p',
    'strict-first-party', 'strict-third-party', 'to', 'method', 'ipaddress', 'popunder', 'hls', 'jsonprune', 'xmlprune',
    'referrerpolicy', 'stealth', 'cookie', 'network', 'app', 'extension', 'jsinject', 'urlblock', 'content', 'empty', 'mp4',
    'inline-script', 'inline-font', 'webrtc', 'genericblock', 'egress', 'requestheader', 'responseheader']);
// uBO spellings, written the way the converter reads them.
const ALIASES = new Map([['xhr', 'xmlhttprequest'], ['~xhr', '~xmlhttprequest'], ['frame', 'subdocument'], ['~frame', '~subdocument'],
    ['css', 'stylesheet'], ['~css', '~stylesheet'], ['doc', 'document'], ['ghide', 'generichide'], ['ehide', 'elemhide'],
    ['shide', 'specifichide'], ['1p', '~third-party'], ['first-party', '~third-party'], ['~1p', 'third-party'],
    ['3p', 'third-party'], ['~3p', '~third-party'], ['from', 'domain']]);
// uBO `$all` without the top-level document (and without popups).
const SUBRESOURCES = 'script,image,stylesheet,subdocument,xmlhttprequest,media,font,ping,websocket,other';
const TYPED = new Set(SUBRESOURCES.split(',').concat(['popup', 'object']));
// Cosmetic, scriptlet and CSS-injection rules: an optional domain list, then the separator.
const COSMETIC = /^[^\s|/@$#]*#[@$?%]*#/;

/** One network rule spelled for the converter, or null when it must not reach Safari. */
function compatibleNetworkRule(line) {
    const exception = line.startsWith('@@'), body = exception ? line.slice(2) : line;
    // Options follow the last `$`, or for a /regular expression/ the `$` right after its closing slash.
    const regexEnd = body.startsWith('/') ? body.lastIndexOf('/$') : -1;
    const at = regexEnd > 0 ? regexEnd + 1 : body.startsWith('/') && body.endsWith('/') ? -1 : body.lastIndexOf('$');
    if (at < 0) return line;
    const pattern = body.slice(0, at), options = [];
    for (const raw of body.slice(at + 1).split(',')) {
        const option = raw.trim(), equals = option.indexOf('='), key = (equals < 0 ? option : option.slice(0, equals)).toLowerCase();
        if (!key || UNSUPPORTED_OPTIONS.has(key.replace(/^~/, ''))) return null;
        const spelled = ALIASES.get(key) ?? key;
        // Never block a whole site: no top-level document blocking, `$all` narrowed to subresources.
        if (!exception && spelled === 'document') return null;
        if (!exception && spelled === 'all') { options.push(SUBRESOURCES); continue; }
        options.push(equals < 0 ? spelled : spelled + option.slice(equals));
    }
    // A blocking rule that matches every request (`*$all,domain=...`, `*$domain=...`) is meant to block
    // a whole site; only explicitly typed ones (`*$script,domain=...`) are kept.
    if (!exception && (pattern === '' || pattern === '*') && !options.some(option => TYPED.has(option))) return null;
    return `${exception ? '@@' : ''}${pattern}$${options.join(',')}`;
}


// Lines the compiler routes to advanced.txt (the Extra engine) rather than to Safari's native rules:
// scriptlets, CSS injection and procedural cosmetics.
const ADVANCED = /#@?%#|#@?\$\??#|#@?\?#|#@?#\+js\(|:(?:style|remove|has-text|upward|xpath|matches-css(?:-before|-after)?|matches-attr|matches-path|matches-prop|matches-media|min-text-length|watch-attr|remove-attr|remove-class|others|if|if-not|nth-ancestor|-abp-has|-abp-contains|-abp-properties|contains)\(/;
const isAdvanced = line => COSMETIC.test(line) && ADVANCED.test(line);
const isException = line => /^[^\s|/@$#]*#@/.test(line);

// A uBO `+js()` call spelled the way the compiler hands it to the Extra engine (`#%#//scriptlet(...)`).
function asCompiled(line) {
    const call = /^([^#]*)#(@?)#\+js\((.*)\)$/.exec(line);
    if (!call) return line;
    const [name, ...rest] = call[3].split(/,\s*/);
    const args = [JSON.stringify('ubo-' + name.trim().replace(/\.js$/, '')), ...rest.map(value => JSON.stringify(value.trim()))];
    return `${call[1]}#${call[2]}%#//scriptlet(${args.join(', ')})`;
}

// Indexes of cosmetic/scriptlet lines that neither the Extra engine's DOM parser nor its page-rule parser accepts.
function unsupportedLines(lines) {
    const rejected = new Set();
    for (let start = 0; start < lines.length; start += 2000) {
        const chunk = lines.slice(start, start + 2000).join('\n');
        const page = compilePublicPageRules(chunk), accepted = new Set([...page.acceptedLines, ...page.partialLines]);
        for (const {line} of compileEnhancedRules(chunk).unsupported) if (line > 0 && !accepted.has(line)) rejected.add(start + line - 1);
    }
    for (const index of rejected) { const rule = lines[index].trim(); if (rule.startsWith('@@') || !COSMETIC.test(rule)) rejected.delete(index); }
    return rejected;
}

export function compatibleRules(text) {
    const kept = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        // Comments, list headers and AdGuard `[$path=…]`/`[$domain=…]` cosmetic modifiers (not supported).
        if (!line || line.startsWith('!') || line.startsWith('[')) continue;
        if (COSMETIC.test(line)) {
            // HTML filtering (uBO `##^`) and raw JavaScript (AdGuard `#%#` without `//scriptlet`) never reach Safari.
            if (/#@?#\^/.test(line) || /#@?%#(?!\/\/scriptlet\()/.test(line)) continue;
            kept.push(line);
            continue;
        }
        // AdGuard HTML filtering (`$$`, `$@$`).
        if (/^[^\s|/]*\$@?\$/.test(line)) continue;
        const rule = compatibleNetworkRule(line);
        if (rule) kept.push(rule);
    }
    // Scriptlets and procedural rules the Extra engine does not implement are dropped here (never implemented).
    const advanced = kept.map((line, index) => [line, index]).filter(([line]) => isAdvanced(line) && !isException(line));
    const rejected = unsupportedLines(advanced.map(([line]) => asCompiled(line)));
    const drop = new Set([...rejected].map(index => advanced[index][1]));
    const result = kept.filter((line, index) => !drop.has(index));
    return result.length ? result.join('\n') + '\n' : '';
}

/**
 * Keeps the compiler's advanced (Extra) rules that the Extra engine can apply. A cosmetic,
 * scriptlet or CSS rule that neither the engine's DOM parser nor its page-rule parser
 * accepts is dropped, so unimplemented uBO/AdGuard scriptlets never count against the
 * 256 KB advanced.txt limit; nothing new is implemented. `@@` exceptions and network
 * lines (popup rules, frame exceptions) are always kept. Returns the text and the dropped lines.
 */
export function supportedAdvancedRules(text) {
    const lines = text.split('\n'), rejected = unsupportedLines(lines);
    return {text: lines.filter((line, index) => !rejected.has(index)).join('\n'), dropped: lines.filter((line, index) => rejected.has(index))};
}

/** The sites (non-`~` domains) a cosmetic or scriptlet rule is limited to; empty for a rule that applies everywhere. */
export function cosmeticDomains(line) {
    const at = line.search(/#[@$?%]*#/);
    return at <= 0 ? [] : line.slice(0, at).split(',').map(token => token.trim()).filter(token => token && !token.startsWith('~'));
}

/**
 * A list's advanced (Extra) rules that the Extra engine can apply, each once, with the bytes it adds
 * to advanced.txt. Exceptions are not included: they always stay (see keepAdvancedRules).
 */
export function advancedRuleLines(text) {
    const lines = [...new Set(text.split('\n').map(raw => raw.trim()).filter(line => line && !line.startsWith('!') && isAdvanced(line) && !isException(line)))];
    const compiled = lines.map(asCompiled), rejected = unsupportedLines(compiled);
    return lines.flatMap((line, index) => rejected.has(index) ? [] : [{line, bytes: Buffer.byteLength(compiled[index]) + 1}]);
}

/** Keeps only the advanced (Extra) rules in `keep` (trimmed lines); exceptions and all other lines stay. */
export function keepAdvancedRules(text, keep) {
    return text.split('\n').filter(raw => { const line = raw.trim(); return !isAdvanced(line) || isException(line) || keep.has(line); }).join('\n');
}

/** Removes a list's advanced (Extra) rules, keeping its exceptions so other lists' rules stay narrowed. */
export function withoutAdvancedRules(text) {
    return text.split('\n').filter(raw => { const line = raw.trim(); return !isAdvanced(line) || isException(line); }).join('\n');
}

// Network lines the compiler also routes to advanced.txt: page-level exceptions and regular-expression popup rules.
const ADVANCED_NETWORK = line => line.startsWith('@@') && /\$(?:.*,)?~?(?:generichide|ghide|elemhide|ehide|specifichide|shide|document|doc)(?:,|=|$)/.test(line) ||
    line.startsWith('/') && /\$(?:.*,)?popup(?:,|$)/.test(line);

/**
 * Estimated bytes a list adds to advanced.txt once unsupported rules are dropped: `rules` are the
 * scriptlet, CSS and procedural rules that `withoutAdvancedRules` removes; `kept` (exceptions,
 * page-level network exceptions, regex popup rules) stay even then.
 */
export function advancedBytes(text) {
    const lines = text.split('\n').map(raw => raw.trim()).filter(line => line && !line.startsWith('!'));
    const rules = lines.filter(line => isAdvanced(line) && !isException(line)).map(asCompiled);
    const kept = lines.filter(line => isAdvanced(line) && isException(line) || ADVANCED_NETWORK(line)).map(asCompiled);
    const size = list => list.length ? Buffer.byteLength(supportedAdvancedRules(list.join('\n')).text) + 1 : 0;
    return {rules: size(rules), kept: size(kept)};
}
