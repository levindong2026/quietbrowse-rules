#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {lstat, readFile, realpath, mkdir, mkdtemp, writeFile, rename, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compileEnhancedData} from './lib/enhanced-rule-data.mjs';
import {validRuleLocale} from '../Extensions/Enhanced/Resources/rule-metadata.js';

const hash = bytes=>createHash('sha256').update(bytes).digest('hex');
const exactKeys = (value, keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(',');
async function boundedFile(root,name,maximum) {
    const filename=path.join(root,name), stat=await lstat(filename), actual=await realpath(filename);
    if(!stat.isFile()||stat.isSymbolicLink()||!actual.startsWith(root+path.sep)||stat.size>maximum)throw new Error('Unsafe or oversized input '+name);
    const bytes=await readFile(filename);if(bytes.length>maximum)throw new Error('Oversized input '+name);return bytes;
}
async function resolvedNewPath(filename) {
    let ancestor=path.resolve(filename);const suffix=[];
    while(true)try{return path.join(await realpath(ancestor),...suffix.reverse());}
    catch(error){if(error.code!=='ENOENT'||path.dirname(ancestor)===ancestor)throw error;suffix.push(path.basename(ancestor));ancestor=path.dirname(ancestor);}
}

// This producer deliberately has no signing operation. The caller independently
// reviews the final bytes and signs the resulting payload with the existing pin.
export async function buildRemoteExtra({inputDirectory,outputDirectory,origin,locale,version,publishedAt}) {
    if(!validRuleLocale(locale)||typeof version!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(version))throw new Error('Invalid locale or version.');
    const parsed=new URL(origin);
    if(origin!==parsed.origin||parsed.protocol!=='https:'||parsed.hostname!=='quietbrowse-api.levingpt.com')throw new Error('Expected exact owned HTTPS origin.');
    if(typeof publishedAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(publishedAt)||!Number.isFinite(Date.parse(publishedAt)))throw new Error('Invalid publication time.');
    if(!path.isAbsolute(outputDirectory))throw new Error('Output must be a new absolute directory.');
    try{await lstat(outputDirectory);throw new Error('Output already exists.');}catch(error){if(error.code!=='ENOENT')throw error;}
    const root=await realpath(inputDirectory), destination=await resolvedNewPath(outputDirectory);
    if(destination===root||destination.startsWith(root+path.sep)||root.startsWith(destination+path.sep))throw new Error('Input/output overlap.');
    const input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await boundedFile(root,'manifest-payload.json',65536)));
    if(!exactKeys(input,['schemaVersion','version','publishedAt','locale','shards'])||input.schemaVersion!==1||input.locale!==locale||input.version===version||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.version)||!Array.isArray(input.shards)||input.shards.length!==4)throw new Error('Invalid source manifest or reused version.');
    const source=await boundedFile(root,'advanced.txt',512*1024);
    const baseline=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await boundedFile(root,'coverage.json',1024*1024)));
    const data=compileEnhancedData(source,locale,baseline);
    if(data.coverage.sourceRecords>10000)throw new Error('Too many enhanced source records.');
    const bundle={schemaVersion:1,engineABI:1,locale,version,...data};
    const extra=Buffer.from(JSON.stringify(bundle)+'\n');
    if(extra.length>1024*1024)throw new Error('Enhanced bundle exceeds delivery limit.');
    const files=new Map([['extra.json',extra]]), shards=[];
    for(const index of [1,2,3,4]) {
        const matches=input.shards.filter(x=>x.index===index), shard=matches[0];
        if(matches.length!==1||!exactKeys(shard,['index','url','sha256','byteCount','ruleCount'])||shard.url!==`${origin}/v1/rules/${input.version}/rules-${index}.json`||
            !Number.isSafeInteger(shard.byteCount)||shard.byteCount<2||!Number.isSafeInteger(shard.ruleCount)||shard.ruleCount<0||!/^[a-f0-9]{64}$/.test(shard.sha256))throw new Error('Invalid native descriptor.');
        const bytes=await boundedFile(root,`rules-${index}.json`,25*1024*1024), rules=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
        if(bytes.length!==shard.byteCount||hash(bytes)!==shard.sha256||!Array.isArray(rules)||rules.length!==shard.ruleCount)throw new Error('Native shard content mismatch.');
        files.set(`rules-${index}.json`,bytes);shards.push({...shard,url:`${origin}/v1/rules/${version}/rules-${index}.json`});
    }
    const manifest={schemaVersion:2,version,publishedAt,locale,shards,enhanced:{url:`${origin}/v2/rules/${version}/extra.json`,sha256:hash(extra),byteCount:extra.length,engineABI:1}};
    files.set('manifest-payload.json',Buffer.from(JSON.stringify(manifest)+'\n'));
    await mkdir(path.dirname(outputDirectory),{recursive:true});
    const staging=await mkdtemp(path.join(path.dirname(outputDirectory),'.quietbrowse-remote-extra-'));
    try{for(const [name,bytes]of files)await writeFile(path.join(staging,name),bytes,{flag:'wx'});await rename(staging,outputDirectory);}
    catch(error){await rm(staging,{recursive:true,force:true});throw error;}
    return {locale,version,fileCount:files.size,enhancedSHA256:hash(extra),enhancedByteCount:extra.length,sourceRecords:data.coverage.sourceRecords,
        wholeUnsupported:data.coverage.unsupported.length,partialPageRules:data.coverage.partialPageRules};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
    const args=process.argv.slice(2), keys=['--input','--output','--origin','--locale','--version','--published-at'];
    const options={};let valid=args.length===12;
    for(let i=0;i<args.length;i+=2){if(!keys.includes(args[i])||Object.hasOwn(options,args[i])||typeof args[i+1]!=='string'){valid=false;break;}options[args[i]]=args[i+1];}
    if(!valid){console.error('Usage: build_remote_extra.mjs --input <directory> --output <new absolute directory> --origin <owned HTTPS origin> --locale en|zh|de|fr|it --version <fresh version> --published-at <UTC seconds>');process.exitCode=1;}
    else try{console.log(JSON.stringify(await buildRemoteExtra({inputDirectory:options['--input'],outputDirectory:options['--output'],origin:options['--origin'],locale:options['--locale'],version:options['--version'],publishedAt:options['--published-at']})));}
    catch(error){console.error(error.message);process.exitCode=1;}
}
