import {compileGenericException, genericURL, matchesGenericException, matchesGenericURLMask} from './generic-exceptions.js';
import {parseCosmeticException} from './cosmetic-exceptions.js';

// Constant carriers may wrap window.Object/Set/JSON/Number while an action-time
// exception check is running. Re-reading those roots would recursively invoke
// that same check. Capture the policy's primitives before installing any carrier.
const objectFreeze=Object.freeze,objectValues=Object.values,objectIsFrozen=Object.isFrozen;
const SetType=Set,safeInteger=Number.isSafeInteger,stringify=JSON.stringify;

const documentRecords=new WeakMap(),priorityRecords=new WeakMap();
const policies=new WeakSet(),contexts=new WeakMap(),decisions=new WeakSet();
const inheritedFamilies=new Set(['document','elemhide']);
const planes=new Set(['cosmetics','network','scriptlets','htmlFiltering','documentActions','domActions']);
const freeze=value=>{if(value&&typeof value==='object'&&!objectIsFrozen(value)){for(const child of objectValues(value))freeze(child);objectFreeze(value);}return value;};
function require(value,message){if(!value)throw new Error(message);}

/** Public exception components; whole-record unsupported accounting remains separate. */
export function compileFrameExceptionPolicy(source){
    require(typeof source==='string'&&!source.includes('\0')&&new TextEncoder().encode(source).length<=256*1024,'frame exception source limit/type');
    const records=[],unsupported=[],wholeUnsupported=[];let count=0;
    for(const [index,raw] of source.split(/\r?\n/).entries()){
        const text=raw.trim();if(!text||text.startsWith('!')||text.startsWith('['))continue;
        require(++count<=10000,'frame exception record limit');
        if(!text.startsWith('@@'))continue;
        const options=text.slice(text.lastIndexOf('$')+1);
        if(!/(?:^|,)(?:document|elemhide|genericblock|generichide)(?:,|$)/.test(options))continue;
        const origin={line:index+1,rule:raw};
        try{
            const packet=parseCosmeticException(text);
            if(packet){
                records.push({...origin,family:packet.family,packet,dynamic:packet.dynamic});
                if(!packet.wholeRecordSupported)wholeUnsupported.push({...origin,reason:'whole-record native/MAIN/initiator support remains incomplete'});
            }else{
                const matcher=compileGenericException(text);require(matcher,'unrecognized exception');
                records.push({...origin,family:'generichide',matcher,dynamic:matcher.dynamic});
            }
        }catch(error){unsupported.push({...origin,reason:error.message});wholeUnsupported.push({...origin,reason:error.message});}
    }
    const policy=freeze({schemaVersion:1,records,unsupported,wholeUnsupported,dynamic:records.some(record=>record.dynamic)});
    const documents=records.filter(record=>record.family==='document');
    policies.add(policy);documentRecords.set(policy,documents);
    // A document exemption dominates every action plane. Unrelated cosmetic
    // work must neither consume its budget first nor revoke a proven match.
    priorityRecords.set(policy,[...documents,...records.filter(record=>record.family!=='document')]);
    return policy;
}

/** Call only in the extension isolated world, with that world's actual document.
 * Page messages, referrer, claimed ancestor arrays and MAIN state are not inputs.
 */
function captureContext(document,ancestors){
    const references=[];let complete=false;
    try{
        let view=document.defaultView;require(view&&view.document===document,'unavailable document');
        const seen=new SetType();
        for(let depth=0;depth<32;depth++){
            require(!seen.has(view),'cyclic frame chain');seen.add(view);
            const current=view.document,url=genericURL(current.location.href);
            require(current.defaultView===view&&url,'unavailable HTTP frame');
            const top=view.top,frameType=view===top?'top':'subframe';
            references.push({view,document:current,url,frameType,parent:ancestors?view.parent:undefined});
            if(!ancestors)break;
            if(frameType==='top'){complete=true;break;}
            view=view.parent;
        }
    }catch{}
    // An unreadable middle frame need not hide the actual readable native top
    // (for example same-origin top/child around a cross-origin embed). Capture
    // only that independently verified reference, never infer the missing URLs.
    if(ancestors&&!complete&&references.length>0&&references.length<32)try{
        const anchor=references[0].view,view=anchor.top;
        if(!references.some(reference=>reference.view===view)){
            const current=view.document,url=genericURL(current.location.href);
            require(view===view.top&&current.defaultView===view&&url,'unavailable HTTP top');
            references.push({view,document:current,url,frameType:'top',parent:view.parent,topAnchor:anchor});
        }
    }catch{}
    const own=references[0],context=objectFreeze({available:!!own,url:own?.url.text??null,frameType:own?.frameType??null,ancestryComplete:complete});
    contexts.set(context,{references,complete});return context;
}

export function captureFrameExceptionContext(document){return captureContext(document,true);}

/** Legacy own-only capture; callers must supply an isolated-world document. */
export function captureOwnFrameExceptionContext(document){return captureContext(document,false);}

// MAIN cannot discover a native Window through Document.defaultView or walk
// Window.parent: both getters are page-replaceable, including before injection.
// `document` and `top` are the browser's nonconfigurable global accessors. Their
// returned objects expose nonconfigurable document/location/href accessors too.
// Do not substitute window/globalThis/self, which are replaceable globals.
const mainDocument=typeof document==='object'?document:null;
const mainTop=typeof top==='object'?top:null;
function mainRootsCurrent(){return mainDocument!==null&&mainTop!==null&&document===mainDocument&&top===mainTop;}
function mainURL(actualDocument){
    // Location's own accessors are nonconfigurable. A page-replaced URL
    // constructor must not normalize a trusted href into a different authority.
    const location=actualDocument.location,protocol=location.protocol;
    if(protocol!=='http:'&&protocol!=='https:')return null;
    const hostname=location.hostname,text=protocol+'//'+location.host+location.pathname+location.search;
    return text.length<=4096?{text,hostname,hostStart:protocol.length+2,hostLength:hostname.length}:null;
}

