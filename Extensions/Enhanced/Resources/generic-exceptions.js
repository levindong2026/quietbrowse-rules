import {domainToken, matchRuleDomain} from './domains.js';

const MAX_MASK = 2048;
// An action-time frame policy must not reenter a constant carrier on window.URL.
const URLType=URL;
const separator = value => !/[a-z0-9_.%\-]/i.test(value);
function require(value, message) { if (!value) throw new Error(message); }

/** Bounded ABP URL masks, never executable regular expressions or subresource policies. */
export function compileGenericException(text) {
    if (!text.startsWith('@@')) return null;
    const split = text.lastIndexOf('$');
    require(split >= 2 && text.indexOf('$') === split, 'unsupported generic exception syntax');
    const modifiers = text.slice(split + 1).split(','), seen = new Set();
    let domains = [], matchCase = false;
    for (const value of modifiers) {
        const name = value.split('=',1)[0];
        require(!seen.has(name), 'duplicate generic exception modifier'); seen.add(name);
        if (value === 'generichide') continue;
        if (value === 'match-case') { matchCase = true; continue; }
        if (value.startsWith('domain=')) {
            const entries = value.slice(7).split('|');
            require(entries.length > 0 && entries.length <= 1024 && entries.every(x => /^(?:~)?(?:\*\.)?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*(?:\.\*)?$/i.test(x)), 'unsupported generic exception domain');
            domains = entries.map(domainToken); continue;
        }
        throw new Error('unsupported generic exception modifier');
    }
    require(seen.has('generichide'), 'unsupported network or scriptlet syntax');
    let mask = text.slice(2,split), anchor = 'any', end = false;
    require(mask.length <= MAX_MASK && !/[\s\\]/.test(mask) && !(mask.startsWith('/') && mask.endsWith('/')), 'unsupported generic exception mask');
    if (mask.startsWith('||')) { anchor = 'domain'; mask = mask.slice(2); }
    else if (mask.startsWith('|')) { anchor = 'start'; mask = mask.slice(1); }
    if (mask.endsWith('|')) { end = true; mask = mask.slice(0,-1); }
    require(!mask.includes('|') && (mask || anchor === 'any' && !end), 'unsupported generic exception anchor');
    require((mask.match(/\*/g) ?? []).length <= 16, 'generic exception wildcard limit');
    // A fixed host-prefix/caret mask cannot change through same-document navigation.
    const dynamic = Boolean(mask) && !(anchor === 'domain' && /^[a-z0-9_.-]+\^?$/i.test(mask) && !end);
    return {domains, mask: matchCase ? mask : mask.toLowerCase(), anchor, end, matchCase, dynamic};
}

export function genericDocumentURL(document) {
    try { return genericURL(document.location.href); } catch { return null; }
}

/** The same bounded HTTP request URL representation for trusted frame captures. */
export function genericURL(value) {
    try {
        if (typeof value !== 'string') return null;
        const url = new URLType(value);
        if (!['http:','https:'].includes(url.protocol)) return null;
        // Requests have no fragment. User information cannot impersonate a domain anchor.
        const text = url.protocol + '//' + url.host + url.pathname + url.search;
        return text.length <= 4096 ? {text, hostname:url.hostname, hostStart:url.protocol.length + 2, hostLength:url.hostname.length} : null;
    } catch { return null; }
}

function at(mask, text, start, end, budget) {
    let cursor = start, token = 0, star = -1, retry = start;
    while (cursor < text.length) {
        if (--budget.remaining < 0) { budget.limited = true; return false; }
        if (token === mask.length) {
            if (!end) return true;
            if (star < 0) return false;
            token = star + 1; cursor = ++retry; continue;
        }
        const value = mask[token];
        if (value === '*') { star = token++; retry = cursor; continue; }
        if (value === text[cursor] || value === '^' && separator(text[cursor])) { token++; cursor++; continue; }
        if (star < 0) return false;
        token = star + 1; cursor = ++retry;
    }
    while (mask[token] === '*' || mask[token] === '^') token++;
    return token === mask.length;
}

export function matchesGenericException(rule, url, budget) {
    if (!url || !matchRuleDomain(rule,url.hostname)) return false;
    return matchesURLMask(rule,url,budget);
}

/** Domain-free mask primitive, not a context/authority validator. Frame policy
 * supplies only its registered, current native HTTP(S) capture after checking
 * packet constraints. Do not replace the ordinary domain-aware entry above.
 */
export function matchesGenericURLMask(rule, url, budget) {
    if (!Array.isArray(rule?.domains) || rule.domains.length !== 0 ||
        typeof url?.text !== 'string' || url.text.length > 4096 || !/^https?:\/\//.test(url.text)) return false;
    return matchesURLMask(rule,url,budget);
}

function matchesURLMask(rule, url, budget) {
    const text = rule.matchCase ? url.text : url.text.toLowerCase();
    if (!rule.mask) return true;
    if (rule.anchor === 'start') return at(rule.mask,text,0,rule.end,budget);
    if (rule.anchor === 'domain') {
        const finish = url.hostStart + url.hostLength;
        for (let start = url.hostStart; start < finish; start++) {
            if (start === url.hostStart || text[start-1] === '.') {
                if (at(rule.mask,text,start,rule.end,budget)) return true;
                if (budget.limited) return false;
            }
        }
        return false;
    }
    // Literal-prefix skipping bounds common unanchored masks without regex backtracking.
    const first = rule.mask[0];
    for (let start = 0; start <= text.length; start++) {
        if (first !== '*' && first !== '^') {
            start = text.indexOf(first,start); if (start < 0) return false;
        }
        if (at(rule.mask,text,start,rule.end,budget)) return true;
        if (budget.limited) return false;
    }
    return false;
}
