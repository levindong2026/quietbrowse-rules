import {safePattern,patternMatches} from './selectors.js';
const own=Object.hasOwn,apply=Reflect.apply,getOwn=Object.getOwnPropertyDescriptor,getPrototype=Object.getPrototypeOf;
function assert(value,message){if(!value)throw new Error(message);}
function accessor(object,key){for(let p=object;p;p=getPrototype(p)){const d=getOwn(p,key);if(d)return d;}}
export function compileNodeTextRemoval(value){
 assert(value&&Object.keys(value).length===3&&own(value,'id')&&own(value,'node')&&own(value,'pattern')&&value.id==='remove-node-text','unsupported node text fields');
 assert(value.node==='script','unsupported node name');assert(typeof value.pattern==='string'&&value.pattern.length>0&&value.pattern.length<=512,'invalid node text pattern');
 const regex=value.pattern.startsWith('/')&&value.pattern.lastIndexOf('/')>0&&/^[a-z]*$/.test(value.pattern.slice(value.pattern.lastIndexOf('/')+1));
 // Quotes inside a scriptlet argument are data, not another quoting layer.
 const pattern=regex?safePattern(value.pattern):{kind:'literal',value:value.pattern};
 return {id:value.id,node:value.node,pattern};
}
/** Bounded authored text removal, ending at DOMContentLoaded unless disconnected earlier. */
export function installNodeTextRemovals(view,actions,diagnostics,options={}){
 function documentExempt(){try{return options.isDocumentExempt?.()===true;}catch{return false;}}
 diagnostics.removedNodeTexts=0;diagnostics.nodeTextLimitReached=false;
 const removals=actions.filter(a=>a.id==='remove-node-text'),journal=new Map(),suspended=new Map();let active=true,observing=false,observer,total=0,lastExempt=documentExempt();
 if(!removals.length)return {disconnect(){active=false;}};
 let document,read,write,query,add,remove,getAttribute,setAttribute,removeAttribute,readiness;
 try{
  document=view.document;const NodeType=getOwn(view,'Node')?.value,DocumentType=getOwn(view,'Document')?.value,TargetType=getOwn(view,'EventTarget')?.value,ElementType=getOwn(view,'Element')?.value;
  assert([NodeType,DocumentType,TargetType,ElementType].every(x=>typeof x==='function'),'node text API unavailable');
  const descriptor=accessor(NodeType.prototype,'textContent');read=descriptor.get;write=descriptor.set;
  query=DocumentType.prototype.querySelectorAll;add=TargetType.prototype.addEventListener;remove=TargetType.prototype.removeEventListener;
  getAttribute=ElementType.prototype.getAttribute;setAttribute=ElementType.prototype.setAttribute;removeAttribute=ElementType.prototype.removeAttribute;readiness=accessor(document,'readyState').get;
 }catch{diagnostics.installationErrors++;return {disconnect(){active=false;}};}
 function scan(){
  if(!active||diagnostics.nodeTextLimitReached||documentExempt())return;
  const nodes=apply(query,document,['script']);
  if(nodes.length>4096||removals.length>256){diagnostics.nodeTextLimitReached=true;return;}
  let work=20000;
  for(const node of nodes){
   const text=apply(read,node,[]);if(!text||text.length>131072)continue;
   let matched=false;for(const rule of removals){if(--work<0){diagnostics.nodeTextLimitReached=true;return;}if(patternMatches(rule.pattern,text)){matched=true;break;}}
   if(!matched)continue;
   const previous=journal.get(node),nextTotal=total-(previous?.length??0)+text.length;
   if((journal.size>=1024&&!previous)||nextTotal>1024*1024){diagnostics.nodeTextLimitReached=true;return;}
   if(documentExempt()||!active)return;
   journal.set(node,text);total=nextTotal;apply(write,node,['']);diagnostics.removedNodeTexts++;
  }
 }
 function loaded(){if(!observing)return;scan();observer.disconnect();observing=false;apply(remove,document,['DOMContentLoaded',loaded]);}
 try{
  observer=new view.MutationObserver(()=>scan());
  if(apply(readiness,document,[])==='loading'){observer.observe(document,{childList:true,subtree:true,characterData:true});observing=true;apply(add,document,['DOMContentLoaded',loaded]);}
  scan();diagnostics.installed+=removals.length;
 }catch{diagnostics.installationErrors++;observer?.disconnect();}
 function restoreOwned(remember=false){
  for(const [node,text]of journal)try{if(apply(read,node,[])===''){
   // An empty parser script may never have started. Restoring live executable
   // text would execute it during cleanup, so restore while its type is inert.
   const type=apply(getAttribute,node,['type']);apply(setAttribute,node,['type','application/x-quietbrowse-inert']);
   try{apply(write,node,[text]);}finally{if(type===null)apply(removeAttribute,node,['type']);else apply(setAttribute,node,['type',type]);}
   if(remember)suspended.set(node,text);
  }}catch{diagnostics.installationErrors++;}
  journal.clear();total=0;
 }
 return {reconcile(){
  if(!active)return;const next=documentExempt();if(next===lastExempt)return;lastExempt=next;
  if(next)restoreOwned(true);else{
   // Only resume text this handle actually restored. DOMContentLoaded already
   // ended the discovery window; a later script is never a new target here.
   for(const [node,text]of suspended)try{
    if(documentExempt()||!active||diagnostics.nodeTextLimitReached)break;
    if(apply(read,node,[])!==text)continue;
    if(documentExempt()||!active)break;
    journal.set(node,text);total+=text.length;apply(write,node,['']);diagnostics.removedNodeTexts++;
   }catch{diagnostics.installationErrors++;}
   suspended.clear();
  }
 },disconnect(){
  if(!active)return;active=false;observer?.disconnect();observing=false;apply(remove,document,['DOMContentLoaded',loaded]);restoreOwned();suspended.clear();
 }};
}
