import {compileFrameExceptionPolicy, captureFrameExceptionContext, evaluateFrameExceptionPolicy, evaluateFrameDocumentPolicy, framePolicySuppresses} from './frame-exception-policy.js';
import {compileSelector, select, safePattern, patternMatches, stylesheetPropertySignature} from './selectors.js';
import {interventionIDs, applyIntervention} from './interventions.js';
import {domainToken, matchRuleDomain, normalizeHostname} from './domains.js';
import {compileGenericException, genericDocumentURL, matchesGenericException} from './generic-exceptions.js';
import {parseScriptletArguments} from './scriptlet-arguments.js';
import {parseCosmeticException, evaluateCosmeticException, cosmeticRuleSuppressed} from './cosmetic-exceptions.js';
export {matchRuleDomain} from './domains.js';

const styleNames = new Set(['display','visibility','opacity','color','background-color','overflow','overflow-x','overflow-y','position','z-index','height','min-height','max-height','width','min-width','max-width','margin','margin-top','margin-bottom','margin-left','margin-right','padding','padding-top','padding-bottom','padding-left','padding-right','pointer-events','transform']);
const attributeAllowed = name => /^(?:data-[\w.-]+|aria-[\w.-]+|title|role|hidden|inert|controls|muted|disabled)$/.test(name);
const documentActions = new Set(['storageSet','storageRemove','cookieSet','cookieRemove']);
const compiledPackets = new WeakSet();
function finishCompilation(value) {
    function freeze(item) { if (item && typeof item === 'object' && !Object.isFrozen(item)) { for (const child of Object.values(item)) freeze(child); Object.freeze(item); } }
    freeze(value); compiledPackets.add(value); return value;
}
function onlyKeys(value, keys) { assert(Object.keys(value).every(key => keys.includes(key)), 'unsupported field'); }
const actionFields = {
    remove: ['type'], hide: ['type'], click: ['type'], htmlFilter: ['type'],
    style: ['type','properties'], removeClass: ['type','names'], removeAttribute: ['type','names'],
    setAttribute: ['type','name','value'], replaceText: ['type','search','replacement'],
    storageSet: ['type','area','key','value','path'], storageRemove: ['type','area','key','path'],
    cookieSet: ['type','key','value','path','reload'], cookieRemove: ['type','name'],
    intervention: ['type','id']
};
const MAX_RULES = 20000, MAX_SOURCE = 10 * 1024 * 1024, MAX_EFFECTS = 10000;
function assert(condition, message) { if (!condition) throw new Error(message); }
function string(value, maximum = 1024) { assert(typeof value === 'string' && value.length <= maximum, 'invalid string'); return value; }
function cookieValue(raw) {
    let value = string(raw);
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1,-1);
    const constants = new Set(['accept','reject','accepted','rejected','notaccepted','allow','disallow','deny','allowed','denied','approved','disapproved','checked','unchecked','dismiss','dismissed','enable','disable','enabled','disabled','essential','nonessential','forbidden','forever','hide','hidden','necessary','required','ok','on','off','true','t','false','f','yes','y','no','n','all','none','functional','granted','done','decline','declined','closed','next','mandatory','disagree','agree']);
    assert(constants.has(value.toLowerCase()) || (/^-?\d+$/.test(value) && Number(value) >= -32767 && Number(value) <= 32767), 'unsupported cookie value');
    return value;
}
function validateAction(input) {
    assert(input && typeof input === 'object' && !Array.isArray(input), 'invalid action');
    const type = string(input.type, 32), action = {type};
    assert(Object.hasOwn(actionFields, type), 'unsupported action'); onlyKeys(input, actionFields[type]);
    if (['remove','hide','click','htmlFilter'].includes(type)) return action;
    if (type === 'style') {
        assert(input.properties && typeof input.properties === 'object' && !Array.isArray(input.properties), 'invalid style');
        action.properties = {};
        const entries = Object.entries(input.properties); assert(entries.length > 0 && entries.length <= 24, 'invalid style count');
        for (const [name, raw] of entries) {
            const value = string(raw, 256).replace(/\s*!important\s*$/i, '').trim();
            assert(styleNames.has(name) && value && !/url\s*\(|expression\s*\(|@|[{};]/i.test(value), 'unsafe style');
            action.properties[name] = value;
        }
    } else if (type === 'removeClass' || type === 'removeAttribute') {
        assert(Array.isArray(input.names) && input.names.length > 0 && input.names.length <= 16, 'invalid names');
        action.names = input.names.map(name => { string(name, 128); assert(type === 'removeClass' ? /^[^\s]+$/.test(name) : attributeAllowed(name), 'unsafe attribute/class'); return name; });
    } else if (type === 'setAttribute') {
        action.name = string(input.name, 128); assert(attributeAllowed(action.name), 'unsafe attribute'); action.value = string(input.value);
    } else if (type === 'replaceText') {
        action.pattern = safePattern(string(input.search, 512)); assert(action.pattern.kind !== 'literal' || action.pattern.value.length > 0, 'empty text search');
        action.replacement = string(input.replacement);
    } else if (type === 'storageSet' || type === 'storageRemove') {
        assert(['local','session','cookie'].includes(input.area), 'invalid storage area');
        action.area = input.area; action.key = string(input.key, 128); assert(action.key.length > 0, 'empty storage key');
        if (type === 'storageSet') action.value = string(input.value);
        if (input.area === 'cookie') {
            assert(/^[a-zA-Z0-9_.-]+$/.test(action.key), 'unsupported cookie name');
            action.path = input.path ?? '/'; assert(typeof action.path === 'string' && action.path.startsWith('/') && !/[;\r\n]/.test(action.path) && action.path.length <= 256, 'invalid cookie path');
        }
    } else if (type === 'cookieSet') {
        action.key = string(input.key,128); assert(/^[a-zA-Z0-9_.-]+$/.test(action.key),'unsupported cookie name');
        action.value = cookieValue(input.value); action.path = input.path === undefined || input.path === '' ? '/' : string(input.path,4);
        assert(action.path === '/' || action.path === 'none','unsupported cookie path');
        assert(input.reload === undefined || typeof input.reload === 'boolean','invalid cookie reload'); action.reload = input.reload === true;
    } else if (type === 'cookieRemove') {
        action.name = string(input.name,128); assert(action.name.length > 0,'empty cookie pattern');
        action.pattern = action.name.startsWith('/') ? safePattern(action.name) : {kind:'literal',value:action.name};
    } else if (type === 'intervention') {
        action.id = string(input.id, 64); assert(interventionIDs.has(action.id), 'unknown packaged intervention');
    } else throw new Error('unsupported action');
    return action;
}
function normalizeRule(input, line) {
    assert(input && typeof input === 'object' && !Array.isArray(input), 'invalid rule');
    onlyKeys(input, ['id','domains','selector','actions']);
    assert(Array.isArray(input.domains) && input.domains.length <= 1024, 'invalid domains');
    assert(Array.isArray(input.actions) && input.actions.length > 0 && input.actions.length <= 16, 'invalid actions');
    const actions = input.actions.map(validateAction);
    const selector = input.selector == null ? null : compileSelector(input.selector);
    assert(selector || actions.every(x => documentActions.has(x.type)), 'action needs selector');
    return {id: input.id == null ? 'line-' + line : string(input.id, 128), domains: input.domains.filter(x => x !== '*').map(domainToken), selector, actions};
}
function publicRule(text, line) {
    const storage = /^([^#]+)#%#\/\/scriptlet\((.*)\)$/.exec(text);
    if (storage) {
        const args = parseScriptletArguments(storage[2]);
        const domains = storage[1].split(',').map(domain => domain.trim());
        if (['ubo-cookie-remover','cookie-remover','remove-cookie','ubo-remove-cookie'].includes(args[0])) {
            assert(args.length === 2,'unsupported cookie-remover parameters');
            return normalizeRule({id:'line-'+line,domains,selector:null,actions:[{type:'cookieRemove',name:args[1]}]},line);
        }
        if (['ubo-set-cookie','set-cookie'].includes(args[0])) {
            assert([3,4,6].includes(args.length),'unsupported set-cookie parameters');
            assert(args.length !== 6 || (args[4] === 'reload' && args[5] === '1'),'unsupported cookie token');
            return normalizeRule({id:'line-'+line,domains,selector:null,actions:[{type:'cookieSet',key:args[1],value:args[2],path:args[3] || '/',reload:args.length === 6}]},line);
        }
        const names = new Set(['ubo-set-local-storage-item','set-local-storage-item','ubo-set-session-storage-item','set-session-storage-item']);
        assert(args.length === 3 && args.every(value => typeof value === 'string') && names.has(args[0]), 'unsupported storage scriptlet');
        let key = args[1], value = args[2];
        if (key.startsWith('"') && key.endsWith('"')) key = key.slice(1, -1);
        const values = new Set(['','undefined','null','false','true','on','off','yes','no','accept','reject','accepted','rejected','allowed','denied','{}','[]',"''",'""','$remove$']);
        const integer = /^-?(?:0|[1-9]\d*)$/.test(value) && Number(value) >= -32767 && Number(value) <= 32767;
        assert(values.has(value) || integer, 'unsupported storage value');
        if (value === "''" || value === '""') value = '';
        const area = args[0].includes('session') ? 'session' : 'local';
        const action = value === '$remove$' ? {type: 'storageRemove', area, key} : {type: 'storageSet', area, key, value};
        return normalizeRule({id: 'line-' + line, domains, selector: null, actions: [action]}, line);
    }
    const elementHidingException = parseCosmeticException(text);
    if (elementHidingException) {
        assert(elementHidingException.wholeRecordSupported, 'incomplete document/network or initiator-context exception');
        return {elementHidingException};
    }
    const exception = compileGenericException(text);
    if (exception) return {exception};
    let marker = ['#@?#','#@#','#?#','#$#','##'].find(x => text.includes(x));
    assert(marker, 'unsupported network or scriptlet syntax');
    const at = text.indexOf(marker), domains = text.slice(0, at).split(',').filter(Boolean), body = text.slice(at + marker.length);
    if (marker.startsWith('#@')) return {cosmeticException: {domains: domains.map(domainToken), source: body}};
    let selector = body, actions = [{type: 'hide'}];
    if (marker === '#$#') {
        const match = /^([\s\S]+?)\s*\{([^{}]+)\}\s*$/.exec(body); assert(match, 'invalid style rule'); selector = match[1].trim();
        const properties = {};
        for (const declaration of match[2].split(';').filter(x => x.trim())) {
            const colon = declaration.indexOf(':'); assert(colon > 0, 'invalid declaration');
            properties[declaration.slice(0, colon).trim()] = declaration.slice(colon + 1).trim();
        }
        actions = [{type: 'style', properties}];
    } else if (selector.startsWith('^')) { selector = selector.slice(1); actions = [{type: 'htmlFilter'}]; }
    else if (selector.endsWith(':remove()')) { selector = selector.slice(0, -9); actions = [{type: 'remove'}]; }
    const result = normalizeRule({id: 'line-' + line, domains, selector, actions}, line);
    result.sourceSelector = body; return result;
}
export function compileEnhancedRules(text) {
    const result = {schemaVersion: 1, rules: [], exceptions: [], cosmeticExceptions: [], elementHidingExceptions: [], unsupported: []};
    if (typeof text !== 'string' || text.length > MAX_SOURCE) { result.unsupported.push({line: 0, reason: 'source limit/type'}); return finishCompilation(result); }
    let entries;
    if (text.trimStart().startsWith('{')) {
        try {
            const data = JSON.parse(text); onlyKeys(data, ['schemaVersion','rules']); assert(data.schemaVersion === 1 && Array.isArray(data.rules), 'unsupported rule schema');
            assert(data.rules.length <= MAX_RULES, 'rule count limit'); entries = data.rules.map((value, i) => [i + 1, value]);
        } catch (error) { result.unsupported.push({line: 0, reason: error.message}); return finishCompilation(result); }
    } else {
        // A whole bracketed line is list metadata; an IPv6 domain can also begin a rule.
        entries = text.split(/\r?\n/).map((value, i) => [i + 1, value.trim()]).filter(([, value]) => value && !value.startsWith('!') && !/^\[[^\]]*\]$/.test(value));
    }
    for (const [line, value] of entries) {
        if (result.rules.length + result.exceptions.length + result.cosmeticExceptions.length + result.elementHidingExceptions.length >= MAX_RULES) { result.unsupported.push({line, reason: 'rule count limit'}); break; }
        try {
            const parsed = typeof value === 'string' ? publicRule(value, line) : normalizeRule(value, line);
            if (parsed.exception) result.exceptions.push(parsed.exception);
            else if (parsed.cosmeticException) result.cosmeticExceptions.push(parsed.cosmeticException);
            else if (parsed.elementHidingException) result.elementHidingExceptions.push(parsed.elementHidingException);
            else result.rules.push(parsed);
        } catch (error) { result.unsupported.push({line, reason: error.message}); }
    }
    if (typeof text === 'string' && !text.trimStart().startsWith('{')) {
        try { result.framePolicy = compileFrameExceptionPolicy(text); } catch { result.framePolicyUnavailable = true; }
    }
    return finishCompilation(result);
}
function equal(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
export function applyEnhancedRules(document, compiled, options = {}) {
    assert(compiledPackets.has(compiled), 'compile rules before applying');
    const framePolicy = options.framePolicy ?? compiled.framePolicy;
    const diagnostics = {scans: 0, changes: 0, clicks: 0, blockedStorage: 0, invalidSelectors: 0, actionErrors: 0, contestedWrites: 0, limitReached: false};
    let host;
    try { host = normalizeHostname(options.hostname ?? document.location.hostname); } catch { return {diagnostics, disconnect() {}}; }
    const applicable = compiled.rules.filter(rule => matchRuleDomain(rule, host) &&
        !compiled.cosmeticExceptions.some(x => x.source === rule.sourceSelector && matchRuleDomain(x, host)));
    const cosmetic = rule => rule.selector && rule.actions.every(action => ['hide','style','remove'].includes(action.type));
    const genericCosmetic = rule => cosmetic(rule) && !rule.domains.some(x => !x.exclude);
    let documentExempt = false, documentActionsRefresh = false;
    const hasDocumentPolicy = framePolicy?.records.some(record => record.family === 'document');
    const tracksFrameAncestry = framePolicy?.records.some(record => record.family === 'document' || record.family === 'elemhide');
    function documentActionSuppressed() {
        if (!hasDocumentPolicy) return false;
        const budget = {remaining:200000,limited:false};
        const decision = evaluateFrameDocumentPolicy(framePolicy,captureFrameExceptionContext(document),budget);
        if (budget.limited) diagnostics.limitReached = true;
        return framePolicySuppresses(decision,'documentActions');
    }
    function chooseRules(url) {
        const budget = {remaining:200000,limited:false};
        const frameDecision = framePolicy ? evaluateFrameExceptionPolicy(framePolicy,captureFrameExceptionContext(document),budget) : null;
        documentExempt = framePolicySuppresses(frameDecision,'domActions');
        if (documentExempt) return [];
        const generic = !framePolicy && compiled.exceptions.some(rule => matchesGenericException(rule,url,budget));
        let frameType;
        try { frameType = document.defaultView === document.defaultView.top ? 'top' : 'subframe'; } catch {}
        const decisions = framePolicy ? [] : compiled.elementHidingExceptions.map(packet => evaluateCosmeticException(packet,{url:url?.text,frameType},budget));
        if (budget.limited) diagnostics.limitReached = true;
        return applicable.filter(rule => !(cosmetic(rule) && framePolicySuppresses(frameDecision,'cosmetics',genericCosmetic(rule)?'generic':'specific')) && !(generic && genericCosmetic(rule)) && !decisions.some(decision => cosmeticRuleSuppressed(decision,rule)));
    }
    let observedURL = genericDocumentURL(document), rules = chooseRules(observedURL);
    const effects = []; let storageRecords = new WeakMap(); const contentions = new WeakMap(), clicked = new WeakSet(), touchedText = new Set();
    const cookieActions = new Set(); let reloadScheduled = false, cookieWrites = 0;
    let contentionCount = 0;
    let records = new WeakMap(), removed = new WeakMap(), lastTextResults = new WeakMap(), ownMutations = new WeakMap();
    let documentAction = false;
    const styleProbe = document.createElement('span').style, canonicalStyles = new Map();
    let active = true, scheduled = false, observer;
    function record(undo) { if (effects.length >= MAX_EFFECTS) { diagnostics.limitReached = true; return false; } effects.push({undo,documentAction}); return true; }
    function receipt(target, expected) {
        let map = ownMutations.get(target); if (!map) { map = new Map(); ownMutations.set(target, map); }
        const key = expected.type + ':' + (expected.attributeName ?? '');
        let queue = map.get(key); if (!queue) { queue = []; map.set(key, queue); }
        queue.push(expected);
    }
    function mutate(node, key, change) {
        if (key === 'text') receipt(node, {type: 'characterData', oldValue: node.nodeValue});
        else if (node.nodeType === 1) {
            let name;
            if (key.startsWith('style:')) name = 'style';
            else if (key.startsWith('class:')) name = 'class';
            else if (key.startsWith('attribute:')) name = key.slice(10);
            else if (key === 'property:controls') name = 'controls';
            else if (key === 'property:open') name = 'open';
            if (name) {
                if (node.namespaceURI === 'http://www.w3.org/1999/xhtml') name = name.toLowerCase();
                receipt(node, {type: 'attributes', attributeName: name, oldValue: node.getAttribute(name)});
            }
        }
        change();
    }
    function childMutation(parent, added, removed, change) {
        receipt(parent, {type: 'childList', added, removed}); change();
    }
    function consumeOwnRecord(value) {
        const map = ownMutations.get(value.target), key = value.type + ':' + (value.attributeName ?? ''), queue = map?.get(key), expected = queue?.[0];
        if (!expected) return false;
        const sameNodes = (a, b) => a.length === b.length && a.every((node, i) => node === b[i]);
        const match = value.type === 'childList' ? sameNodes(expected.added, value.addedNodes) && sameNodes(expected.removed, value.removedNodes) : expected.oldValue === value.oldValue;
        if (match) { queue.shift(); if (!queue.length) map.delete(key); }
        return match;
    }
    function canonicalValue(key, value) {
        if (!key.startsWith('style:') || !Array.isArray(value)) return value;
        const name = key.slice(6), cacheKey = JSON.stringify([name, value]);
        if (!canonicalStyles.has(cacheKey)) {
            styleProbe.setProperty(name, value[0], value[1]);
            canonicalStyles.set(cacheKey, [styleProbe.getPropertyValue(name), styleProbe.getPropertyPriority(name)]);
            styleProbe.removeProperty(name);
        }
        return canonicalStyles.get(cacheKey);
    }
    function write(node, key, read, set, requested) {
        const value = canonicalValue(key, requested), current = read(); if (equal(current, value)) return;
        if (documentAction && documentActionSuppressed()) return;
        const owner = documentAction ? storageRecords : records;
        let map = owner.get(node); if (!map) { map = new Map(); owner.set(node, map); }
        let entry = map.get(key);
        if (!entry) {
            const contention = contentions.get(node)?.get(key);
            if (contention?.suspended) return;
            if (!contention && contentionCount >= MAX_EFFECTS) { diagnostics.limitReached = true; return; }
            entry = {before: current, last: current, contention: contention ?? {conflicts:0,suspended:false}};
            if (!record(() => { if (equal(read(), entry.last)) set(entry.before); })) return;
            map.set(key, entry);
        } else {
            if (entry.contention.suspended) return;
            if (!equal(current, entry.last)) { entry.before = current; markConflict(); }
        }
        function markConflict() {
            entry.contention.conflicts++;
            let states = contentions.get(node);
            if (!states?.has(key)) {
                if (contentionCount >= MAX_EFFECTS) { entry.contention.suspended = true; diagnostics.limitReached = true; return; }
                if (!states) { states = new Map(); contentions.set(node,states); }
                states.set(key,entry.contention); contentionCount++;
            }
        }
        const suspendIfContested = () => {
            if (entry.contention.suspended) return true;
            if (entry.contention.conflicts < 3) return false;
            entry.contention.suspended = true; diagnostics.contestedWrites++; return true;
        };
        if (suspendIfContested()) return;
        if (documentAction && documentActionSuppressed()) return;
        mutate(node, key, () => set(value));
        entry.last = value; // Ownership is the value we wrote, never a synchronous page overwrite.
        if (!equal(read(), value)) markConflict();
        diagnostics.changes++; suspendIfContested();
    }
    function remove(node) {
        if (!node.parentNode || node === document.documentElement || node === document.body) return;
        let entry = removed.get(node);
        if (!entry) {
            entry = {anchor: null};
            if (!record(() => { if (entry.anchor?.isConnected) { if (!node.isConnected) entry.anchor.replaceWith(node); else entry.anchor.remove(); } })) return;
            removed.set(node, entry);
        }
        if (entry.anchor?.parentNode) { const old = entry.anchor; childMutation(old.parentNode, [], [old], () => old.remove()); }
        entry.anchor = document.createComment('quietbrowse');
        childMutation(node.parentNode, [entry.anchor], [node], () => node.replaceWith(entry.anchor)); diagnostics.changes++;
    }
    function cookieRead(action) {
        const prefix = encodeURIComponent(action.key) + '=';
        const found = document.cookie.split(';').map(x => x.trim()).find(x => x.startsWith(prefix));
        if (found == null) return null;
        try { return decodeURIComponent(found.slice(prefix.length)); } catch { return found.slice(prefix.length); }
    }
    function cookieWrite(action, value) {
        document.cookie = encodeURIComponent(action.key) + '=' + (value == null ? '' : encodeURIComponent(value)) + '; Path=' + action.path + '; SameSite=Lax' + (document.location.protocol === 'https:' ? '; Secure' : '') + (value == null ? '; Max-Age=0' : '');
    }
    function cookiePairs() {
        const text = document.cookie;
        if (text.length > 32768) { diagnostics.limitReached = true; return null; }
        const parts = text ? text.split(';') : [];
        if (parts.length > 256) { diagnostics.limitReached = true; return null; }
        return parts.map(part => { const at = part.indexOf('='); return at > 0 ? {name:part.slice(0,at).trim(),value:part.slice(at+1)} : null; }).filter(pair => pair?.name);
    }
    function cookieAssignment(text) {
        if (documentActionSuppressed()) return false;
        if (cookieWrites >= 1024) { diagnostics.limitReached = true; return false; }
        cookieWrites++; document.cookie = text; return true;
    }
    function publicCookie(action) {
        if (documentActionSuppressed()) return;
        if (options.storagePolicy?.cookie !== true) { diagnostics.blockedStorage++; return; }
        if (cookieActions.has(action)) return;
        if (cookieActions.size >= 64) { diagnostics.limitReached = true; return; }
        cookieActions.add(action);
        documentAction = true;
        try {
            if (action.type === 'cookieRemove') {
                const actualHost = normalizeHostname(document.location.hostname);
                const domains = new Set(['',actualHost,'.'+actualHost]);
                if (actualHost.startsWith('www.')) { const parent = actualHost.slice(4); domains.add(parent); domains.add('.'+parent); }
                const removeCookies = () => {
                    if (!active) return;
                    try {
                        const pairs = cookiePairs(); if (!pairs) return;
                        const names = [...new Set(pairs.filter(pair => patternMatches(action.pattern,pair.name)).map(pair => pair.name))];
                        if (names.length > 64) { diagnostics.limitReached = true; return; }
                        for (const name of names) {
                            if (name.length > 256 || !/^[!#$%&'*+.^_`|~0-9a-zA-Z-]+$/.test(name)) continue;
                            for (const domain of domains) for (const path of ['', '; Path=/']) {
                                if (!cookieAssignment(name+'=; Max-Age=0'+(domain ? '; Domain='+domain : '')+path)) return;
                            }
                        }
                        if (document.cookie !== pairs.map(pair => pair.name+'='+pair.value).join('; ')) diagnostics.changes++;
                    } catch { diagnostics.actionErrors++; }
                };
                // Original path/domain/expiry metadata is not exposed to page scripts.
                // Do not resurrect deleted cookies as invented host-only session cookies.
                const view = document.defaultView;
                if (!record(() => { view.removeEventListener('beforeunload',removeCookies); view.removeEventListener('load',removeCookies); })) return;
                view.addEventListener('beforeunload',removeCookies);
                if (document.readyState !== 'complete') view.addEventListener('load',removeCookies,{once:true});
                removeCookies(); return;
            }
            const name = encodeURIComponent(action.key), value = encodeURIComponent(action.value);
            const before = cookiePairs(); if (!before) return;
            const matching = before.filter(pair => pair.name === name);
            if (matching.some(pair => pair.value === value)) return;
            const pathname = document.location.pathname;
            const directory = pathname.slice(0,pathname.lastIndexOf('/')) || '/';
            const effectivePath = action.path === 'none' ? directory : '/';
            const secure = /^(?:__Secure-|__Host-)/.test(action.key) ? '; Secure' : '';
            let owned = false;
            if (matching.length === 0 && !record(() => {
                const current = cookiePairs()?.filter(pair => pair.name === name);
                if (owned && current?.length === 1 && current[0].value === value)
                    document.cookie = name+'=; Max-Age=0; Path='+effectivePath+secure;
            })) return;
            if (!cookieAssignment(name+'='+value+(action.path === 'none' ? '' : '; Path=/')+secure)) return;
            const after = cookiePairs();
            if (!after?.some(pair => pair.name === name && pair.value === value)) return;
            owned = matching.length === 0; diagnostics.changes++;
            // Reload requires a permitted per-tab ledger. Keep it until the tab closes:
            // page/server code can reset the cookie on each navigation, so a document-
            // local flag alone cannot prevent a forced reload loop.
            if (action.reload && !reloadScheduled && options.storagePolicy?.session === true) {
                try {
                    const store = document.defaultView.sessionStorage, key = '__quietbrowse_cookie_reload_v1:'+name;
                    if (store.getItem(key) !== null) return;
                    if (documentActionSuppressed()) return;
                    store.setItem(key,'1');
                    if (store.getItem(key) !== '1') return;
                    if (documentActionSuppressed()) return;
                    reloadScheduled = true; document.defaultView.location.reload();
                } catch { diagnostics.actionErrors++; }
            }
        } finally { documentAction = false; }
    }
    function storage(action) {
        if (documentActionSuppressed()) return;
        if (options.storagePolicy?.[action.area] !== true) { diagnostics.blockedStorage++; return; }
        documentAction = true;
        try {
        const value = action.type === 'storageRemove' ? null : action.value;
        if (action.area === 'cookie') write(document, 'cookie:' + action.key + ':' + action.path, () => cookieRead(action), v => cookieWrite(action, v), value);
        else {
            const target = action.area === 'local' ? document.defaultView.localStorage : document.defaultView.sessionStorage;
            write(target, action.key, () => target.getItem(action.key), v => { if (v === null) target.removeItem(action.key); else target.setItem(action.key, v); }, value);
        }
        } finally { documentAction = false; }
    }
    function execute(node, action) {
        if (action.type === 'remove' || action.type === 'htmlFilter') remove(node);
        else if (action.type === 'hide' || action.type === 'style') {
            const props = action.type === 'hide' ? {display: 'none'} : action.properties;
            for (const [name, value] of Object.entries(props)) {
                if (!document.defaultView.CSS.supports(name, value)) { diagnostics.actionErrors++; continue; }
                write(node, 'style:' + name, () => [node.style.getPropertyValue(name), node.style.getPropertyPriority(name)],
                    v => { if (v[0]) node.style.setProperty(name, v[0], v[1]); else node.style.removeProperty(name); }, [value, 'important']);
            }
        } else if (action.type === 'removeClass') {
            for (const name of action.names) write(node, 'class:' + name, () => node.classList.contains(name), value => node.classList.toggle(name, value), false);
        } else if (action.type === 'removeAttribute' || action.type === 'setAttribute') {
            for (const name of action.type === 'removeAttribute' ? action.names : [action.name]) write(node, 'attribute:' + name, () => node.getAttribute(name),
                value => { if (value === null) node.removeAttribute(name); else node.setAttribute(name, value); }, action.type === 'removeAttribute' ? null : action.value);
        } else if (action.type === 'replaceText') {
            const walker = document.createTreeWalker(node, document.defaultView.NodeFilter.SHOW_TEXT); let text, count = 0;
            while ((text = walker.nextNode()) && count++ < 1000) {
                if (text.parentElement?.closest('script,style,noscript,textarea')) continue;
                const current = text.nodeValue;
                if (!touchedText.has(text) && lastTextResults.has(text) && lastTextResults.get(text) === current) continue;
                touchedText.add(text);
                if (current.length > 32768 || !patternMatches(action.pattern, current)) continue;
                const next = action.pattern.kind === 'literal' ? current.split(action.pattern.value).join(action.replacement) : current.replace(new RegExp(action.pattern.source, action.pattern.flags + 'g'), () => action.replacement);
                const target = text;
                write(target, 'text', () => target.nodeValue, value => { target.nodeValue = value; }, next);
            }
        } else if (action.type === 'click') {
            if (clicked.has(node) || diagnostics.clicks >= 32 || !node.matches('button,[role="button"],input[type="button"],input[type="checkbox"]') || (node.closest('form') && node.type === 'submit')) return;
            if (documentActionSuppressed()) return;
            clicked.add(node); diagnostics.clicks++; node.click();
        } else if (action.type === 'intervention') applyIntervention(action.id, node, write);
    }
    function observe() { if (active) observer.observe(document, {subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true}); }
    function resetCosmeticEffects(includeDocument = false) {
        observer.disconnect();
        // Document action ownership and once-click state survive cosmetic reconciliation.
        const persistent = includeDocument ? [] : effects.filter(effect => effect.documentAction);
        for (let i = effects.length-1; i >= 0; i--) if (includeDocument || !effects[i].documentAction) {
            try { effects[i].undo(); } catch { diagnostics.actionErrors++; }
        }
        effects.length = 0; effects.push(...persistent);
        if (includeDocument) { storageRecords = new WeakMap(); cookieActions.clear(); }
        records = new WeakMap(); removed = new WeakMap(); lastTextResults = new WeakMap(); ownMutations = new WeakMap(); touchedText.clear();
        observe();
    }
    let observedStyles;
    function updateContext() {
        let changed = false;
        const next = genericDocumentURL(document);
        const previousDocumentExempt = documentExempt;
        if (next?.text !== observedURL?.text || tracksFrameAncestry) {
            observedURL = next;
            const chosen = chooseRules(next);
            if (chosen.length !== rules.length || chosen.some((rule,index) => rule !== rules[index])) {
                rules = chosen; changed = true;
            }
        }
        if (propertySensitive) {
            const budget = {remaining:20000,limited:false};
            const signature = stylesheetPropertySignature(document,budget);
            if (budget.limited || signature === null) diagnostics.limitReached = true;
            // Null is unavailable CSS, distinct from an empty successful scan. A transition
            // to unavailable must discard old effects; repeated unavailable polls do no work.
            if (observedStyles !== undefined && signature !== observedStyles) changed = true;
            observedStyles = signature;
        }
        const documentTransition = previousDocumentExempt !== documentExempt;
        if (documentTransition && !documentExempt) documentActionsRefresh = true;
        if (changed || documentTransition) resetCosmeticEffects(documentTransition);
        return changed;
    }
    function scan(cosmeticOnly = false) {
        scheduled = false; if (!active) return; diagnostics.scans++;
        cosmeticOnly = (updateContext() || cosmeticOnly) && !documentActionsRefresh;
        documentActionsRefresh = false;
        const budget = {remaining: 20000, limited: false};
        try {
            for (const rule of rules) {
                let nodes;
                try { nodes = rule.selector ? select(rule.selector, document, budget) : []; }
                catch { diagnostics.invalidSelectors++; continue; }
                for (const action of rule.actions) {
                    try {
                        if (documentActions.has(action.type)) { if (!cosmeticOnly) {
                            if (action.type === 'cookieSet' || action.type === 'cookieRemove') publicCookie(action);
                            else storage(action);
                        } }
                        else for (const node of nodes) execute(node, action);
                    } catch { diagnostics.actionErrors++; }
                }
                if (budget.limited) { diagnostics.limitReached = true; break; }
            }
        } finally {
            for (const node of touchedText) lastTextResults.set(node, node.nodeValue);
            touchedText.clear();
        }
    }
    observer = new document.defaultView.MutationObserver(changes => {
        let external = false;
        for (const change of changes) if (!consumeOwnRecord(change)) external = true;
        if (external && !scheduled && active) { scheduled = true; queueMicrotask(scan); }
    });
    const view = document.defaultView;
    const hasProperties = selector => selector?.some(steps => steps.some(step => step.type === 'properties' || hasProperties(step.selector)));
    const propertySensitive = applicable.some(rule => hasProperties(rule.selector));
    function onStylesheetLoad(event) {
        if (propertySensitive && event.target?.localName === 'link' && event.target.relList?.contains('stylesheet') && active && !scheduled) {
            scheduled = true; queueMicrotask(() => scan(true));
        }
    }
    function onContextChange() {
        if (!active || scheduled) return;
        // Stable effective CSS and same-classification routes perform no rule scan.
        if (updateContext()) { scheduled = true; queueMicrotask(() => scan(true)); }
    }
    const tracksLocation = Boolean(tracksFrameAncestry || framePolicy?.dynamic && applicable.some(genericCosmetic)) || (compiled.exceptions.some(rule => rule.dynamic) && applicable.some(genericCosmetic)) ||
        (compiled.elementHidingExceptions.some(rule => rule.dynamic) && applicable.some(rule => rule.selector && rule.actions.every(action => ['hide','style','remove'].includes(action.type))));
    const contextTimer = tracksLocation || propertySensitive ? view.setInterval(onContextChange,500) : null;
    if (tracksLocation) view.addEventListener('popstate',onContextChange);
    if (propertySensitive) document.addEventListener('load',onStylesheetLoad,true);
    observe(); scan();
    return {diagnostics, disconnect() {
        if (!active) return; active = false; observer.disconnect();
        if (contextTimer !== null) view.clearInterval(contextTimer);
        view.removeEventListener('popstate',onContextChange);
        document.removeEventListener('load',onStylesheetLoad,true);
        for (const effect of effects.reverse()) { try { effect.undo(); } catch { diagnostics.actionErrors++; } }
        effects.length = 0;
    }};
}
