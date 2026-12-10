import {safePattern, patternMatches} from './selectors.js';
import {publicSuffixData} from './public-suffix-data.js';

const own = Object.hasOwn, getOwn = Object.getOwnPropertyDescriptor, define = Object.defineProperty;
const apply = Reflect.apply, functionSource = Function.prototype.toString, suffixes = new Set(publicSuffixData);
function require(value, message) { if (!value) throw new Error(message); }

/** A finite anchored HTTP regex dialect. No lookarounds, backreferences or nested repetitions. */
export function compilePopupPattern(value, matchCase = false) {
    require(typeof value === 'string' && value.length <= 512 && value.startsWith('/^https?:\\/\\/') && value.endsWith('/'), 'unsupported popup URL mask');
    let source = value.slice(1,-1);
    // The public list uses (\d){1,3}. A bounded repetition of one atom has
    // identical matching semantics without a capturing group. Captures are unused.
    source = source.replace(/\((\\d)\)\{([1-8]),([1-8])\}/g, (_, atom, low, high) => {
        require(Number(low) <= Number(high), 'invalid popup repetition');
        return atom + '{' + low + ',' + high + '}';
    });
    // Small, independently validated dialect: fixed HTTP prefix, literal atoms,
    // finite literal alternatives, at most one wildcard, and at most three
    // digit repeats separated by non-digits. Adjacent quantified atoms cannot
    // introduce combinatorial backtracking on a remote URL.
    let cursor = '^https?:\\/\\/'.length, stars = 0, repeats = 0, pipes = 0;
    while (cursor < source.length) {
        const tail = source.slice(cursor);
        if (tail.startsWith('.*')) { require(++stars <= 1,'popup wildcard limit'); cursor += 2; continue; }
        const repeat = /^\\d\{([1-3]),([1-3])\}/.exec(tail);
        if (repeat) {
            require(Number(repeat[1]) <= Number(repeat[2]) && ++repeats <= 3,'popup repetition limit');
            cursor += repeat[0].length;
            const after = source.slice(cursor);
            require(!after || after.startsWith('\\.') || after.startsWith('\\/') || after.startsWith('.*') || after === '$','adjacent popup repetition');
            continue;
        }
        if (tail.startsWith('(')) {
            const end = tail.indexOf(')'), choices = tail.slice(1,end).split('|');
            require(end > 0 && choices.length >= 2 && choices.every(x => /^[a-z0-9_-]{1,64}$/i.test(x)) &&
                (pipes += choices.length - 1) <= 8,'unsupported popup alternatives');
            cursor += end + 1; continue;
        }
        if (tail.startsWith('\\')) { require(tail.length >= 2 && './?=&:#@!-'.includes(tail[1]),'unsupported popup escape'); cursor += 2; continue; }
        if (tail === '$') { cursor++; continue; }
        require(/^[a-z0-9_:/=&%#,@!~-]$/i.test(tail[0]),'unsupported popup regex atom'); cursor++;
    }
    return safePattern('/' + source + '/' + (matchCase ? '' : 'i'));
}

export function compilePopupAction(value) {
    require(value && typeof value === 'object' && !Array.isArray(value) &&
        ['id','pattern','thirdParty','matchCase'].every(key => own(value,key)) &&
        Object.keys(value).every(key => ['id','pattern','thirdParty','matchCase'].includes(key)), 'unsupported popup fields');
    require(value.id === 'prevent-window-open' && typeof value.thirdParty === 'boolean' && typeof value.matchCase === 'boolean', 'invalid popup condition');
    return {id:value.id, pattern:compilePopupPattern(value.pattern,value.matchCase), thirdParty:value.thirdParty};
}

function site(host) {
    if (host.startsWith('[') || /^(?:\d+\.){3}\d+$/.test(host)) return host;
    const labels = host.toLowerCase().replace(/\.$/,'').split('.'); let length = 1;
    for (let at = 0; at < labels.length; at++) {
        const tail = labels.slice(at).join('.');
        if (suffixes.has('!' + tail)) { length = labels.length - at - 1; break; }
        if (suffixes.has(tail)) length = Math.max(length,labels.length - at);
        if (at > 0 && suffixes.has('*.' + tail)) length = Math.max(length,labels.length - at + 1);
    }
    return labels.slice(-Math.min(labels.length,length + 1)).join('.');
}

/** Only window.open's default/blank target is covered; links/forms are not intercepted. */
export function installPopupHooks(view, actions, diagnostics, options = {}) {
    diagnostics.blockedWindowOpen = 0; diagnostics.popupLimitReached = false;
    const selected = actions.filter(action => action.id === 'prevent-window-open');
    let active = true, wrapper, previous;
    if (selected.length) try {
        require(selected.length <= 128, 'popup action limit');
        previous = getOwn(view,'open');
        require(previous && !previous.get && !previous.set && previous.configurable && typeof previous.value === 'function', 'unmodifiable window.open');
        const original = previous.value, URLType = getOwn(view,'URL')?.value;
        require(typeof URLType === 'function','URL API unavailable');
        // A page-owned callable keeps its original arguments and conversion policy.
        // Bound functions and proxies have an anonymous native-code representation;
        // only the browser's named open implementation uses this conversion path.
        const nativeOpen = /^function\s+open\(\)\s*\{\s*\[native code\]\s*\}$/.test(apply(functionSource,original,[]));
        wrapper = new Proxy(original,{apply(target,receiver,args) {
            if (!active || receiver !== undefined && receiver !== null && receiver !== view) return apply(target,receiver,args);
            if (nativeOpen) {
                // Web IDL converts in argument order, with the string hint, before
                // opening a navigable. Template substitution also rejects Symbols.
                // Do not catch page exceptions or skip features after a URL match.
                args = args.slice();
                args[0] = args[0] === undefined ? '' : `${args[0]}`;
                args[1] = args[1] === undefined ? '_blank' : `${args[1]}`;
                args[2] = args[2] === undefined || args[2] === null ? '' : `${args[2]}`;
            }
            // Conversion can reenter, disconnect the hook, or change the base URL.
            // URL performs the same scalar-value normalization as open's USVString.
            if (!active || typeof args[0] !== 'string' || args[0].length > 4096 ||
                args[1] !== undefined && (typeof args[1] !== 'string' || !['','_blank'].includes(args[1].toLowerCase())) ||
                args[2] !== undefined && typeof args[2] !== 'string') return apply(target,receiver,args);
            let blocked = false;
            try {
                const url = new URLType(args[0],view.document.baseURI);
                if (['http:','https:'].includes(url.protocol)) {
                    url.hash = '';
                    const source = new URLType(view.location.href);
                    const thirdParty = site(source.hostname) !== site(url.hostname);
                    blocked = url.href.length <= 4096 && selected.some(action => (!action.thirdParty || thirdParty) && patternMatches(action.pattern,url.href));
                }
            } catch { /* Uninspectable calls keep the native conversion/error path. */ }
            // The carrier remains installed while exempt so the first call after
            // a same-document navigation can regain protection. Conversion above
            // may itself change the URL, reenter, or disconnect this hook.
            if (blocked) try {
                const isDocumentExempt = options.isDocumentExempt;
                if (typeof isDocumentExempt === 'function' && apply(isDocumentExempt,options,[]) === true) blocked = false;
            } catch { /* Unavailable context grants no exception. */ }
            if (!active || !blocked) return apply(target,receiver,args);
            diagnostics.blockedWindowOpen++; return null;
        }});
        define(view,'open',{...previous,value:wrapper}); diagnostics.installed += selected.length;
    } catch { diagnostics.installationErrors++; diagnostics.popupLimitReached = selected.length > 128; }
    return {disconnect() {
        if (!active) return; active = false;
        if (wrapper && getOwn(view,'open')?.value === wrapper) {
            try { define(view,'open',previous); } catch { diagnostics.installationErrors++; }
        }
    }};
}
