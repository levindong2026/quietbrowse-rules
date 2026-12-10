// Independently authored finite legacy-query subset. Rule arguments remain data.
const own=Object.hasOwn,getOwn=Object.getOwnPropertyDescriptor,getNames=Object.getOwnPropertyNames;
const getPrototype=Object.getPrototypeOf,define=Object.defineProperty,remove=Reflect.deleteProperty,apply=Reflect.apply;
const isArray=Array.isArray,parse=JSON.parse,JSONObject=JSON,ProxyType=Proxy;
const objectPrototype=Object.prototype,arrayPrototype=Array.prototype;
const managers=new WeakMap(),LIMIT={},UNAVAILABLE={};
const subscriberHas=Set.prototype.has;
const syntax='ubo-legacy-predicate-v1';
function append(array,value){define(array,String(array.length),{value,writable:true,enumerable:true,configurable:true});}
function assert(value,message){if(!value)throw new Error(message);}
function exact(value,names){return value&&typeof value==='object'&&!isArray(value)&&Object.keys(value).length===names.length&&names.every(key=>own(value,key));}
function identifier(value){return typeof value==='string'&&value.length<=64&&/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value);}
export function compileLegacyJSONEditQuery(query){
 assert(typeof query==='string'&&query.length<=512,'JSON-edit query limit');
 const match=/^\.\.([A-Za-z_$][A-Za-z0-9_$]*)\.([A-Za-z_$][A-Za-z0-9_$]*)\.\*\[\?\.([A-Za-z_$][A-Za-z0-9_$]*)==("(?:[^"\\\x00-\x1f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*")\]$/.exec(query);
 assert(match&&[match[1],match[2],match[3]].every(identifier),'unsupported JSON-edit query');
 const equals=apply(parse,JSONObject,[match[4]]);assert(equals.length<=256,'JSON-edit literal limit');
 return {id:'json-edit',syntax,steps:[{type:'descendant-key',key:match[1]},{type:'child-key',key:match[2]},{type:'wildcard-child'},{type:'legacy-filter',key:match[3],equals}]};
}
export function compileJSONEdit(value){
 assert(exact(value,['id','syntax','steps'])&&value.id==='json-edit'&&value.syntax===syntax,'unsupported JSON-edit fields');
 assert(isArray(value.steps)&&value.steps.length===4,'unsupported JSON-edit steps');
 const [a,b,c,d]=value.steps;
 assert(exact(a,['type','key'])&&a.type==='descendant-key'&&identifier(a.key),'invalid descendant step');
 assert(exact(b,['type','key'])&&b.type==='child-key'&&identifier(b.key),'invalid child step');
 assert(exact(c,['type'])&&c.type==='wildcard-child','invalid wildcard step');
 assert(exact(d,['type','key','equals'])&&d.type==='legacy-filter'&&identifier(d.key)&&typeof d.equals==='string'&&d.equals.length<=256,'invalid legacy predicate');
 return {id:value.id,syntax,steps:[{type:a.type,key:a.key},{type:b.type,key:b.key},{type:c.type},{type:d.type,key:d.key,equals:d.equals}]};
}
function sameDescriptor(a,b){return a&&b&&a.value===b.value&&a.get===b.get&&a.set===b.set&&a.writable===b.writable&&a.enumerable===b.enumerable&&a.configurable===b.configurable;}
/** Preflight the complete ordinary native JSON graph and every edit before any write. */
function planEdits(root,entries){
 if(root===null||typeof root!=='object')return null;
 let remaining=20000,count=0;
 const spend=(n=1)=>{remaining-=n;if(remaining<0)throw LIMIT;};
 const records=new Map(),nodes=[],queue=[{value:root,depth:0}];
 while(queue.length){
  const {value,depth}=queue.pop();spend();if(depth>64)throw LIMIT;
  if(records.has(value))throw UNAVAILABLE;
  const array=isArray(value),prototype=getPrototype(value);
  if(prototype!==(array?arrayPrototype:objectPrototype))throw UNAVAILABLE;
  let length;
  if(array){const d=getOwn(value,'length');if(!d||!own(d,'value')||!d.writable)throw UNAVAILABLE;length=d.value;if(length>remaining)throw LIMIT;}
  const names=getNames(value);spend(names.length);
  const fields=new Map(),children=[];
  for(const key of names){
   const descriptor=getOwn(value,key);if(!descriptor||!own(descriptor,'value'))throw UNAVAILABLE;
   if(array&&key==='length'){if(descriptor.enumerable||descriptor.configurable)throw UNAVAILABLE;continue;}
   if(!descriptor.enumerable||!descriptor.configurable||!descriptor.writable)throw UNAVAILABLE;
   if(array&&(!/^(0|[1-9][0-9]*)$/.test(key)||Number(key)>=length))throw UNAVAILABLE;
   const child=descriptor.value,type=typeof child;
   if(type==='undefined'||type==='function'||type==='symbol'||type==='bigint')throw UNAVAILABLE;
   fields.set(key,child);append(children,{parent:value,key,value:child});
   if(child!==null&&type==='object')append(queue,{value:child,depth:depth+1});
  }
  if(array&&fields.size!==length)throw UNAVAILABLE;
  const record={value,array,length,fields,children};records.set(value,record);append(nodes,record);
 }
 const locations=new Map(),ownerLocations=new Map();
 function add(location,owner){
  let keys=locations.get(location.parent);if(!keys){keys=new Set();locations.set(location.parent,keys);}
  if(!keys.has(location.key)){keys.add(location.key);if(++count>2048)throw LIMIT;}
  let parents=ownerLocations.get(owner);if(!parents){parents=new Map();ownerLocations.set(owner,parents);}
  let owned=parents.get(location.parent);if(!owned){owned=new Set();parents.set(location.parent,owned);}owned.add(location.key);
 }
 for(const {action,owner}of entries){
  const [descendant,child,,predicate]=action.steps;
  for(const node of nodes){
   spend();if(!node.fields.has(descendant.key))continue;
   const named=records.get(node.fields.get(descendant.key));if(!named||!named.fields.has(child.key))continue;
   const container=records.get(named.fields.get(child.key));if(!container)continue;
   for(const location of container.children){
    spend();const candidate=records.get(location.value);if(!candidate)continue;
    if(!candidate.array){
     if(candidate.fields.get(predicate.key)===predicate.equals&&candidate.fields.has(predicate.key))add(location,owner);
    }else for(const element of candidate.children){
     spend();const item=records.get(element.value);
     if(item&&!item.array&&item.fields.has(predicate.key)&&item.fields.get(predicate.key)===predicate.equals)add(element,owner);
    }
   }
  }
 }
 return {locations,records,ownerLocations,count};
}
function commit(plan){
 for(const [parent,keys]of plan.locations){
  const record=plan.records.get(parent);
  if(!record.array){for(const key of keys)remove(parent,key);continue;}
  // Define own data slots directly: native splice would consult page-owned
  // Array constructor/species and could invoke unrelated page code.
  let write=0;
  for(let read=0;read<record.length;read++)if(!keys.has(String(read))){
   if(write!==read)define(parent,String(write),{value:record.fields.get(String(read)),writable:true,enumerable:true,configurable:true});write++;
  }
  for(let index=write;index<record.length;index++)remove(parent,String(index));
  define(parent,'length',{value:write});
 }
}
function managerFor(view,json,descriptor){
 const manager={active:true,view,json,original:descriptor,subscribers:new Set(),proxy:null};
 manager.proxy=new ProxyType(descriptor.value,{apply(target,receiver,args){
  const result=apply(target,receiver,args);
  if(!manager.active)return result;
  const owners=[];for(const owner of manager.subscribers)if(!owner.documentExempt())append(owners,owner);
  if(!owners.length)return result;
  if(typeof args[1]==='function'){for(const owner of owners)owner.diagnostics.forwardedJSONRevivers++;return result;}
  try{
   if(typeof args[0]==='string'&&args[0].length>2*1024*1024)throw LIMIT;
   const entries=[];for(const owner of owners)for(const action of owner.actions)append(entries,{action,owner});
   const plan=planEdits(result,entries);
   if(plan?.count){
    // Accepted parse functions may return proxy graphs whose inspection can
    // navigate or disconnect an owner. The whole plan remains atomic.
    if(!manager.active)return result;
    for(const owner of owners)if(!apply(subscriberHas,manager.subscribers,[owner])||owner.documentExempt()||!manager.active)return result;
    commit(plan);for(const [owner,parents]of plan.ownerLocations){owner.diagnostics.editedJSONParses++;for(const keys of parents.values())owner.diagnostics.removedJSONLocations+=keys.size;}}
  }catch(error){for(const owner of owners){if(error===LIMIT)owner.diagnostics.jsonEditLimitReached=true;else owner.diagnostics.unavailableJSONEdits++;}}
  return result;
 }});
 define(json,'parse',{...descriptor,value:manager.proxy});manager.installed=getOwn(json,'parse');return manager;
}
/** One native parse per call, with data-only edits and exact descriptor ownership. */
export function installJSONEdits(view,actions,diagnostics,options={}){
 function documentExempt(){try{return options.isDocumentExempt?.()===true;}catch{return false;}}
 diagnostics.editedJSONParses=0;diagnostics.removedJSONLocations=0;diagnostics.jsonEditLimitReached=false;diagnostics.unavailableJSONEdits=0;diagnostics.forwardedJSONRevivers=0;
 const edits=actions.filter(action=>action.id==='json-edit');let manager,owner,active=true;
 if(edits.length)try{
  assert(edits.length<=16,'JSON-edit action limit');
  const jsonDescriptor=getOwn(view,'JSON'),json=jsonDescriptor?.value,descriptor=json&&getOwn(json,'parse');
  assert(json&&(typeof json==='object'||typeof json==='function')&&descriptor&&own(descriptor,'value')&&typeof descriptor.value==='function','JSON parse API unavailable');
  manager=managers.get(json);
  if(manager){assert(manager.active&&sameDescriptor(descriptor,manager.installed),'JSON parse ownership changed');assert([...manager.subscribers].reduce((n,item)=>n+item.actions.length,edits.length)<=16,'JSON-edit action limit');}
  else{manager=managerFor(view,json,descriptor);managers.set(json,manager);}
  owner={actions:edits,diagnostics,documentExempt};manager.subscribers.add(owner);diagnostics.installed+=edits.length;
 }catch{diagnostics.installationErrors++;}
 return {disconnect(){
  if(!active)return;active=false;if(!owner)return;
  manager.subscribers.delete(owner);owner.actions=[];
  if(manager.subscribers.size)return;
  manager.active=false;managers.delete(manager.json);
  try{if(getOwn(manager.view,'JSON')?.value===manager.json&&sameDescriptor(getOwn(manager.json,'parse'),manager.installed))define(manager.json,'parse',manager.original);}
  catch{diagnostics.installationErrors++;}
 }};
}
