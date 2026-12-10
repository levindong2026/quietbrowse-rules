import {captureMainFrameExceptionContext, evaluateFrameDocumentPolicy, framePolicySuppresses} from './frame-exception-policy.js';
import {compileDomains, matchRuleDomain} from './domains.js';
import {safePattern, patternMatches} from './selectors.js';
import {exactKeys} from './configuration.js';
import {compileConstantAction, installPropertyConstants} from './property-constants.js';
import {compileRequestHook, installRequestHooks} from './page-request-hooks.js';
import {compileScriptGuard, installScriptGuards} from './page-script-guards.js';
import {compileNodeTextRemoval, installNodeTextRemovals} from './page-node-text.js';
import {compileJSONEdit, installJSONEdits} from './page-json-edit.js';
import {compilePopupAction, installPopupHooks} from './page-popup.js';

const getOwn = Object.getOwnPropertyDescriptor, getPrototype = Object.getPrototypeOf;
const define = Object.defineProperty, hasOwn = Object.hasOwn, apply = Reflect.apply;
const packetJSON = JSON, parsePacket = JSON.parse, ProxyType = Proxy;
const packets = new WeakSet();
const properties = new Set(['url','method','mode','credentials','destination']);
function assert(value, message) { if (!value) throw new Error(message); }
function keys(value, required, optional = []) {
    assert(value && typeof value === 'object' && !Array.isArray(value), 'invalid object');
    assert(required.every(key => hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key)), 'unsupported field');
}
function text(value, max) { assert(typeof value === 'string' && value.length > 0 && value.length <= max, 'invalid string'); return value; }
function intervention(value) {
    if (value?.id === 'prevent-window-open') return compilePopupAction(value);
    if (value?.id === 'set-constant') return compileConstantAction(value);
    if (['prevent-xhr','prevent-addEventListener'].includes(value?.id)) return compileRequestHook(value);
    if (['abort-current-script','abort-on-stack'].includes(value?.id)) return compileScriptGuard(value);
    if (value?.id === 'remove-node-text') return compileNodeTextRemoval(value);
    if (value?.id === 'json-edit') return compileJSONEdit(value);
    keys(value, ['id','conditions','responseBody']);
    assert(value.id === 'prevent-fetch', 'unsupported intervention');
    assert(['empty','object','array'].includes(value.responseBody), 'unsupported response');
    assert(Array.isArray(value.conditions) && value.conditions.length > 0 && value.conditions.length <= 8, 'invalid conditions');
    const conditions = value.conditions.map(input => {
        keys(input, ['property','pattern'], ['negated','regex']);
        assert(properties.has(input.property), 'unsupported request property');
        assert(input.negated === undefined || typeof input.negated === 'boolean', 'invalid negation');
        assert(input.regex === undefined || typeof input.regex === 'boolean', 'invalid pattern mode');
        const source = text(input.pattern, 512);
        const pattern = input.regex === true ? safePattern(source) : {kind: 'literal', value: source};
        assert(input.regex !== true || pattern.kind === 'regex', 'invalid regular expression');
        return {property: input.property, pattern, negated: input.negated ?? false};
    });
    return {id: value.id, responseBody: value.responseBody, conditions};
}
export function compilePageInterventions(source) {
    const result = {schemaVersion: 1, rules: [], unsupported: []};
    try {
        assert(typeof source === 'string' && source.length <= 10 * 1024 * 1024, 'invalid source');
        const packet = apply(parsePacket, packetJSON, [source]); assert(exactKeys(packet, ['schemaVersion','rules']) && packet.schemaVersion === 1, 'unsupported schema');
        assert(Array.isArray(packet.rules) && packet.rules.length <= 10000, 'rule count limit');
        for (const [index, value] of packet.rules.entries()) {
            try {
                keys(value, ['id','domains','interventions']);
                assert(Array.isArray(value.interventions) && value.interventions.length > 0 && value.interventions.length <= 16, 'invalid interventions');
                result.rules.push({id: text(value.id, 128), domains: compileDomains(value.domains), interventions: value.interventions.map(intervention)});
            } catch (error) { result.unsupported.push({line: index + 1, reason: error.message}); }
        }
    } catch (error) { result.unsupported.push({line: 0, reason: error.message}); }
    function freeze(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } }
    freeze(result); packets.add(result); return result;
}

