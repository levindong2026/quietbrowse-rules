// This is filter data, not JavaScript or JSON. In particular, legacy converter
// output contains single regex escapes (\d, \.) which must not lose their slash.
export function parseScriptletArguments(text) {
    if (typeof text !== 'string' || text.length > 4096) throw new Error('scriptlet argument source limit/type');
    const args = []; let at = 0;
    const whitespace = () => { while (at < text.length && /[ \t\r\n]/.test(text[at])) at++; };
    whitespace();
    if (at === text.length) throw new Error('missing scriptlet name');
    while (at < text.length) {
        if (args.length >= 32) throw new Error('scriptlet argument count limit');
        const quote = text[at++];
        if (quote !== '"' && quote !== "'") throw new Error('scriptlet arguments must be quoted data');
        let value = '', closed = false;
        while (at < text.length) {
            const character = text[at++];
            if (character === quote) { closed = true; break; }
            if (character.charCodeAt(0) < 32) throw new Error('control character in scriptlet argument');
            if (character === '\\') {
                if (at === text.length) throw new Error('unterminated scriptlet escape');
                const next = text[at];
                if (next === quote || next === '\\') { value += next; at++; }
                else value += character;
            } else value += character;
            if (value.length > 2048) throw new Error('scriptlet argument length limit');
        }
        if (!closed) throw new Error('unterminated scriptlet argument');
        args.push(value); whitespace();
        if (at === text.length) return args;
        if (text[at++] !== ',') throw new Error('unexpected scriptlet argument token');
        whitespace();
        if (at === text.length) throw new Error('trailing scriptlet comma');
    }
    throw new Error('invalid scriptlet arguments');
}
