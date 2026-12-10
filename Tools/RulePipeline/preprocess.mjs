// Filter-list pre-parsing for the Safari target: `!#if` conditionals and
// `!#include` / ABP `%include owner:path%` directives.
// Syntax: https://github.com/gorhill/uBlock/wiki/Static-filter-syntax#pre-parsing-directives
import posixpath from 'node:path/posix';

// What Safari content blockers are. Unknown tokens evaluate false and are
// reported, so a new upstream condition never silently enables extension-only rules.
export const SAFARI_PROFILE = Object.freeze({
    env_mobile: true, env_safari: true, env_firefox: false, env_chromium: false, env_edge: false,
    env_mv3: false, ext_abp: false, ext_ublock: false, ext_ubol: false, ext_devbuild: false,
    cap_html_filtering: false, cap_user_stylesheet: true, adguard: false, adguard_app_ios: false,
    adguard_ext_safari: false, false: false
});

function evaluate(text, profile, unknown) {
    const tokens = text.match(/&&|\|\||[!()]|[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
    if (tokens.join('') !== text.replace(/\s+/g, '')) throw new Error(`conditionSyntax: ${text}`);
    let at = 0;
    const atom = () => {
        const token = tokens[at++];
        if (token === '!') return !atom();
        if (token === '(') {
            const value = or();
            if (tokens[at++] !== ')') throw new Error(`conditionSyntax: ${text}`);
            return value;
        }
        if (token === undefined || !/^[A-Za-z_]/.test(token)) throw new Error(`conditionSyntax: ${text}`);
        if (!Object.hasOwn(profile, token)) { unknown.add(token); return false; }
        return profile[token];
    };
    const and = () => { let value = atom(); while (tokens[at] === '&&') { at++; const other = atom(); value = value && other; } return value; };
    const or = () => { let value = and(); while (tokens[at] === '||') { at++; const other = and(); value = value || other; } return value; };
    const value = or();
    if (at !== tokens.length) throw new Error(`conditionSyntax: ${text}`);
    return value;
}

function includeTarget(name, current, abp) {
    const decoded = decodeURIComponent(name.trim());
    if (!decoded || /[:?#\\\0]/.test(decoded) || decoded.startsWith('/') ||
        decoded.split('/').some(part => part === '' || part === '.' || part === '..')) throw new Error(`unsafeInclude: ${name}`);
    const target = posixpath.normalize(abp ? decoded : posixpath.join(posixpath.dirname(current), decoded));
    if (target.startsWith('../') || target.startsWith('/')) throw new Error(`unsafeInclude: ${name}`);
    return target;
}

/**
 * Expands `roots` (paths inside one repository) into a single list.
 * `load(path)` returns the file text. Includes named in `skipIncludes` are dropped.
 * Returns the text, the files read, skipped includes and unknown condition tokens.
 */
export async function preprocess(roots, load, {profile = SAFARI_PROFILE, skipIncludes = []} = {}) {
    const out = [], files = new Map(), unknown = new Set(), skipped = [];
    async function visit(name, enabled, seen) {
        if (seen.includes(name) || seen.length >= 16) throw new Error(`includeCycle: ${[...seen, name].join(' > ')}`);
        const text = files.get(name) ?? await load(name);
        files.set(name, text);
        const stack = [];
        const active = () => enabled && stack.every(frame => frame.else ? !frame.value : frame.value);
        const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
        if (lines.at(-1) === '') lines.pop();
        for (const line of lines) {
            if (line.startsWith('!#if ')) {
                if (stack.length >= 16) throw new Error('conditionDepth');
                stack.push({value: evaluate(line.slice(5).trim(), profile, unknown), else: false});
                continue;
            }
            if (line.trim() === '!#else') {
                if (!stack.length || stack.at(-1).else) throw new Error(`unmatchedElse in ${name}`);
                stack.at(-1).else = true; continue;
            }
            if (line.trim() === '!#endif') {
                if (!stack.length) throw new Error(`unmatchedEndif in ${name}`);
                stack.pop(); continue;
            }
            const ubo = /^!#include\s+(.+?)\s*$/.exec(line), abp = /^%include ([^%]+)%\s*$/.exec(line);
            if (ubo || abp) {
                let value = (ubo ?? abp)[1];
                if (abp && value.includes(':')) value = value.slice(value.indexOf(':') + 1);
                const target = includeTarget(value, name, Boolean(abp));
                if (skipIncludes.includes(target)) skipped.push(target);
                else if (active()) await visit(target, true, [...seen, name]);
                continue;
            }
            if (active()) out.push(line);
        }
        if (stack.length) throw new Error(`unterminatedCondition in ${name}`);
    }
    for (const root of roots) await visit(root, true, []);
    return {text: out.join('\n') + '\n', files: [...files.keys()], skippedIncludes: skipped, unknownConditions: [...unknown].sort()};
}