/** Page-world API hooks. No source text is evaluated, and no request information is logged or persisted. */
function installPageActions(view, compiled, options = {}) {
    assert(packets.has(compiled), 'unvalidated page rules');
    const fetchAbortSemantics = options.fetchAbortSemantics ?? 'signal-reason';
    assert(['signal-reason','webkit-fetch-abort-error-v1'].includes(fetchAbortSemantics), 'unsupported fetch abort semantics');
    const diagnostics = {installed: 0, blockedFetch: 0, installationErrors: 0, uninspectableRequests: 0, unsupported: compiled.unsupported.length};
    const allActions = compiled.rules.filter(rule => matchRuleDomain(rule, options.hostname ?? view.location.hostname)).flatMap(rule => rule.interventions);
    const actions = allActions.filter(action => action.id === 'prevent-fetch');
    const descriptor = getOwn(view, 'fetch'), original = descriptor?.value;
    let RequestType, ResponseType, requestGetters, urlGetter, clone, DOMExceptionType;
    let active = true, patched = false, wrapper;
    function documentExempt() { try { return options.isDocumentExempt?.() === true; } catch { return false; } }
    function decorate(response, url) {
        define(response, 'url', {configurable: true, value: url});
        define(response, 'type', {configurable: true, value: 'basic'});
        define(response, 'clone', {configurable: true, value: function() {
            const copy = apply(clone, this, []);
            return this === response ? decorate(copy, url) : copy;
        }});
        return response;
    }
    function abortReason(signal) { return 'reason' in signal ? signal.reason : new view.DOMException('The operation was aborted.', 'AbortError'); }
    function inFlightAbortReason(signal) {
        // Safari's fixed entry selects its native FetchResponse abort contract.
        // Pre-aborted requests still use their exact page-provided reason.
        return fetchAbortSemantics === 'webkit-fetch-abort-error-v1'
            ? new DOMExceptionType('Fetch is aborted', 'AbortError') : abortReason(signal);
    }
    function conditionMatches(condition, value) {
        return typeof value === 'string' && value.length <= 32768 && patternMatches(condition.pattern, value) !== condition.negated;
    }
    function initData(init, key) {
        let cursor = init;
        for (let depth = 0; cursor != null && depth < 16; depth++, cursor = getPrototype(cursor)) {
            const property = getOwn(cursor, key);
            if (!property) continue;
            // Do not invoke a page getter before forwarding a normal request to its original fetch.
            if (property.get || property.set) throw new Error('request option accessor');
            return property.value;
        }
        if (cursor != null) throw new Error('request option prototype depth');
        return undefined;
    }
    function intercept(receiver, args) {
        // Preserve the original callable's receiver check and conversion order.
        if (!active || receiver !== undefined && receiver !== null && receiver !== view || documentExempt()) return apply(original, receiver, args);
        const [input, init] = args;
        let request, action;
        let inspectable = true;
        try {
            if (init != null && (typeof init !== 'object' || Array.isArray(init))) throw new Error('request options');
            const existing = input instanceof RequestType ? input : null;
            if (!existing && typeof input !== 'string' && !(input instanceof view.URL)) throw new Error('request input');
            const raw = existing ? apply(requestGetters.url, existing, []) : (typeof input === 'string' ? input : apply(urlGetter, input, []));
            const values = {url: new view.URL(raw, view.document.baseURI).href};
            const candidates = actions.filter(candidate => candidate.conditions.every(condition => condition.property !== 'url' || conditionMatches(condition, values.url)));
            const defaults = {method: 'GET', mode: 'cors', credentials: 'same-origin', destination: ''};
            action = candidates.find(candidate => candidate.conditions.every(condition => {
                const name = condition.property;
                if (!hasOwn(values, name)) {
                    const supplied = name === 'destination' ? undefined : initData(init, name);
                    let value = supplied === undefined ? (existing ? apply(requestGetters[name], existing, []) : defaults[name]) : supplied;
                    if (typeof value !== 'string') throw new Error('request option coercion');
                    if (name === 'method' && /^(DELETE|GET|HEAD|OPTIONS|POST|PUT)$/i.test(value)) value = value.toUpperCase();
                    values[name] = value;
                }
                return conditionMatches(condition, values[name]);
            }));
        } catch { inspectable = false; diagnostics.uninspectableRequests++; }
        // Keep original arguments, receiver, returned promise and synchronous errors for normal requests.
        if (!inspectable || !action) return apply(original, receiver, args);
        try {
            // Validate only intercepted calls. Constructing a Request for normal calls can consume their body.
            request = new RequestType(...args);
            // URL subclasses may stringify to a different URL from their
            // branded href. Recheck the converted request before suppressing
            // network I/O, and never repeat URL or BodyInit conversion.
            action = actions.find(candidate => candidate.conditions.every(condition => conditionMatches(condition, apply(requestGetters[condition.property], request, []))));
            if (!action) return apply(original, receiver, [request]);
            if (request.signal.aborted) return Promise.reject(abortReason(request.signal));
        } catch (error) { return Promise.reject(error); }
        return Promise.resolve().then(() => {
            // Request construction can run BodyInit/header conversion code.
            // Forward the converted Request, never repeat raw operand coercion.
            if (!active || documentExempt()) return apply(original, receiver, [request]);
            if (request.signal.aborted) throw inFlightAbortReason(request.signal);
            diagnostics.blockedFetch++;
            if (request.body) void request.body.cancel().catch(() => {});
            const body = action.responseBody === 'object' ? '{}' : action.responseBody === 'array' ? '[]' : '';
            return decorate(new ResponseType(body, {status: 200, headers: {'content-type': action.responseBody === 'empty' ? 'text/plain' : 'application/json'}}), request.url);
        });
    }
    if (actions.length) {
        try {
            assert(typeof original === 'function' && !descriptor?.get && !descriptor?.set, 'unsupported fetch descriptor');
            RequestType = view.Request; ResponseType = view.Response;
            if (fetchAbortSemantics === 'webkit-fetch-abort-error-v1') {
                DOMExceptionType = getOwn(view, 'DOMException')?.value;
                assert(typeof DOMExceptionType === 'function', 'native abort API unavailable');
            }
            assert(typeof RequestType === 'function' && typeof ResponseType === 'function', 'browser request API unavailable');
            requestGetters = Object.fromEntries([...properties].map(name => [name, getOwn(RequestType.prototype, name)?.get]));
            urlGetter = getOwn(view.URL.prototype, 'href')?.get;
            clone = ResponseType.prototype.clone;
            assert(Object.values(requestGetters).every(getter => typeof getter === 'function') && typeof urlGetter === 'function' && typeof clone === 'function', 'browser response API unavailable');
            wrapper = new ProxyType(original, {apply(_target, receiver, args) { return intercept(receiver, args); }});
            define(view, 'fetch', {...(descriptor ?? {configurable: true, enumerable: true, writable: true}), value: wrapper});
            patched = true; diagnostics.installed = actions.length;
        } catch { diagnostics.installationErrors++; }
    }
    const constants = installPropertyConstants(view, allActions.filter(action => action.id === 'set-constant'), diagnostics, options);
    const nodeTexts = installNodeTextRemovals(view, allActions, diagnostics, options);
    const requestHooks = installRequestHooks(view, allActions, diagnostics, options);
    const scriptGuards = installScriptGuards(view, allActions, diagnostics, options);
    const jsonEdits = installJSONEdits(view, allActions, diagnostics, options);
    const popups = installPopupHooks(view, allActions, diagnostics, options);
    return {diagnostics, reconcile() { nodeTexts.reconcile?.(); }, disconnect() {
        if (!active) return; active = false; popups.disconnect(); jsonEdits.disconnect(); scriptGuards.disconnect(); requestHooks.disconnect(); nodeTexts.disconnect(); constants.disconnect();
        if (patched && getOwn(view, 'fetch')?.value === wrapper) {
            if (descriptor) define(view, 'fetch', descriptor); else delete view.fetch;
        }
    }};
}

