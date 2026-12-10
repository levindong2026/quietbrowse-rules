// Fixed values and property paths are data. No function body or expression is compiled from a rule.
const getOwn = Object.getOwnPropertyDescriptor, define = Object.defineProperty, getPrototype = Object.getPrototypeOf;
const own = Object.hasOwn, keys = Object.keys, create = Object.create, same = Object.is;
const apply = Reflect.apply, NativeWeakMap = WeakMap, NativeSet = Set, NativeError = Error;
const weakGet = WeakMap.prototype.get, weakSet = WeakMap.prototype.set;
const setAdd = Set.prototype.add, setDelete = Set.prototype.delete;
const tokens = new NativeSet(['undefined','null','true','false','noopFunc','trueFunc','falseFunc','throwFunc','','\'\'','""','[]','{}']);
const hasToken = Set.prototype.has, toNumber = Number;
function assert(condition, message) { if (!condition) throw new NativeError(message); }
export function compileConstantAction(input) {
    const required = ['id','path','value'], optional = ['runAt','as'];
    assert(input && required.every(key => own(input,key)) && keys(input).every(key => required.includes(key) || optional.includes(key)), 'unsupported constant fields');
    assert(typeof input.path === 'string' && input.path.length > 0 && input.path.length <= 512, 'invalid property path');
    const path = input.path.split('.');
    assert(path.length <= 16 && path.every(key => key.length > 0 && key.length <= 128 &&
        !/[\s\x00-\x1f\x7f()[\]{};='"\\]/u.test(key) && !['__proto__','constructor'].includes(key) && !key.startsWith('__quietbrowse')), 'unsupported property path');
    const value = input.value;
    assert(typeof value === 'string' && (apply(hasToken,tokens,[value]) || /^(?:0|[1-9]\d*)$/.test(value) && toNumber(value) <= 32767), 'unsupported constant value');
    assert(input.runAt === undefined || ['loading','interactive','complete'].includes(input.runAt), 'unsupported constant timing');
    assert(input.as === undefined || ['value','function','callback','resolved','rejected'].includes(input.as), 'unsupported constant representation');
    return {id:'set-constant',path,value,runAt:input.runAt ?? 'loading',as:input.as ?? 'value'};
}
const isObject = value => value !== null && (typeof value === 'object' || typeof value === 'function');
const compatible = (a,b) => a == null || b == null || typeof a === typeof b;
function inherited(object, key) {
    for (let parent = getPrototype(object), depth = 0; parent && depth < 128; parent = getPrototype(parent), depth++) {
        const descriptor = getOwn(parent,key); if (descriptor) return descriptor;
    }
    return undefined;
}
function baseValue(token) {
    if (token === 'undefined') return undefined;
    if (token === 'null') return null;
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (token === 'noopFunc') return function() {};
    if (token === 'trueFunc') return function() { return true; };
    if (token === 'falseFunc') return function() { return false; };
    if (token === 'throwFunc') return function() { throw new NativeError(); };
    if (token === '[]') return [];
    if (token === '{}') return {};
    if (token === '' || token === "''" || token === '""') return '';
    return toNumber(token);
}

/** Shared reversible slots let a constant object also have independently constrained child properties. */
export function installPropertyConstants(view, actions, diagnostics, options = {}) {
    function documentExempt() { try { return options.isDocumentExempt?.() === true; } catch { return false; } }
    const owners = new NativeWeakMap(), slots = new NativeSet(), roots = [], scheduled = [];
    const document = view.document;
    const docEvents = {target:document,add:document.addEventListener,remove:document.removeEventListener,name:'DOMContentLoaded'};
    const windowEvents = {target:view,add:view.addEventListener,remove:view.removeEventListener,name:'load'};
    let readyGetter;
    for (let owner = getPrototype(document); owner; owner = getPrototype(owner)) {
        const descriptor = getOwn(owner,'readyState');
        if (typeof descriptor?.get === 'function') { readyGetter = descriptor.get; break; }
    }
    const readiness = () => readyGetter ? apply(readyGetter,document,[]) : document.readyState;
    let active = true, slotCount = 0, rebinds = 0;
    diagnostics.constantProperties = 0; diagnostics.trackedProperties = 0; diagnostics.maxTrackedProperties = 0;
    diagnostics.typeConflicts = 0; diagnostics.unobservableProperties = 0; diagnostics.constantLimitReached = false;
    function updateCount() {
        diagnostics.trackedProperties = slotCount;
        if (slotCount > diagnostics.maxTrackedProperties) diagnostics.maxTrackedProperties = slotCount;
    }
    function owned(slot) {
        const current = getOwn(slot.object,slot.key);
        return current?.get === slot.get && current?.set === slot.set;
    }
    function disarm(slot, value) {
        for (const constant of slot.constants) if (constant.active && !compatible(value,constant.value)) {
            constant.active = false; diagnostics.constantProperties--; diagnostics.typeConflicts++;
        }
    }
    function underlying(slot, receiver) {
        if (slot.dataOwned || slot.written) return slot.stored;
        const descriptor = slot.original ?? inherited(slot.object,slot.key);
        if (!descriptor) return undefined;
        return own(descriptor,'value') ? descriptor.value : descriptor.get ? apply(descriptor.get,receiver,[]) : undefined;
    }
    function visible(slot, value) {
        if (documentExempt()) return value;
        disarm(slot,value);
        for (const constant of slot.constants) if (constant.active) value = constant.value;
        return value;
    }
    function notify(slot, value) {
        if (!active) return;
        // Snapshot avoids visiting listeners created while resolving a cyclic object graph.
        for (const listener of [...slot.listeners]) {
            try { listener(value); } catch { diagnostics.installationErrors++; }
        }
    }
    function read(slot, receiver, notifyListeners = true) {
        const value = visible(slot,underlying(slot,receiver));
        if (receiver === slot.object && notifyListeners) notify(slot,value);
        return value;
    }
    function release(slot) {
        if (--slot.references !== 0) return;
        try {
            if (!slot.passive && owned(slot)) {
                if (slot.original) {
                    define(slot.object,slot.key,slot.dataOwned ? {...slot.original,value:slot.stored} : slot.original);
                } else if (slot.written) {
                    define(slot.object,slot.key,{configurable:true,enumerable:true,writable:true,value:slot.stored});
                } else delete slot.object[slot.key];
            }
        } catch { diagnostics.installationErrors++; }
        finally {
            const map = apply(weakGet,owners,[slot.object]); delete map[slot.key];
            apply(setDelete,slots,[slot]); slotCount--; updateCount();
        }
    }
    function acquire(object, key, leaf) {
        let map = apply(weakGet,owners,[object]);
        if (!map) { map = create(null); apply(weakSet,owners,[object,map]); }
        if (own(map,key)) {
            const slot = map[key];
            assert(!leaf || !slot.passive,'property is not configurable');
            slot.references++; return slot;
        }
        if (slotCount >= 8192) { diagnostics.constantLimitReached = true; throw new NativeError('property limit'); }
        const original = getOwn(object,key), descriptor = original ?? inherited(object,key);
        const passive = original?.configurable === false;
        assert(!leaf || !passive,'property is not configurable');
        const data = !descriptor || own(descriptor,'value');
        const slot = {object,key,original,passive,dataOwned: Boolean(original && data),stored:descriptor?.value,written:false,
            references:1,listeners:new NativeSet(),constants:new NativeSet(),get:null,set:undefined};
        slot.get = function() { return read(slot,this); };
        if (data ? descriptor?.writable !== false : typeof descriptor.set === 'function') {
            slot.set = function(value) {
                const current = slot.original ?? inherited(object,key);
                if (current && !own(current,'value')) {
                    if (current.set) apply(current.set,this,[value]);
                    // Do not invoke an accessor getter to inspect what its setter just did.
                    if (this === object) disarm(slot,value);
                    return;
                }
                if (this !== object) {
                    define(this,key,{configurable:true,enumerable:true,writable:true,value}); return;
                }
                slot.stored = value; slot.written = true;
                notify(slot,visible(slot,value));
            };
        }
        if (!passive) define(object,key,{configurable:true,enumerable:descriptor?.enumerable ?? true,get:slot.get,set:slot.set});
        else if (!data || descriptor.writable) diagnostics.unobservableProperties++;
        map[key] = slot; apply(setAdd,slots,[slot]); slotCount++; updateCount();
        return slot;
    }
    function constantValue(action) {
        const value = baseValue(action.value);
        if (action.as === 'function') return function() { return value; };
        if (action.as === 'callback') return function() { return function() { return value; }; };
        if (action.as === 'resolved' || action.as === 'rejected') {
            const PromiseType = view.Promise;
            assert(typeof PromiseType === 'function','promise API unavailable');
            const method = action.as === 'resolved' ? PromiseType.resolve : PromiseType.reject;
            assert(typeof method === 'function','promise API unavailable');
            const promise = apply(method,PromiseType,[value]);
            if (action.as === 'resolved') return promise;
            const then = PromiseType.prototype.then; assert(typeof then === 'function','promise API unavailable');
            // A configured but unread rejected constant must not create an extension-origin unhandled rejection.
            apply(then,promise,[undefined,() => {}]); return promise;
        }
        return value;
    }
    function bind(object, action, index, value) {
        if (!active || !isObject(object)) return () => {};
        let slot;
        const leaf = index === action.path.length - 1;
        try { slot = acquire(object,action.path[index],leaf); }
        catch { diagnostics.installationErrors++; return () => {}; }
        if (leaf) {
            const constant = {value,active:true};
            // Data properties can be checked without causing an accessor call during installation.
            const descriptor = slot.original ?? inherited(object,slot.key);
            if (!descriptor || own(descriptor,'value')) {
                if (!compatible(underlying(slot,object),value)) { constant.active = false; diagnostics.typeConflicts++; }
            }
            apply(setAdd,slot.constants,[constant]); if (constant.active) diagnostics.constantProperties++;
            if ([...slot.listeners].length) notify(slot,read(slot,object,false));
            let released = false;
            return () => {
                if (released) return; released = true;
                apply(setDelete,slot.constants,[constant]);
                if (constant.active) { constant.active = false; diagnostics.constantProperties--; }
                if (active && [...slot.listeners].length && owned(slot)) notify(slot,read(slot,object,false));
                release(slot);
            };
        }
        let child, childObject, initialized = false;
        function follow(next) {
            if (!active || initialized && same(next,childObject)) return;
            const retired = child; child = undefined; childObject = next; initialized = true;
            retired?.();
            if (++rebinds > 10000) { diagnostics.constantLimitReached = true; return; }
            if (isObject(next)) child = bind(next,action,index + 1,value);
        }
        apply(setAdd,slot.listeners,[follow]);
        const descriptor = slot.original ?? inherited(object,slot.key);
        // Configurable accessor parents are followed lazily when the page reads them.
        if (slot.passive || !descriptor || own(descriptor,'value')) {
            try { follow(read(slot,object,false)); } catch { diagnostics.installationErrors++; }
        }
        let released = false;
        return () => {
            if (released) return; released = true;
            apply(setDelete,slot.listeners,[follow]); const retired = child; child = undefined;
            retired?.(); release(slot);
        };
    }
    function install(action) {
        if (!active) return;
        try {
            roots[roots.length] = bind(view,action,0,constantValue(action));
            diagnostics.installed++;
        } catch { diagnostics.installationErrors++; }
    }
    for (const action of actions) {
        const ready = action.runAt === 'loading' ? 'loading' : readiness();
        if (action.runAt === 'loading' || action.runAt === 'interactive' && ready !== 'loading' || ready === 'complete') install(action);
        else {
            const event = action.runAt === 'interactive' ? docEvents : windowEvents;
            const listener = () => {
                const state = readiness();
                if (action.runAt === 'complete' ? state !== 'complete' : state === 'loading') return;
                apply(event.remove,event.target,[event.name,listener]); install(action);
            };
            try {
                scheduled[scheduled.length] = [event,listener];
                apply(event.add,event.target,[event.name,listener]);
            } catch { diagnostics.installationErrors++; }
        }
    }
    return {disconnect() {
        if (!active) return; active = false;
        for (const [event,listener] of scheduled) {
            try { apply(event.remove,event.target,[event.name,listener]); } catch { diagnostics.installationErrors++; }
        }
        for (let index = roots.length - 1; index >= 0; index--) {
            try { roots[index](); } catch { diagnostics.installationErrors++; }
        }
    }};
}
