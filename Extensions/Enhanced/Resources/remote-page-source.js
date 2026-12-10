// Shipped source-to-data compiler; keep in parity with Scripts/lib/public-page-rules.mjs.
import {compilePageInterventions} from './page-interventions.js';
import {parseScriptletArguments} from './scriptlet-arguments.js';
import {compileLegacyJSONEditQuery} from './page-json-edit.js';
import {compilePopupPattern} from './page-popup.js';

const fetchNames = new Set(['ubo-no-fetch-if','no-fetch-if','prevent-fetch']);
const xhrNames = new Set(['ubo-no-xhr-if','no-xhr-if','prevent-xhr']);
const listenerNames = new Set(['ubo-aeld','aeld','addEventListener-defuser','prevent-addEventListener']);
const constantNames = new Set(['ubo-set','set','set-constant','ubo-set-constant']);
const properties = new Set(['url','method','mode','credentials','destination']);
function popupRule(line, index) {
    if (!line.startsWith('/') || !line.includes('$popup')) return null;
    const split = line.lastIndexOf('$'), pattern = line.slice(0,split), modifiers = line.slice(split + 1).split(',');
    const seen = new Set(); let domains = [], thirdParty = false, matchCase = false;
    for (const modifier of modifiers) {
        const name = modifier.split('=',1)[0];
        if (seen.has(name)) throw new Error('duplicate popup modifier'); seen.add(name);
        if (modifier === 'popup') continue;
        if (modifier === 'third-party') { thirdParty = true; continue; }
        if (modifier === 'match-case') { matchCase = true; continue; }
        if (modifier.startsWith('domain=')) {
            domains = modifier.slice(7).split('|');
            if (!domains.length || domains.length > 128 || !domains.every(value => /^(?:~)?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(value))) throw new Error('unsupported popup domain');
            continue;
        }
        throw new Error('unsupported popup modifier');
    }
    if (!seen.has('popup')) throw new Error('missing popup modifier');
    compilePopupPattern(pattern,matchCase);
    return {id:'public-popup-' + (index + 1),domains,interventions:[{id:'prevent-window-open',pattern,thirdParty,matchCase}]};
}
function timing(value) {
    if (['','loading','1'].includes(value)) return 'loading';
    if (['interactive','end','2'].includes(value)) return 'interactive';
    if (['complete','idle','3'].includes(value)) return 'complete';
    throw new Error('unsupported constant timing');
}
function constant(args) {
    if (args.length < 3 || args.length > 8) throw new Error('unsupported constant arguments');
    const action = {id:'set-constant',path:args[1],value:args[2]};
    let cursor = 3;
    if (cursor < args.length && !['runAt','as'].includes(args[cursor])) action.runAt = timing(args[cursor++]);
    const seen = new Set();
    while (cursor < args.length) {
        const key = args[cursor++], value = args[cursor++];
        if (value === undefined || !['runAt','as'].includes(key) || seen.has(key)) throw new Error('unsupported constant options');
        seen.add(key); action[key] = key === 'runAt' ? timing(value) : value;
    }
    return action;
}
function fetchAction(args, xhr = false) {
    if (args.length < 2 || args.length > 3) throw new Error('unsupported fetch arguments');
    const bodies = {'':'empty',emptyStr:'empty',emptyObj:'object',emptyArr:'array'};
    const body = args[2] ?? '';
    if (!Object.hasOwn(bodies,body)) throw new Error('unsupported response body');
    const tokens = args[1].trim().split(/\s+/);
    if (!args[1].trim() || tokens.length > 8) throw new Error('unsupported request conditions');
    const conditions = tokens.map(token => {
        const colon = token.indexOf(':'), prefix = token.slice(0,colon);
        if (xhr && properties.has(prefix) && !['url','method'].includes(prefix)) throw new Error('unsupported XHR property');
        const property = colon > 0 && properties.has(prefix) ? prefix : 'url';
        let pattern = property === 'url' && prefix !== 'url' ? token : token.slice(colon + 1);
        const condition = {property,pattern};
        if (pattern.startsWith('!')) { condition.negated = true; pattern = pattern.slice(1); condition.pattern = pattern; }
        if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0 && /^[imu]*$/.test(pattern.slice(pattern.lastIndexOf('/')+1))) condition.regex = true;
        return condition;
    });
    return {id:xhr?'prevent-xhr':'prevent-fetch',conditions,responseBody:bodies[body]};
}

/** Parses only data arguments for explicitly supported public spellings. Never executes source. */
export function compilePublicPageRules(source) {
    const packet = {schemaVersion:1,rules:[]}, acceptedLines = [], partialLines = [], unsupported = [];
    for (const [index,raw] of source.split(/\r?\n/).entries()) {
        const line = raw.trim();
        if (line.startsWith('/') && line.includes('$popup')) {
            try {
                if (line.length > 4096) throw new Error('popup rule length limit');
                const rule = popupRule(line,index);
                const verified = compilePageInterventions(JSON.stringify({schemaVersion:1,rules:[rule]}));
                if (verified.unsupported.length) throw new Error(verified.unsupported[0].reason);
                packet.rules.push(rule); partialLines.push(index + 1);
                unsupported.push({line:index + 1,reason:'window.open only; link, form, named-target and redirect popup paths remain unsupported'});
            } catch (error) { unsupported.push({line:index + 1,reason:error.message}); }
            continue;
        }
        if (!line.includes('#%#')) continue;
        try {
            if (line.length > 4096) throw new Error('page rule length limit');
            const match = /^([^#]+)#%#\/\/scriptlet\((.*)\)$/.exec(line);
            if (!match) throw new Error('unsupported page rule syntax');
            const args = parseScriptletArguments(match[2]);
            let action;
            if (constantNames.has(args[0])) action = constant(args);
            else if (fetchNames.has(args[0])) action = fetchAction(args);
            else if (xhrNames.has(args[0])) action = fetchAction(args, true);
            else if (listenerNames.has(args[0])) {
                if (args.length !== 3) throw new Error('unsupported listener arguments');
                action = {id:'prevent-addEventListener',event:args[1],handler:args[2]};
            }
            else if (['ubo-acs','acs','abort-current-script','ubo-aost','aost','abort-on-stack-trace'].includes(args[0])) {
                if (args.length !== 3) throw new Error('unsupported script guard arguments');
                action = {id:['ubo-acs','acs','abort-current-script'].includes(args[0])?'abort-current-script':'abort-on-stack',path:args[1],pattern:args[2]};
            }
            else if (['ubo-rmnt','rmnt','remove-node-text'].includes(args[0])) {
                if (args.length !== 3) throw new Error('unsupported node text arguments');
                action = {id:'remove-node-text',node:args[1],pattern:args[2]};
            }
            else if (['ubo-json-edit','json-edit'].includes(args[0])) {
                if (args.length !== 2) throw new Error('unsupported JSON-edit arguments');
                action = compileLegacyJSONEditQuery(args[1]);
            }
            else throw new Error('unsupported scriptlet');
            const rule = {id:'public-page-' + (index + 1),domains:match[1].split(',').map(value => value.trim()),interventions:[action]};
            const validated = compilePageInterventions(JSON.stringify({schemaVersion:1,rules:[rule]}));
            if (validated.unsupported.length) throw new Error(validated.unsupported[0].reason);
            packet.rules.push(rule); acceptedLines.push(index + 1);
        } catch (error) { unsupported.push({line:index + 1,reason:error.message}); }
    }
    return {packet,acceptedLines,partialLines,unsupported};
}
