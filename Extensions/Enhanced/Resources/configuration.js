export const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export function validStoragePolicy(value) {
    return exactKeys(value, ['local','session','cookie']) && Object.values(value).every(x => typeof x === 'boolean');
}
import {validRuleLocale} from './rule-metadata.js';
export {validRuleLocale} from './rule-metadata.js';
export function validConfiguration(value) {
    const keys = ['schemaVersion','preferenceEnabled','websitePermission','storagePolicy','engineVersion'];
    return (exactKeys(value, keys) || (exactKeys(value, [...keys,'ruleLocale']) && validRuleLocale(value.ruleLocale))) &&
        value.schemaVersion === 1 && typeof value.preferenceEnabled === 'boolean' && value.websitePermission === 'unverified' &&
        typeof value.engineVersion === 'string' && value.engineVersion.length <= 64 && validStoragePolicy(value.storagePolicy);
}
export function validPreferences(value) {
    return exactKeys(value, ['schemaVersion','enabled','storagePolicy']) && value.schemaVersion === 1 &&
        typeof value.enabled === 'boolean' && validStoragePolicy(value.storagePolicy);
}
