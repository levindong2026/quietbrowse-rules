import {safePattern,patternMatches} from './selectors.js';
const own=Object.hasOwn, getOwn=Object.getOwnPropertyDescriptor, getPrototype=Object.getPrototypeOf, define=Object.defineProperty, apply=Reflect.apply;
const toString=String,NativeTypeError=TypeError;
function stringArgument(value){if(typeof value==='symbol')throw new NativeTypeError('Cannot convert a Symbol value to a string');return toString(value);}
function byteString(value){const text=stringArgument(value);for(let i=0;i<text.length;i++)if(text.charCodeAt(i)>255)throw new NativeTypeError('Value is not a ByteString');return text;}
function assert(value,message){if(!value)throw new Error(message);}
function keys(value,required,optional=[]){assert(value&&typeof value==='object'&&!Array.isArray(value)&&required.every(k=>own(value,k))&&Object.keys(value).every(k=>required.includes(k)||optional.includes(k)),'unsupported hook fields');}
function pattern(value){assert(typeof value==='string'&&value.length>0&&value.length<=512,'invalid hook pattern');return value.startsWith('/')?safePattern(value):{kind:'literal',value};}
export function compileRequestHook(value){
 if(value?.id==='prevent-addEventListener'){
  keys(value,['id','event','handler']);return {id:value.id,event:pattern(value.event),handler:pattern(value.handler)};
 }
 keys(value,['id','conditions','responseBody']);assert(value.id==='prevent-xhr','unsupported request hook');assert(['empty','object','array'].includes(value.responseBody),'unsupported response');
 assert(Array.isArray(value.conditions)&&value.conditions.length>0&&value.conditions.length<=8,'invalid conditions');
 return {id:value.id,responseBody:value.responseBody,conditions:value.conditions.map(input=>{
  keys(input,['property','pattern'],['negated','regex']);assert(['url','method'].includes(input.property),'unsupported XHR property');
  assert(input.negated===undefined||typeof input.negated==='boolean','invalid negation');assert(input.regex===undefined||typeof input.regex==='boolean','invalid pattern mode');
  assert(typeof input.pattern==='string'&&input.pattern.length>0&&input.pattern.length<=512,'invalid request pattern');
  const compiled=input.regex===true?pattern(input.pattern):{kind:'literal',value:input.pattern};assert(input.regex!==true||compiled.kind==='regex','invalid regular expression');
  return {property:input.property,pattern:compiled,negated:input.negated??false};
 })};
}

