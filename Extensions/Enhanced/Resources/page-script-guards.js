import {safePattern,patternMatches} from './selectors.js';
const getOwn=Object.getOwnPropertyDescriptor,getPrototype=Object.getPrototypeOf,define=Object.defineProperty,own=Object.hasOwn,apply=Reflect.apply;
const paths=new Set(['document.createElement','document.getElementsByTagName','HTMLElement.prototype.insertBefore','admiral','decodeURI']);
const chunkPattern=String.raw`/[A-Z] .+chunks\/\d{4}\./`,inlinePattern=String.raw`/(?=^(?!.*\.js))/`;
function assert(value,message){if(!value)throw new Error(message);}
export function compileScriptGuard(value){
 assert(value&&['abort-current-script','abort-on-stack'].includes(value.id)&&Object.keys(value).length===3&&own(value,'path')&&own(value,'pattern'),'unsupported script guard fields');
 assert(paths.has(value.path),'unsupported guarded property');
 assert(typeof value.pattern==='string'&&value.pattern.length>0&&value.pattern.length<=512,'invalid script guard pattern');
 assert(value.id!=='abort-on-stack'||!value.pattern.startsWith('!'),'unsupported stack negation');
 let pattern;
 // These two pinned patterns have fixed, independently implemented predicates;
 // their lookaround/quantifier source never becomes an executable rule regex.
 if(value.id==='abort-on-stack'&&value.pattern===chunkPattern)pattern={kind:'chunk-stack'};
 else if(value.id==='abort-on-stack'&&value.pattern===inlinePattern)pattern={kind:'no-js-stack'};
 else pattern=value.pattern.startsWith('/')?safePattern(value.pattern):{kind:'literal',value:value.pattern};
 return {id:value.id,path:value.path.split('.'),pattern};
}
function inherited(object,key){for(let p=object,depth=0;p&&depth<32;p=getPrototype(p),depth++){const d=getOwn(p,key);if(d)return d;}}
function stackText(raw,documentURL){
 if(typeof raw!=='string'||raw.length>16384)return null;
 const lines=raw.split('\n');
 // Capture occurs directly in our getter/setter: remove only its own frame.
 const caller=lines.slice(/^Error\b/.test(lines[0])?2:1).map(line=>/^\s*at\b/.test(line)?line:line.replace(/^([^@]*?)@/,'$1 ')).join('\t');
 const location=documentURL.split('#')[0];
 return ('stackDepth:'+Math.max(0,lines.length-2)+'\t'+caller).split(location+':').join('inlineScript:').replace(/:(\d+):\d+(?=\)?(?:\t|$))/g,':$1:1');
}
function matchesStack(pattern,stack){
 if(pattern.kind==='no-js-stack')return !stack.includes('.js');
 if(pattern.kind==='chunk-stack'){
  const prefix=/[A-Z] /.exec(stack);if(!prefix)return false;
  return /chunks\/[0-9]{4}\./.test(stack.slice(prefix.index+3));
 }
 return patternMatches(pattern,stack);
}
/** Reversible, fixed property guards. No page or remote script is compiled. */
export function installScriptGuards(view,actions,diagnostics,options={}){
 function documentExempt(){try{return options.isDocumentExempt?.()===true;}catch{return false;}}
 diagnostics.abortedScripts=0;diagnostics.scriptGuardLimitReached=false;
 const guards=actions.filter(a=>['abort-current-script','abort-on-stack'].includes(a.id)),restores=[];
 let active=true;
 if(!guards.length)return {disconnect(){active=false;}};
 if(guards.length>256){diagnostics.scriptGuardLimitReached=true;return {disconnect(){active=false;}};}
 let document,NativeError,NativeReferenceError,currentGetter,textGetter,getAttribute;
 try{
  document=view.document;NativeError=getOwn(view,'Error')?.value;NativeReferenceError=getOwn(view,'ReferenceError')?.value;
  const NodeType=getOwn(view,'Node')?.value,ElementType=getOwn(view,'Element')?.value;
  assert(typeof NodeType==='function'&&typeof ElementType==='function'&&typeof NativeError==='function'&&typeof NativeReferenceError==='function','script API unavailable');
  currentGetter=inherited(document,'currentScript')?.get;textGetter=inherited(NodeType.prototype,'textContent')?.get;getAttribute=ElementType.prototype.getAttribute;
 }catch{diagnostics.installationErrors++;return {disconnect(){active=false;}};}
 const grouped=new Map();for(const action of guards){const path=action.path.join('.');if(!grouped.has(path))grouped.set(path,[]);grouped.get(path).push(action);}
 for(const [path,group] of grouped)try{
  assert(typeof currentGetter==='function'&&typeof textGetter==='function','script API unavailable');
  const parts=path.split('.'),key=parts.pop();let object=view;
  for(const part of parts){if(object===view&&part==='document')object=document;else {const descriptor=inherited(object,part);assert(descriptor&&own(descriptor,'value')&&descriptor.value,'unavailable guarded parent');object=descriptor.value;}}
  const original=getOwn(object,key),descriptor=original??inherited(getPrototype(object),key);
  assert(original?.configurable!==false,'guarded property is not configurable');
  let stored=descriptor?.value,written=false;const data=!descriptor||own(descriptor,'value');
  function check(rawStack){
   if(!active||documentExempt())return;
   for(const action of group){
    let match=false;
    if(action.id==='abort-current-script'){
     const script=apply(currentGetter,document,[]);
     if(script){const content=apply(textGetter,script,[]),src=apply(getAttribute,script,['src'])??'';
      if(content.length<=131072&&src.length<=32768)match=patternMatches(action.pattern,content)||Boolean(src&&patternMatches(action.pattern,src));
     }
    }else{const stack=stackText(rawStack,view.location.href);if(stack!==null)match=matchesStack(action.pattern,stack);}
    if(match&&!documentExempt()&&active){diagnostics.abortedScripts++;throw new NativeReferenceError('QuietBrowse blocked a matching script access.');}
   }
  }
  const needsStack=group.some(a=>a.id==='abort-on-stack');
  const get=function(){check(needsStack?new NativeError().stack:undefined);return data?stored:descriptor.get?apply(descriptor.get,this,[]):undefined;};
  const set=data?descriptor?.writable===false?undefined:function(value){check(needsStack?new NativeError().stack:undefined);if(this!==object){define(this,key,{configurable:true,enumerable:true,writable:true,value});return;}stored=value;written=true;}:descriptor.set?function(value){check(needsStack?new NativeError().stack:undefined);apply(descriptor.set,this,[value]);}:undefined;
  define(object,key,{configurable:true,enumerable:descriptor?.enumerable??true,get,set});
  restores.push(()=>{const current=getOwn(object,key);if(current?.get!==get||current?.set!==set)return;if(original)define(object,key,data?{...original,value:stored}:original);else if(written)define(object,key,{configurable:true,enumerable:true,writable:true,value:stored});else delete object[key];});
  diagnostics.installed+=group.length;
 }catch{diagnostics.installationErrors++;}
 return {disconnect(){if(!active)return;active=false;for(const restore of restores.reverse())try{restore();}catch{diagnostics.installationErrors++;}}};
}
