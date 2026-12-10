import {createHash} from 'node:crypto';
import {compilePublicPageRules} from './public-page-rules.mjs';
import {compileEnhancedRules} from '../../Extensions/Enhanced/Resources/engine.js';
import {compilePageInterventions} from '../../Extensions/Enhanced/Resources/page-interventions.js';
import {validRuleLocale, validRuleLicense} from '../../Extensions/Enhanced/Resources/rule-metadata.js';

// Pure compilation shared by packaged and remotely delivered data. Importing
// this module never regenerates files or changes a published snapshot.
export function compileEnhancedData(source, locale, baseline) {
    if (!validRuleLocale(locale)) throw new Error('Unsupported published locale.');
    // Legacy coverage reports omit this field. Their existing CC3 feeds keep
    // their exact bytes; a compound-license locale must supply its full terms.
    const license = baseline.license ?? 'CC-BY-SA-3.0';
    if (!validRuleLicense(license, locale)) throw new Error('Invalid regional license declaration.');
    const text = new TextDecoder('utf-8',{fatal:true}).decode(source);
    if (text.includes('\0')) throw new Error('Invalid enhanced source.');
    const sha256 = createHash('sha256').update(source).digest('hex');
    if (sha256 !== baseline.advancedSHA256) throw new Error(locale+' advanced source digest differs from the baseline report');
    const compiled = compileEnhancedRules(text), lines = text.split(/\r?\n/);
    const count = lines.filter(x=>x.trim()&&!x.trim().startsWith('!')&&!x.trim().startsWith('[')).length;
    if (count !== compiled.rules.length+compiled.exceptions.length+compiled.cosmeticExceptions.length+compiled.elementHidingExceptions.length+compiled.unsupported.length)
        throw new Error(locale+' source record accounting mismatch');
    const page = compilePublicPageRules(text), pageLines = new Set(page.acceptedLines);
    const remaining = compiled.unsupported.filter(row=>!pageLines.has(row.line));
    if (count !== compiled.rules.length+compiled.exceptions.length+compiled.cosmeticExceptions.length+compiled.elementHidingExceptions.length+page.acceptedLines.length+remaining.length)
        throw new Error(locale+' combined source record accounting mismatch');
    if (compilePageInterventions(JSON.stringify(page.packet)).unsupported.length)
        throw new Error('Invalid generated MAIN data.');
    const storageCount = compiled.rules.filter(rule=>rule.selector===null).length;
    const domCount = compiled.rules.length-storageCount, pageInterventionKinds = {};
    for (const rule of page.packet.rules) for (const action of rule.interventions)
        pageInterventionKinds[action.id]=(pageInterventionKinds[action.id]??0)+1;
    const isolated = {schemaVersion:1,sourceFormat:'abp-extended',locale,sourceSHA256:sha256,license,sourceText:text};
    const coverage = {schemaVersion:1,sourceSHA256:sha256,sourceRecords:count,parserAcceptedDOMRules:domCount,parserAcceptedStorageRules:storageCount,
        parserAcceptedPageRules:page.acceptedLines.length,partialPageRules:page.partialLines.length,pageInterventionKinds,
        parsedGenericExceptions:compiled.exceptions.length,parsedCosmeticExceptions:compiled.cosmeticExceptions.length,parsedElementHidingExceptions:compiled.elementHidingExceptions.length,
        unsupported:remaining.map(x=>({...x,rule:lines[x.line-1]??''})),
        scope:'Parser accounting only. Partial page actions remain whole unsupported source records; intervention-kind counts also include those partial actions. Synthetic browser behavior is separate; real Safari and live-site coverage are unverified.'};
    return {isolated,main:page.packet,coverage};
}
