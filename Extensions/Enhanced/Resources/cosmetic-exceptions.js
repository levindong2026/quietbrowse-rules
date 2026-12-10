import {compileGenericException,genericDocumentURL,matchesGenericException} from './generic-exceptions.js';

const packets=new WeakSet(), decisions=new WeakSet();
const cosmeticActions=new Set(['hide','style','remove']);
const objectFreeze=Object.freeze,objectValues=Object.values,objectIsFrozen=Object.isFrozen,safeInteger=Number.isSafeInteger;
function require(value,message){if(!value)throw new Error(message);}
function freeze(value){if(value&&typeof value==='object'&&!objectIsFrozen(value)){for(const child of objectValues(value))freeze(child);objectFreeze(value);}return value;}

/**
 * Cosmetic-component contracts only. A supported cosmetic component never claims
 * the network, HTML or scriptlet effects of a whole document/genericblock record.
 */
export function parseCosmeticException(source){
    require(typeof source==='string','cosmetic exception source limit/type');
    if(!source.startsWith('@@'))return null;
    const split=source.lastIndexOf('$');
    const optionText=source.slice(split+1);
    if(!/(?:^|,)(?:document|elemhide|genericblock)(?:,|$)/.test(optionText))return null;
    require(source.length<=8192,'cosmetic exception source limit/type');
    require(split>=2&&source.indexOf('$')===split,'unsupported cosmetic exception syntax');
    const modifiers=optionText.split(',');
    const seen=new Set();let domains='',matchCase=false,frameScope='all';
    for(const value of modifiers){
        const name=value.split('=',1)[0];
        require(!seen.has(name),'duplicate cosmetic exception modifier');seen.add(name);
        if(['document','elemhide','genericblock','generichide'].includes(value))continue;
        if(value==='match-case'){matchCase=true;continue;}
        if(value==='subdocument'||value==='~subdocument'){frameScope=value==='subdocument'?'subframe':'top';continue;}
        if(value.startsWith('domain=')){domains=value;continue;}
        throw new Error('unsupported cosmetic exception modifier');
    }
    require(!(seen.has('subdocument')&&seen.has('~subdocument')),'conflicting frame restrictions');
    const families=['document','elemhide','genericblock'].filter(value=>seen.has(value));
    require(families.length===1,'unsupported cosmetic exception combination');
    const family=families[0];
    require(!seen.has('generichide')||family==='genericblock','unsupported cosmetic exception combination');
    const shared=compileGenericException(source.slice(0,split)+'$generichide'+(matchCase?',match-case':'')+(domains?','+domains:''));
    const constrained=shared.domains.length>0;
    const scope=family==='genericblock'?(seen.has('generichide')?'generic':'none'):'all';
    const plane=(effect,supported)=>({effect,supported});
    const packet=freeze({
        schemaVersion:1,family,frameScope,matcher:{...shared,domains:[]},domainConstraints:shared.domains,
        planes:{
            cosmetics:plane(scope,!constrained),
            network:plane(family==='document'?'all':family==='genericblock'?'generic':'none',family==='elemhide'),
            scriptlets:plane(family==='document'?'all':'none',family!=='document'),
            htmlFiltering:plane(family==='document'?'all':'none',family!=='document')
        },
        wholeRecordSupported:family==='elemhide'&&!constrained,
        requirements:constrained?['unavailable-initiator-domain-context']:[],
        // Domain= is request-origin data here. Reading the child host or page
        // referrer would invent an initiator and could broaden the exception.
        dynamic:shared.dynamic
    });
    packets.add(packet);return packet;
}

export function evaluateCosmeticException(packet,context,budget={remaining:200000,limited:false}){
    require(packets.has(packet),'parse exception before evaluating');
    require(budget&&safeInteger(budget.remaining)&&typeof budget.limited==='boolean'&&
        (budget.remaining>=0||budget.limited),'invalid exception budget');
    function result(matched,reason){
        const decision=objectFreeze({matched,reason,cosmeticScope:matched?packet.planes.cosmetics.effect:'none',
            wholeRecordSupported:packet.wholeRecordSupported});
        decisions.add(decision);return decision;
    }
    if(packet.domainConstraints.length)return result(false,'initiator-context-unsupported');
    if(!context||!['top','subframe'].includes(context.frameType))return result(false,'frame-context-unavailable');
    if(packet.frameScope!=='all'&&packet.frameScope!==context.frameType)return result(false,'frame-mismatch');
    if(typeof context.url!=='string'||context.url.length>4096)return result(false,'url-unavailable');
    const url=genericDocumentURL({location:{href:context.url}});
    if(!url)return result(false,'url-unavailable');
    if(budget.limited)return result(false,'budget-unavailable');
    const matched=matchesGenericException(packet.matcher,url,budget);
    return result(matched&&!budget.limited,budget.limited?'budget-unavailable':matched?'matched':'url-mismatch');
}

/** Accepts normalized engine rule data, never raw source or scriptlet actions. */
export function cosmeticRuleSuppressed(decision,rule){
    if(!decisions.has(decision)||!decision.matched||decision.cosmeticScope==='none')return false;
    if(!rule?.selector||!Array.isArray(rule.actions)||!rule.actions.length||
        !rule.actions.every(action=>cosmeticActions.has(action?.type)))return false;
    if(!Array.isArray(rule.domains)||!rule.domains.every(domain=>domain&&typeof domain==='object'&&
        typeof domain.name==='string'&&typeof domain.exclude==='boolean'))return false;
    return decision.cosmeticScope==='all'||!rule.domains.some(domain=>!domain.exclude);
}
