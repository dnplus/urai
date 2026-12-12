import test from 'node:test';
import assert from 'node:assert/strict';
import {cafeOrigin} from '../components/use-cafe.ts';

test('only a known game host can offer a handoff, with local previews isolated', () => {
  const game = 'https://urai.dnplus.dev';
  const cafe = 'https://pacafe.dnplus.dev';
  assert.equal(cafeOrigin(game, cafe + '/play/urai'), cafe);
  for (const url of ['', 'http://127.0.0.1:8123', cafe + '.invalid', 'http://pacafe.dnplus.dev']) assert.equal(cafeOrigin(game, url), null);
  assert.equal(cafeOrigin('http://127.0.0.1:5188', 'http://127.0.0.1:8123/'), 'http://127.0.0.1:8123');
});