/** MAIN authority is limited to its actual document and readable native top.
 * Intermediate parent frames stay unknown. No supplied Window, message, DOM
 * defaultView/URL getter or claimed ancestry can introduce a reference.
 */
export function captureMainFrameExceptionContext(actualDocument){
    const references=[];let complete=false;
    try{
        require(mainRootsCurrent()&&actualDocument===mainDocument,'unavailable MAIN document');
        const url=mainURL(mainDocument);require(url,'unavailable HTTP frame');
        let topDocument=null;
        try{topDocument=mainTop.document;}catch{}
        const frameType=topDocument===mainDocument?'top':'subframe';
        references.push({document:mainDocument,url,frameType});
        if(frameType==='top')complete=true;
        else if(topDocument){
            const topURL=mainURL(topDocument);
            if(topURL)references.push({document:topDocument,url:topURL,frameType:'top'});
        }
    }catch{}
    const own=references[0],context=objectFreeze({available:!!own,url:own?.url.text??null,frameType:own?.frameType??null,ancestryComplete:complete});
    contexts.set(context,{references,complete,main:true});return context;
}

function currentMain(state){
    try{
        if(!mainRootsCurrent()||!state.references.length)return false;
        const own=state.references[0];
        if(own.document!==mainDocument||mainURL(mainDocument)?.text!==own.url.text)return false;
        let topDocument=null;try{topDocument=mainTop.document;}catch{}
        if((topDocument===mainDocument?'top':'subframe')!==own.frameType)return false;
        const ancestor=state.references[1];
        return !ancestor||topDocument===ancestor.document&&mainURL(topDocument)?.text===ancestor.url.text;
    }catch{return false;}
}

function current(state){
    if(state.main)return currentMain(state);
    try{return Boolean(state.references.length)&&state.references.every(reference=>reference.view.document===reference.document&&reference.document.defaultView===reference.view&&genericURL(reference.document.location.href)?.text===reference.url.text&&(reference.parent===undefined||reference.view.parent===reference.parent)&&(reference.topAnchor===undefined||reference.topAnchor.top===reference.view)&&((reference.view===reference.view.top?'top':'subframe')===reference.frameType));}catch{return false;}
}

function evaluatePolicy(policy,context,budget,documentOnly){
    require(policies.has(policy),'compile frame policy before evaluating');
    require(budget&&safeInteger(budget.remaining)&&typeof budget.limited==='boolean'&&(budget.remaining>=0||budget.limited),'invalid frame exception budget');
    const state=contexts.get(context),flags={document:false,elemhide:false,genericblock:false,generichide:false},matches=[];
    function result(available,reason){const decision=freeze({available,reason,...(available?flags:{document:false,elemhide:false,genericblock:false,generichide:false}),matches:available?matches:[],contextKey:available?stringify([state.complete,state.references.map(r=>[r.frameType,r.url.text])]):null});decisions.add(decision);return decision;}
    if(!state||!current(state)||budget.limited)return result(false,'context-unavailable');
    for(const record of documentOnly?documentRecords.get(policy):priorityRecords.get(policy)){
        // Each captured reference is independently checked by current(). An
        // unreadable higher ancestor does not invalidate a verified same-origin
        // parent's exception. Unknown ancestors supply no URL or permission.
        // MAIN's native capture admits only its own document and readable top.
        const candidates=inheritedFamilies.has(record.family)?state.references:state.references.slice(0,1);
        for(const [index,reference] of candidates.entries()){
            let matched;
            if(record.packet){
                // Packets here are compiled/frozen members of this policy. Use
                // their mask on the captured URL. With no domain constraints,
                // hostname reparsing through MAIN's URL constructor is unnecessary.
                const packet=record.packet;
                matched=packet.domainConstraints.length===0&&(packet.frameScope==='all'||packet.frameScope===reference.frameType)&&matchesGenericURLMask(packet.matcher,reference.url,budget);
            }
            else matched=matchesGenericException(record.matcher,reference.url,budget);
            if(budget.limited)return result(false,'budget-unavailable');
            if(matched){
                flags[record.family]=true;if(record.family==='genericblock'&&record.packet.planes.cosmetics.effect==='generic')flags.generichide=true;
                matches.push({line:record.line,family:record.family,inherited:index>0});
                if(record.family==='document')return current(state)?result(true,'evaluated'):result(false,'navigation-changed');
                break;
            }
        }
    }
    if(!current(state))return result(false,'navigation-changed');
    return result(true,'evaluated');
}

/** Fast action-time check uses only the compiled document records. */
export function evaluateFrameDocumentPolicy(policy,context,budget={remaining:200000,limited:false}){
    return evaluatePolicy(policy,context,budget,true);
}
export function evaluateFrameExceptionPolicy(policy,context,budget={remaining:200000,limited:false}){
    return evaluatePolicy(policy,context,budget,false);
}

/** Source specificity must come from compiler-owned provenance, never URL guesses. */
export function framePolicySuppresses(decision,plane,specificity='unknown'){
    if(!decisions.has(decision)||!decision.available||!planes.has(plane))return false;
    if(decision.document)return true;
    if(plane==='cosmetics')return decision.elemhide||decision.generichide&&specificity==='generic';
    return plane==='network'&&decision.genericblock&&specificity==='generic';
}
