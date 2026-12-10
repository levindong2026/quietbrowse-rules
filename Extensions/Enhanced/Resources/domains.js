import {publicSuffixData} from './public-suffix-data.js';

// Host matching is also called by action-time document policies. A later MAIN
// URL carrier must not reenter that policy or choose the hostname parser.
const URLType = URL;
const suffixes = new Set(publicSuffixData);
function assert(condition, message) { if (!condition) throw new Error(message); }
function string(value, maximum = 1024) { assert(typeof value === 'string' && value.length <= maximum, 'invalid string'); return value; }
export function normalizeHostname(value) {
    const raw = string(value, 253).toLowerCase();
    // URL/Location serialize IPv6 hosts with brackets. Parse that host form
    // without admitting a port, zone identifier, URL or trailing domain dot.
    if (raw.startsWith('[')) {
        assert(/^\[[0-9a-f:.]+\]$/.test(raw), 'invalid domain');
        return new URLType('https://' + raw).hostname;
    }
    const input = raw.replace(/\.$/, '');
    assert(input && !/[\s\/@:#?]/.test(input), 'invalid domain');
    return new URLType('https://' + input).hostname;
}
export function domainToken(value) {
    string(value, 256); const exclude = value.startsWith('~'), raw = exclude ? value.slice(1) : value;
    const entity = raw.endsWith('.*'), name = entity ? raw.slice(0, -2) : raw.replace(/^\*\./, '');
    return {exclude, entity, name: normalizeHostname(name)};
}
function entityOf(host) {
    const labels = host.split('.'); let length = 1;
    for (let i = 0; i < labels.length; i++) {
        const tail = labels.slice(i).join('.');
        if (suffixes.has('!' + tail)) { length = labels.length - i - 1; break; }
        if (suffixes.has(tail)) length = Math.max(length, labels.length - i);
        if (i > 0 && suffixes.has('*.' + tail)) length = Math.max(length, labels.length - i + 1);
    }
    return labels.length > length ? labels.slice(0, -length).join('.') : '';
}
export function matchRuleDomain(rule, host) {
    let candidate; try { candidate = normalizeHostname(host); } catch { return false; }
    const matches = token => {
        const value = token.entity ? entityOf(candidate) : candidate;
        return value === token.name || value.endsWith('.' + token.name);
    };
    return !rule.domains.some(x => x.exclude && matches(x)) &&
        (!rule.domains.some(x => !x.exclude) || rule.domains.some(x => !x.exclude && matches(x)));
}

export function compileDomains(values) {
    assert(Array.isArray(values) && values.length <= 1024, 'invalid domains');
    return values.map(domainToken);
}
