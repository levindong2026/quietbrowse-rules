const MAX_SELECTOR = 2048;
const MAX_DEPTH = 8;
const MAX_SEQUENCE_TEXT = 32768;

// ECMAScript \s is WhiteSpace plus LineTerminator, not Unicode White_Space.
function jsWhitespace(code) {
    return (code >= 0x9 && code <= 0xd) || code === 0x20 || code === 0xa0 || code === 0x1680 ||
        (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029 ||
        code === 0x202f || code === 0x205f || code === 0x3000 || code === 0xfeff;
}
function literalFailure(text) {
    const failure = Array(text.length).fill(0);
    for (let at = 1, matched = 0; at < text.length; at++) {
        while (matched && text[at] !== text[matched]) matched = failure[matched - 1];
        if (text[at] === text[matched]) matched++;
        failure[at] = matched;
    }
    return failure;
}
function whitespaceSequence(source, flags) {
    // Deliberately only two nonempty, unescaped, non-whitespace literal pieces,
    // exactly one \s*, and no flags. General regex admission is unchanged.
    const at = source.indexOf('\\s*');
    if (flags || at <= 0 || at !== source.lastIndexOf('\\s*') || at + 3 >= source.length) return null;
    const prefix = source.slice(0, at), suffix = source.slice(at + 3);
    for (const part of [prefix,suffix]) for (let i = 0; i < part.length; i++) {
        const code = part.charCodeAt(i);
        if (code < 32 || code === 127 || jsWhitespace(code) || '\\^$.*+?()[]{}|/'.includes(part[i])) return null;
    }
    return {prefix,suffix,prefixFailure:literalFailure(prefix),suffixFailure:literalFailure(suffix)};
}
function literalEnds(text, literal, failure, accept) {
    for (let at = 0, matched = 0; at < text.length; at++) {
        while (matched && text[at] !== literal[matched]) matched = failure[matched - 1];
        if (text[at] === literal[matched]) matched++;
        if (matched === literal.length) {
            if (accept(at + 1)) return true;
            matched = failure[matched - 1];
        }
    }
    return false;
}
function sequenceMatches(sequence, text) {
    if (typeof text !== 'string' || text.length > MAX_SEQUENCE_TEXT) return false;
    const ends = new Uint8Array(text.length + 1);
    literalEnds(text,sequence.prefix,sequence.prefixFailure,end => { ends[end] = 1; return false; });
    return literalEnds(text,sequence.suffix,sequence.suffixFailure,end => {
        let start = end - sequence.suffix.length;
        // A suffix starts with a non-whitespace literal. Each preceding whitespace
        // run can therefore be traversed only once across all suffix candidates.
        while (start > 0 && jsWhitespace(text.charCodeAt(start - 1))) start--;
        return ends[start] === 1;
    });
}

export function safePattern(input) {
    if (typeof input !== 'string' || input.length > 512) throw new Error('invalid text pattern');
    if (input.startsWith('/') && input.lastIndexOf('/') > 0) {
        const end = input.lastIndexOf('/'), source = input.slice(1, end), flags = input.slice(end + 1);
        if (!/^[imu]*$/.test(flags) || new Set(flags).size !== flags.length) throw new Error('unsupported regex flags');
        const sequence = whitespaceSequence(source,flags);
        if (sequence) return {kind:'regex',source,flags,whitespaceSequence:sequence};
        // Remote data may not introduce backreferences, lookarounds, or unbounded nested searches.
        const plain = source.replace(/\\./g, 'x').replace(/\[(?:\\.|[^\]\\])*\]/g, 'x');
        if (/\\[1-9]|\(\?[=!<]/.test(source) || /\)[+*{]|[+*].*[+*]|\{\d{4}/.test(plain)
            || (/[+*]/.test(plain) && !source.startsWith('^'))) throw new Error('unbounded text regex');
        new RegExp(source, flags);
        return {kind: 'regex', source, flags};
    }
    return {kind: 'literal', value: unquote(input)};
}
function unquote(text) {
    if (text.startsWith('"') && text.endsWith('"')) return JSON.parse(text);
    if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/\\(['\\])/g, '$1');
    return text;
}
function splitGroups(text) {
    let quote = '', escaped = false, bracket = 0, paren = 0, start = 0;
    const groups = [];
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (escaped) { escaped = false; continue; }
        if (c === '\\') { escaped = true; continue; }
        if (quote) { if (c === quote) quote = ''; continue; }
        const extended = !bracket && /^:(?:has-text|contains|-abp-contains|-abp-properties)\(/i.exec(text.slice(i));
        if (extended) { i = argumentEnd(text, i + extended[0].length, true); continue; }
        if (c === '"' || c === "'") { quote = c; continue; }
        if (c === '[') bracket++;
        if (c === ']') bracket--;
        if (!bracket) { if (c === '(') paren++; if (c === ')') paren--; }
        if (bracket < 0 || paren < 0) throw new Error('unbalanced selector');
        if (c === ',' && !bracket && !paren) { groups.push(text.slice(start, i)); start = i + 1; }
    }
    if (quote || bracket || paren || escaped) throw new Error('unbalanced selector');
    groups.push(text.slice(start));
    if (groups.some(x => !x.trim())) throw new Error('empty selector');
    return groups;
}
function argumentEnd(text, start, textMode = false) {
    let first = start; while (/\s/.test(text[first] ?? '') && first < text.length) first++;
    if (textMode && text[first] === '/') {
        let escaped = false, bracket = false;
        for (let i = first + 1; i < text.length; i++) {
            const c = text[i];
            if (escaped) { escaped = false; continue; }
            if (c === '\\') { escaped = true; continue; }
            if (c === '[') bracket = true;
            if (c === ']') bracket = false;
            if (c === '/' && !bracket) {
                let end = i + 1; while (/[a-z]/i.test(text[end] ?? '') && end < text.length) end++;
                while (/\s/.test(text[end] ?? '') && end < text.length) end++;
                if (text[end] !== ')') throw new Error('invalid regex argument');
                return end;
            }
        }
        throw new Error('unclosed regex argument');
    }
    if (textMode && (text[first] === '"' || text[first] === "'")) {
        let escaped = false;
        for (let i = first + 1; i < text.length; i++) {
            if (escaped) { escaped = false; continue; }
            if (text[i] === '\\') { escaped = true; continue; }
            if (text[i] === text[first]) {
                let end = i + 1; while (/\s/.test(text[end] ?? '') && end < text.length) end++;
                if (text[end] !== ')') throw new Error('invalid quoted argument');
                return end;
            }
        }
        throw new Error('unclosed quoted argument');
    }
    let depth = 1, quote = '', escaped = false;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (escaped) { escaped = false; continue; }
        if (c === '\\') { escaped = true; continue; }
        if (!textMode) {
            if (quote) { if (c === quote) quote = ''; continue; }
            const extended = /^:(?:has-text|contains|-abp-contains|-abp-properties)\(/i.exec(text.slice(i));
            if (extended) { i = argumentEnd(text, i + extended[0].length, true); continue; }
            if (c === '"' || c === "'") { quote = c; continue; }
        }
        if (c === '(') depth++;
        else if (c === ')') { depth--; if (depth === 0) return i; }
    }
    throw new Error('unclosed selector argument');
}
// Separate scanner avoids treating CSS strings/attributes as extended operators.
function nextOperator(text, from) {
    let quote = '', escaped = false, bracket = 0, depth = 0;
    for (let i = from; i < text.length; i++) {
        const c = text[i];
        if (escaped) { escaped = false; continue; }
        if (c === '\\') { escaped = true; continue; }
        if (quote) { if (c === quote) quote = ''; continue; }
        if (c === '"' || c === "'") { quote = c; continue; }
        if (c === '[') bracket++;
        if (c === ']') bracket--;
        if (bracket) continue;
        if (c === ':' && /^:(?:xpath|upward|matches-css)\(/i.test(text.slice(i))) throw new Error('unsupported selector operator');
        if (depth && c === ':' && /^:-abp-properties\(/i.test(text.slice(i))) throw new Error('unsupported property nesting');
        if (!depth && c === ':') {
            const m = /^:(has-text|contains|has|not|-abp-has|-abp-contains|-abp-properties)\(/i.exec(text.slice(i));
            if (m) {
                const rawName = m[1].toLowerCase();
                const name = rawName === '-abp-has' ? 'has' : rawName === '-abp-contains' ? 'contains' : rawName === '-abp-properties' ? 'properties' : rawName;
                const start = i + m[0].length, end = argumentEnd(text, start, name === 'has-text' || name === 'contains' || name === 'properties'), argument = text.slice(start, end);
                if (name === 'has-text' || name === 'contains' || name === 'properties' || rawName === '-abp-has' || /:(?:has-text|contains|-abp-has|-abp-contains|-abp-properties)\(/i.test(argument)) {
                    return {index: i, name, argument, end};
                }
                // Keep scanning ordinary CSS functional arguments for unsupported
                // executable operators; strings/attributes are still skipped.
            }
        }
        if (c === '(') depth++;
        if (c === ')') depth--;
    }
    return null;
}
function completeRelativeSubject(css) {
    let quote = '', escaped = false, bracket = 0, paren = 0, last = '';
    for (const c of css) {
        if (escaped) { escaped = false; last = 'literal'; continue; }
        if (c === '\\') { escaped = true; last = 'literal'; continue; }
        if (quote) { if (c === quote) quote = ''; continue; }
        if (c === '"' || c === "'") { quote = c; last = 'literal'; continue; }
        if (c === '[') bracket++;
        if (c === ']') bracket--;
        if (!bracket) { if (c === '(') paren++; if (c === ')') paren--; }
        if (!bracket && !paren && !/\s/.test(c)) last = c;
    }
    // `> .title + :contains(...)` has an implicit universal subject after +.
    // An escaped operator or one inside a CSS string/attribute is literal data.
    return ['>','+','~'].includes(last) ? css + '*' : css;
}
export function compileSelector(text, depth = 0) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_SELECTOR || depth > MAX_DEPTH) throw new Error('invalid selector size/depth');
    return splitGroups(text).map(group => {
        const steps = []; let cursor = 0, first = true;
        while (true) {
            const op = nextOperator(group, cursor), end = op?.index ?? group.length;
            const rawCSS = group.slice(cursor, end), css = op ? completeRelativeSubject(rawCSS) : rawCSS;
            if (css.trim()) steps.push({type: first ? 'query' : 'css', css});
            else if (first) steps.push({type: 'query', css: '*', implicit: true});
            first = false;
            if (!op) break;
            if (op.name === 'has-text' || op.name === 'contains') steps.push({type: 'text', pattern: safePattern(op.argument.trim())});
            else if (op.name === 'properties') steps.push({type: 'properties', pattern: propertyPattern(op.argument.trim())});
            else steps.push({type: op.name, selector: compileSelector(op.argument, depth + 1)});
            cursor = op.end + 1;
        }
        return steps;
    });
}
function firstCompound(css) {
    let quote = '', escaped = false, brackets = 0, parens = 0;
    for (let i = 0; i < css.length; i++) {
        const c = css[i];
        if (escaped) { escaped = false; continue; }
        if (c === '\\') { escaped = true; continue; }
        if (quote) { if (c === quote) quote = ''; continue; }
        if (c === '"' || c === "'") quote = c;
        else if (c === '[') brackets++;
        else if (c === ']') brackets--;
        else if (c === '(') parens++;
        else if (c === ')') parens--;
        else if (!brackets && !parens && (/[\s>+~]/.test(c))) return [css.slice(0, i), css.slice(i)];
    }
    return [css, ''];
}
function subject(node, css, budget) {
    const [head, tail] = firstCompound(css.trim());
    if (!node.matches(head)) return [];
    return tail.trim() ? relative(node, tail, budget) : [node];
}
function bounded(list, budget) {
    const result = [];
    for (const node of list) { if (--budget.remaining < 0) { budget.limited = true; break; } result.push(node); }
    return result;
}
function relative(root, css, budget) {
    const trimmed = css.trim();
    if (!trimmed) return [root];
    if (trimmed.startsWith('+') || trimmed.startsWith('~')) {
        const results = [], all = trimmed[0] === '~', target = trimmed.slice(1).trim();
        for (let sibling = root.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
            results.push(...subject(sibling, target, budget)); if (!all || budget.limited) break;
        }
        return results;
    }
    return bounded(root.querySelectorAll(trimmed.startsWith('>') ? ':scope ' + trimmed : trimmed), budget);
}
// ABP property filters match stylesheet declarations, not computed/inline styles.
// Limits apply to each fresh engine scan budget; no stylesheet or page data persists.
const MAX_SHEETS = 128, MAX_CSS_RULES = 4096, MAX_DECLARATIONS = 64;
const MAX_DECLARATION_TEXT = 16384, MAX_CSS_TEXT = 1024 * 1024;
function spend(budget) {
    if (budget.limited || --budget.remaining < 0) { budget.limited = true; return false; }
    return true;
}
function propertyLiteral(text) {
    // Normalize declaration delimiters only. Preserve interior value/fragment
    // whitespace and every character within quoted or escaped CSS data.
    let out = '', quote = '', escaped = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (escaped) { out += c; escaped = false; continue; }
        if (c === '\\') { out += c; escaped = true; continue; }
        if (quote) { out += c; if (c === quote) quote = ''; continue; }
        if (c === '"' || c === "'") { quote = c; out += c; continue; }
        if (/\s/.test(c)) {
            let end = i + 1; while (end < text.length && /\s/.test(text[end])) end++;
            if (out && !/[:;]$/.test(out) && end < text.length && !/[:;]/.test(text[end])) out += ' ';
            i = end - 1;
        } else if (c === ':' || c === ';') out = out.trimEnd() + c;
        else out += c;
    }
    if (quote || escaped) throw new Error('invalid property pattern');
    return out.trim();
}
function propertyPattern(input) {
    if (!input || input.length > 512) throw new Error('invalid property pattern');
    if (input.startsWith('/')) {
        const pattern = safePattern(input);
        if (pattern.kind !== 'regex') throw new Error('invalid property regex');
        boundedPropertyRegex(pattern.source);
        return {...pattern, flags: [...new Set(pattern.flags + 'i')].join('')};
    }
    const quoted = input.startsWith('\"') || input.startsWith("'");
    const raw = unquote(input);
    // Whole quoted declaration expressions share normal delimiter formatting.
    // A quoted data fragment (e.g. text containing pseudo syntax) stays literal.
    const declaration = /^[a-zA-Z_*-][a-zA-Z0-9_*-]*:/.test(raw);
    const value = quoted && !declaration ? raw : propertyLiteral(raw);
    if (!value || /^\*+$/.test(value)) throw new Error('empty property match');
    return {kind: 'glob', value: value.toLowerCase()};
}
function boundedPropertyRegex(source) {
    // Properties only need a finite, bounded regex dialect. A single alternation
    // group covers the pinned public records; quantifier chains and multiplied
    // branch groups are rejected even when the shared text matcher allows them.
    let escaped = false, bracket = false, groups = 0, alternatives = 0;
    for (const c of source) {
        if (escaped) { escaped = false; continue; }
        if (c === '\\') { escaped = true; continue; }
        if (bracket) { if (c === ']') bracket = false; continue; }
        if (c === '[') { bracket = true; continue; }
        if ('*+?{}'.includes(c) || (c === '(' && ++groups > 1) || (c === '|' && ++alternatives > 7)) throw new Error('unbounded property regex');
    }
}
function propertyMatches(pattern, text) {
    if (pattern.kind === 'regex') return new RegExp(pattern.source, pattern.flags).test(text);
    // Substring glob matching with a linear sequence of literal searches; remote
    // wildcards never become a backtracking regular expression.
    let offset = 0; const candidate = propertyLiteral(text).toLowerCase();
    for (const part of pattern.value.split('*').filter(Boolean)) {
        const at = candidate.indexOf(part, offset);
        if (at < 0) return false;
        offset = at + part.length;
    }
    return true;
}
function styleDeclarations(style, budget) {
    if (style.length > MAX_DECLARATIONS) { budget.limited = true; return null; }
    const properties = [];
    for (let i = 0; i < style.length; i++) {
        if (!spend(budget)) return null;
        const name = style.item(i);
        properties.push([name, style.getPropertyValue(name), style.getPropertyPriority(name)]);
    }
    properties.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    const text = properties.map(([name, value, priority]) => name + ': ' + value + (priority ? ' !' + priority : '') + ';').join(' ');
    if (text.length > MAX_DECLARATION_TEXT) { budget.limited = true; return null; }
    return text;
}
function stylesheetRecords(document, budget) {
    let cache = budget.propertySheets;
    if (!cache) budget.propertySheets = cache = new Map();
    if (cache.has(document)) return cache.get(document);
    const records = [], seen = new Set(); let sheets = 0, rules = 0, bytes = 0;
    const view = document.defaultView;
    function mediaActive(media) { return !media || !media.mediaText || view.matchMedia(media.mediaText).matches; }
    function visitSheet(sheet, depth) {
        if (seen.has(sheet) || budget.limited) return;
        seen.add(sheet);
        if (++sheets > MAX_SHEETS || depth > MAX_DEPTH) { budget.limited = true; return; }
        if (sheet.disabled || !mediaActive(sheet.media)) return;
        let list;
        try { list = sheet.cssRules; } catch { return; } // Cross-origin CSS is never fetched or bypassed.
        visitRules(list, depth);
    }
    function visitRules(list, depth) {
        if (depth > MAX_DEPTH) { budget.limited = true; return; }
        for (let i = 0; i < list.length && !budget.limited; i++) {
            if (++rules > MAX_CSS_RULES || !spend(budget)) { budget.limited = true; break; }
            const rule = list[i];
            if (rule.type === 1) {
                if (rule.selectorText.length > MAX_SELECTOR) { budget.limited = true; break; }
                const text = styleDeclarations(rule.style, budget);
                if (text !== null) {
                    bytes += text.length + rule.selectorText.length;
                    if (bytes > MAX_CSS_TEXT) { budget.limited = true; break; }
                    records.push({selector: rule.selectorText, text});
                }
            } else if (rule.type === 3) { if (mediaActive(rule.media) && rule.styleSheet) visitSheet(rule.styleSheet, depth + 1); }
            else if (rule.cssRules) {
                if (rule.type === 4 && !view.matchMedia(rule.conditionText).matches) continue;
                if (rule.type === 12 && !view.CSS.supports(rule.conditionText)) continue;
                // Layers are transparent; unfamiliar conditional rule types are
                // excluded rather than applying a condition we cannot evaluate.
                if (![4, 12].includes(rule.type) && rule.constructor.name !== 'CSSLayerBlockRule') continue;
                visitRules(rule.cssRules, depth + 1);
            }
        }
    }
    for (const sheet of document.styleSheets) { visitSheet(sheet, 0); if (budget.limited) break; }
    // Constructed sheets are read when explicitly rescanned; their CSSOM-only
    // invalidation policy belongs to the owning engine lifecycle.
    for (const sheet of document.adoptedStyleSheets ?? []) { visitSheet(sheet, 0); if (budget.limited) break; }
    const result = {records, matches: new Map()}; cache.set(document, result); return result;
}
// Read-only lifecycle snapshot of the same active, bounded stylesheet records.
// Null is unavailable, never an empty or successfully unchanged declaration set.
export function stylesheetPropertySignature(document, budget) {
    const sheet = stylesheetRecords(document, budget);
    return budget.limited ? null : JSON.stringify(sheet.records);
}
function propertySelectors(pattern, document, budget) {
    const sheet = stylesheetRecords(document, budget);
    if (budget.limited) return [];
    if (!sheet.matches.has(pattern)) {
        const selectors = [];
        for (const record of sheet.records) {
            if (!spend(budget)) break;
            if (propertyMatches(pattern, record.text)) selectors.push(record.selector);
        }
        sheet.matches.set(pattern, selectors);
    }
    return sheet.matches.get(pattern);
}
function textOf(node) { return (node.textContent ?? '').slice(0, 32768); }
export function patternMatches(pattern, text) {
    if (pattern.whitespaceSequence) return sequenceMatches(pattern.whitespaceSequence,text);
    return pattern.kind === 'literal' ? text.includes(pattern.value) : new RegExp(pattern.source, pattern.flags).test(text);
}
export function select(programs, root, budget, mode = 'descendants') {
    const found = new Set();
    for (const steps of programs) {
        let current = [];
        for (const step of steps) {
            if (step.type === 'query') {
                if (mode === 'self') current = step.implicit ? [root] : subject(root, step.css, budget);
                else current = relative(root, step.css, budget);
            } else if (step.type === 'css') {
                current = current.flatMap(node => /^[\s>+~]/.test(step.css) ? relative(node, step.css, budget) : subject(node, step.css, budget));
            } else if (step.type === 'properties') {
                const selectors = propertySelectors(step.pattern, root.ownerDocument ?? root, budget);
                current = current.filter(node => selectors.some(css => {
                    if (!spend(budget)) return false;
                    try { return node.matches(css); } catch { return false; }
                }));
            } else if (step.type === 'text') current = current.filter(node => patternMatches(step.pattern, textOf(node)));
            else if (step.type === 'has') current = current.filter(node => select(step.selector, node, budget).length > 0);
            else if (step.type === 'not') current = current.filter(node => select(step.selector, node, budget, 'self').length === 0);
            if (budget.limited) break;
        }
        // A partially evaluated extended selector must never become a match.
        if (budget.limited) return [];
        for (const node of current) found.add(node);
        if (budget.limited) break;
    }
    return [...found];
}
