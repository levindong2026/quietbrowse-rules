import test from 'node:test';
import assert from 'node:assert/strict';
import {preprocess} from './preprocess.mjs';

const files = {
    'root.txt': '||a.example^\n!#if env_safari\n||safari.example^\n!#else\n||other.example^\n!#endif\n!#if ext_ublock\n##+js(nobab)\n!#endif\n!#include sub/more.txt\n!#include skip-me.txt\n%include owner:abp.txt%\n!#if !unknown_token\n||unknown-negated.example^\n!#endif\n',
    'sub/more.txt': '||more.example^\n',
    'skip-me.txt': '##+js(should-not-appear)\n',
    'abp.txt': '||abp.example^\n'
};
const load = async name => { if (!(name in files)) throw new Error(`missing ${name}`); return files[name]; };

test('conditions select the Safari branch and drop extension-only rules', async () => {
    const result = await preprocess(['root.txt'], load, {skipIncludes: ['skip-me.txt']});
    assert.deepEqual(result.text.trim().split('\n'),
        ['||a.example^', '||safari.example^', '||more.example^', '||abp.example^', '||unknown-negated.example^']);
    assert.deepEqual(result.skippedIncludes, ['skip-me.txt']);
    assert.deepEqual(result.unknownConditions, ['unknown_token']);
});

test('unsafe includes, cycles and unbalanced conditions are rejected', async () => {
    await assert.rejects(preprocess(['x'], async () => '!#include ../etc/passwd\n'), /unsafeInclude/);
    await assert.rejects(preprocess(['x'], async () => '!#include https://evil.example/list.txt\n'), /unsafeInclude/);
    await assert.rejects(preprocess(['x'], async () => '!#include x\n'), /includeCycle/);
    await assert.rejects(preprocess(['x'], async () => '!#if env_safari\n||a^\n'), /unterminatedCondition/);
    await assert.rejects(preprocess(['x'], async () => '!#endif\n'), /unmatchedEndif/);
});