/** Keep reversible carriers installed across SPA transitions. Each action reads
 * the actual document and readable native top immediately.
 */
export function installPageInterventions(view, compiled, options = {}) {
    if (!options.framePolicy) return installPageActions(view, compiled, options);
    assert(packets.has(compiled), 'unvalidated page rules');
    const isDocumentExempt = () => {
        try {
            const context = captureMainFrameExceptionContext(view.document);
            return framePolicySuppresses(evaluateFrameDocumentPolicy(options.framePolicy, context), 'scriptlets');
        } catch { return false; }
    };
    const handle = installPageActions(view, compiled, {...options, isDocumentExempt});
    define(handle.diagnostics, 'documentExempt', {enumerable: true, get: isDocumentExempt});
    // Polling only reconciles already-owned reversible text effects. Decisions
    // for API calls and property reads are synchronous, independent of this.
    let timer = null, active = true, listening = false;
    const reconcile = () => { if (active) handle.reconcile(); };
    const stop = () => {
        if (!active) return; active = false;
        if (timer !== null) try { view.clearInterval(timer); } catch { handle.diagnostics.installationErrors++; }
        if (listening) try { view.removeEventListener('popstate', reconcile); } catch { handle.diagnostics.installationErrors++; }
        handle.disconnect();
    };
    try {
        if (options.framePolicy.records.some(record => record.family === 'document')) {
            timer = view.setInterval(reconcile, 500);
            // Mark first: a page method can add the listener and then throw.
            listening = true; view.addEventListener('popstate', reconcile);
        }
    } catch (error) { stop(); throw error; }
    return {diagnostics: handle.diagnostics, disconnect: stop};
}
