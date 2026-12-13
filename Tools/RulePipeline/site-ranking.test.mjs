import test from 'node:test';
import assert from 'node:assert/strict';
import {siteRanking} from './site-ranking.mjs';

test('ranks a rule by its most popular site', () => {
    const ranking = siteRanking('1,google.com\n231,forbes.com\n903,corriere.it\n1074,marca.com\n', 'TEST');
    assert.equal(ranking.rankOf(['www.forbes.com']), 231);
    assert.equal(ranking.rankOf(['marca.com', 'corriere.it']), 903);
    assert.equal(ranking.rankOf(['~google.com', 'example.org']), Infinity);
    assert.equal(ranking.rankOf(['google.*']), 1);
    assert.equal(ranking.rankOf(['/regex/']), Infinity);
    assert.equal(ranking.rankOf([]), Infinity);
    assert.equal(siteRanking().rankOf(['forbes.com']), Infinity);
});