/** Fixed browser adapters; rule data is never source code, a log or a request archive. */
export function installRequestHooks(view,actions,diagnostics,options={}){
 function documentExempt(){try{return options.isDocumentExempt?.()===true;}catch{return false;}}
 diagnostics.blockedXHR=0;diagnostics.cancelledXHR=0;diagnostics.blockedEventListeners=0;diagnostics.requestLimitReached=false;
 const restores=[],pending=new Set();let active=true;
 function replace(owner,key,value){
  const previous=getOwn(owner,key);assert(!previous?.get&&!previous?.set&&previous?.configurable!==false,'unmodifiable API');
  define(owner,key,{...(previous??{configurable:true,enumerable:true,writable:true}),value});
  restores.push(()=>{if(getOwn(owner,key)?.value===value){if(previous)define(owner,key,previous);else delete owner[key];}});
 }
 const xhrActions=actions.filter(x=>x.id==='prevent-xhr');
 if(xhrActions.length)try{
  const Native=getOwn(view,'XMLHttpRequest')?.value;assert(typeof Native==='function','XHR API unavailable');
  const proto=Native.prototype, states=new WeakMap();
  const native={open:proto.open,send:proto.send,abort:proto.abort,headers:proto.getAllResponseHeaders,header:proto.getResponseHeader,setHeader:proto.setRequestHeader};
  const getters=Object.fromEntries(['readyState','status','statusText','responseURL','response','responseText','responseXML','responseType'].map(k=>[k,getOwn(proto,k)?.get]));
  assert(Object.values(native).every(x=>typeof x==='function')&&Object.values(getters).every(x=>typeof x==='function'),'XHR API unavailable');
  const typeSet=getOwn(proto,'responseType').set,dispatch=view.EventTarget.prototype.dispatchEvent;
  const isView=ArrayBuffer.isView;
  const bodyBrands=[['Node','nodeType','get',true],['Blob','size','get'],['FormData','has','value'],['URLSearchParams','has','value'],['ArrayBuffer','byteLength','get']].map(([name,key,kind,documentOnly])=>{
   const type=getOwn(view,name)?.value,prototype=type&&getOwn(type,'prototype')?.value;
   return {operation:prototype&&getOwn(prototype,key)?.[kind],args:kind==='get'?[]:[''],documentOnly};
  }).filter(check=>typeof check.operation==='function');
  function convertBody(body){
   if(body===null||body===undefined)return body;
   if(typeof body==='object'){
    if(isView(body))return body;
    // Native read-only operations validate internal platform brands across
    // realms. Prototype inheritance and @@toStringTag are not brand evidence.
    for(const check of bodyBrands)try{const value=apply(check.operation,body,check.args);if(!check.documentOnly||value===9)return body;}catch{}
   }
   // XMLHttpRequest's unknown union members become USVString at the binding
   // boundary, before request state checks. Preserve conversion effects/errors.
   return stringArgument(body);
  }
  const schedule=view.setTimeout,cancel=view.clearTimeout;
  const current=s=>states.get(s.x)===s;
  const emit=(s,name)=>{if(current(s))apply(dispatch,s.x,[name==='readystatechange'?new view.Event(name):new view.ProgressEvent(name)]);};
  function abort(s){
   if(!s||!s.mock)return;
   if(s.timer!==undefined){apply(cancel,view,[s.timer]);s.timer=undefined;}
   pending.delete(s);apply(native.abort,s.x,[]);
   if(s.sending&&s.phase!==4){s.phase=4;s.failed=true;diagnostics.cancelledXHR++;emit(s,'readystatechange');emit(s,'abort');emit(s,'loadend');}
   s.sending=false;s.phase=0;
  }
  function response(s){
   const type=apply(getters.responseType,s.x,[]);
   if(type===''||type==='text')return s.phase===4&&!s.failed?s.body:'';
   if(s.phase!==4||s.failed)return null;
   if(type==='json')return s.json;
   if(type==='arraybuffer'){
    if(s.binary===undefined){const bytes=new view.Uint8Array(s.body.length);for(let i=0;i<s.body.length;i++)bytes[i]=s.body.charCodeAt(i);s.binary=bytes.buffer;}
    return s.binary;
   }
   if(type==='blob')return s.binary??(s.binary=new view.Blob([s.body],{type:s.mime}));
   return null;
  }
  function finish(s){
   s.timer=undefined;if(!active||!current(s)||!s.sending)return;
   const phases=s.async?(s.body.length?[2,3,4]:[2,4]):[4];
   for(const phase of phases){s.phase=phase;emit(s,'readystatechange');if(!current(s)||!s.sending)return;}
   pending.delete(s);s.sending=false;emit(s,'load');if(current(s))emit(s,'loadend');
  }
  class FilteredXHR extends Native{
   open(...args){
    apply(getters.readyState,this,[]);
    if(args.length<2)return apply(native.open,this,args);
    const converted=[byteString(args[0]),stringArgument(args[1])];
    if(args.length>2)converted.push(args[2]===undefined?true:!!args[2]);
    for(let i=3;i<args.length;i++)converted.push(i<5?(args[i]==null?null:stringArgument(args[i])):args[i]);
    const old=states.get(this);
    let action,url;
    if(active)try{
     const values={method:converted[0].toUpperCase(),url:converted[1]};
     action=xhrActions.find(a=>a.conditions.every(c=>values[c.property].length<=32768&&patternMatches(c.pattern,values[c.property])!==c.negated));
     if(action){const parsed=new view.URL(converted[1],view.document.baseURI);parsed.hash='';url=parsed.href;}
    }catch{diagnostics.uninspectableRequests++;}
    if(action)states.set(this,{x:this,action,url,async:converted[2]!==false,mock:false,sending:false,phase:1});else states.delete(this);
    const notifyOpened=old?.mock&&old.phase!==1&&apply(getters.readyState,this,[])===1;
    let result;
    try{result=apply(native.open,this,converted);}catch(error){if(old)states.set(this,old);else states.delete(this);throw error;}
    if(old?.timer!==undefined)apply(cancel,view,[old.timer]);pending.delete(old);
    // A mock never set the native send flag; its underlying object can still be
    // OPENED after logical completion. Emit only that missing native transition.
    if(notifyOpened)apply(dispatch,this,[new view.Event('readystatechange')]);return result;
   }
   send(...args){
    const s=states.get(this);if(!active||!s)return apply(native.send,this,args);
    const body=convertBody(args[0]);
    // Unknown union conversion may navigate. Do not convert it a second time.
    const exempt=documentExempt(),converted=args.length?[body,...args.slice(1)]:args;
    if(!active||!current(s))return apply(native.send,this,converted);
    if(exempt){states.delete(this);return apply(native.send,this,converted);}
    if(apply(getters.readyState,this,[])!==1||s.sending||s.mock)throw new view.DOMException('The object is in an invalid state.','InvalidStateError');
    if(pending.size>=128){diagnostics.requestLimitReached=true;states.delete(this);return apply(native.send,this,converted);}
    s.mock=true;s.sending=true;s.failed=false;s.phase=1;
    s.body=s.action.responseBody==='object'?'{}':s.action.responseBody==='array'?'[]':'';
    s.json=s.action.responseBody==='object'?{}:s.action.responseBody==='array'?[]:null;s.mime=s.action.responseBody==='empty'?'text/plain':'application/json';
    pending.add(s);diagnostics.blockedXHR++;if(s.async)emit(s,'loadstart');
    if(!s.sending||!current(s))return;
    if(s.async)s.timer=apply(schedule,view,[()=>finish(s),0]);else finish(s);
   }
   abort(){const s=states.get(this);if(s?.mock)return abort(s);return apply(native.abort,this,[]);}
   get readyState(){const s=states.get(this);return s?.mock?s.phase:apply(getters.readyState,this,[]);}
   get status(){const s=states.get(this);return s?.mock?(s.phase>=2&&!s.failed?200:0):apply(getters.status,this,[]);}
   get statusText(){const s=states.get(this);return s?.mock?(s.phase>=2&&!s.failed?'OK':''):apply(getters.statusText,this,[]);}
   get responseURL(){const s=states.get(this);return s?.mock?(s.phase>=2&&!s.failed?s.url:''):apply(getters.responseURL,this,[]);}
   get response(){const s=states.get(this);return s?.mock?response(s):apply(getters.response,this,[]);}
   get responseText(){const s=states.get(this);if(!s?.mock)return apply(getters.responseText,this,[]);const type=apply(getters.responseType,this,[]);if(type!==''&&type!=='text')throw new view.DOMException('Invalid response type.','InvalidStateError');return response(s);}
   get responseXML(){const s=states.get(this);if(!s?.mock)return apply(getters.responseXML,this,[]);const type=apply(getters.responseType,this,[]);if(type!==''&&type!=='document')throw new view.DOMException('Invalid response type.','InvalidStateError');return null;}
   get responseType(){return apply(getters.responseType,this,[]);}
   set responseType(value){const s=states.get(this);if(s?.mock&&s.phase>=3)throw new view.DOMException('The object is in an invalid state.','InvalidStateError');apply(typeSet,this,[value]);}
   getAllResponseHeaders(){const s=states.get(this);return s?.mock?(s.phase>=2&&!s.failed?'content-type: '+s.mime+'\r\n':''):apply(native.headers,this,[]);}
   getResponseHeader(...args){const s=states.get(this);if(!s?.mock)return apply(native.header,this,args);if(!args.length)throw new NativeTypeError('A header name is required');const name=byteString(args[0]);return s.phase>=2&&!s.failed&&name.toLowerCase()==='content-type'?s.mime:null;}
   setRequestHeader(...args){const s=states.get(this);if(s?.mock)throw new view.DOMException('The object is in an invalid state.','InvalidStateError');return apply(native.setHeader,this,args);}
  }
  replace(view,'XMLHttpRequest',FilteredXHR);restores.push(()=>{for(const s of [...pending])abort(s);});diagnostics.installed+=xhrActions.length;
 }catch{diagnostics.installationErrors++;}
 const listenerActions=actions.filter(x=>x.id==='prevent-addEventListener');
 if(listenerActions.length)try{
  const proto=view.EventTarget.prototype,original=proto.addEventListener,toText=view.Function.prototype.toString;
  function wrapper(...args){
   const [type,listener]=args;
   let blocked=false;
   if(active&&!documentExempt()&&this instanceof view.EventTarget&&typeof type==='string'&&type.length<=512&&listener){
    const candidates=listenerActions.filter(a=>patternMatches(a.event,type));
    if(candidates.length)try{
     let callback=listener;
     if(typeof listener==='object')for(let owner=listener,depth=0;owner&&depth<16;owner=getPrototype(owner),depth++){
      const descriptor=getOwn(owner,'handleEvent');if(descriptor){callback=descriptor.value;break;}
     }
     if(typeof callback==='function'){const source=apply(toText,callback,[]);blocked=source.length<=32768&&candidates.some(a=>patternMatches(a.handler,source));}
    }catch{}
   }
   if(blocked&&!documentExempt()&&active){apply(original,this,['',null]);diagnostics.blockedEventListeners++;return;}
   return apply(original,this,args);
  }
  replace(proto,'addEventListener',wrapper);diagnostics.installed+=listenerActions.length;
 }catch{diagnostics.installationErrors++;}
 return {disconnect(){if(!active)return;active=false;for(const restore of restores.reverse())try{restore();}catch{diagnostics.installationErrors++;}}};
}
