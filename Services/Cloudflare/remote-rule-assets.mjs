import {createHash, createPublicKey, verify} from 'node:crypto';
import {validRuleLocale, validRuleLicense} from '../../Extensions/Enhanced/Resources/rule-metadata.js';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const keys=(value,expected)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...expected].sort().join(',');
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const integer=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
function json(bytes,limit) {
    if(bytes.byteLength>limit)throw new Error('Oversized remote rule data.');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
function base64(value,size,exact=false) {
    if(typeof value!=='string'||value.length>Math.ceil(size/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw new Error('Invalid remote encoding.');
    const bytes=Buffer.from(value,'base64');
    if(bytes.length>size||exact&&bytes.length!==size||bytes.toString('base64')!==value)throw new Error('Invalid remote encoding.');
    return bytes;
}

export function inspectRemoteEnvelope(bytes,publicKey,{origin,locale=null,version=null}={}) {
    const envelope=json(bytes,128*1024);
    if(!keys(envelope,['payload','signature']))throw new Error('Invalid remote envelope.');
    const payload=base64(envelope.payload,65536),signature=base64(envelope.signature,64,true);
    const key=base64(Buffer.from(publicKey).toString('utf8').trim(),32,true);
    if(!verify(null,payload,createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),key]),format:'der',type:'spki'}),signature))throw new Error('Invalid remote signature.');
    const m=json(payload,65536);
    if(!keys(m,['schemaVersion','version','publishedAt','locale','shards','enhanced'])||m.schemaVersion!==2||!validRuleLocale(m.locale)||
        locale!==null&&m.locale!==locale||typeof m.version!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(m.version)||version!==null&&m.version!==version||
        typeof m.publishedAt!=='string'||!Number.isFinite(Date.parse(m.publishedAt))||!Array.isArray(m.shards)||m.shards.length!==4)throw new Error('Invalid remote manifest.');
    for(const index of [1,2,3,4]) {
        const found=m.shards.filter(x=>x?.index===index),s=found[0];
        if(found.length!==1||!keys(s,['index','url','sha256','byteCount','ruleCount'])||s.url!==`${origin}/v1/rules/${m.version}/rules-${index}.json`||!hex(s.sha256)||!integer(s.byteCount,2,25*1024*1024)||!integer(s.ruleCount,0,150000))throw new Error('Invalid remote native descriptor.');
    }
    const e=m.enhanced;
    if(!keys(e,['url','sha256','byteCount','engineABI'])||e.url!==`${origin}/v2/rules/${m.version}/extra.json`||!hex(e.sha256)||!integer(e.byteCount,2,1024*1024)||e.engineABI!==1)throw new Error('Invalid remote Extra descriptor.');
    return m;
}

export function inspectRemoteBundle(bytes,m) {
    if(bytes.length!==m.enhanced.byteCount||hash(bytes)!==m.enhanced.sha256)throw new Error('Remote Extra content mismatch.');
    const b=json(bytes,1024*1024);
    if(!keys(b,['schemaVersion','engineABI','locale','version','isolated','main','coverage'])||b.schemaVersion!==1||b.engineABI!==1||b.engineABI!==m.enhanced.engineABI||b.locale!==m.locale||b.version!==m.version)throw new Error('Invalid remote Extra identity.');
    const s=b.isolated,c=b.coverage;
    if(!keys(s,['schemaVersion','sourceFormat','locale','sourceSHA256','license','sourceText'])||s.schemaVersion!==1||s.sourceFormat!=='abp-extended'||s.locale!==b.locale||!validRuleLicense(s.license,b.locale)||typeof s.sourceText!=='string'||s.sourceText.includes('\0')||Buffer.byteLength(s.sourceText)>512*1024||!hex(s.sourceSHA256)||hash(Buffer.from(s.sourceText))!==s.sourceSHA256)throw new Error('Invalid remote isolated data.');
    const count=s.sourceText.split(/\r?\n/).filter(x=>x.trim()&&!x.trim().startsWith('!')&&!x.trim().startsWith('[')).length;
    if(count>10000||!keys(b.main,['schemaVersion','rules'])||b.main.schemaVersion!==1||!Array.isArray(b.main.rules)||b.main.rules.length>10000||
        !c||c.sourceRecords!==count)throw new Error('Invalid remote accounting.');
    // The staging producer additionally recompiles both planes using the exact
    // shipped parsers. This bounded server check never executes rule data.
    return b;
}
