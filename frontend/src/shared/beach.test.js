import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createEngine } from './engine.js';
import { createDictionaryStore, selectionForNewGame } from './dictionary.js';
import { getAlphabet, createTileBag, squareLabelsFor } from './rules.js';

const slPath = fileURLToPath(new URL('../../public/SLOVENIAN.txt', import.meta.url));
const slWords = new Set(readFileSync(slPath, 'utf-8').split('\n').filter(Boolean));

function makeEngine({ enWords = 'cat\ndog\nbeach\nsun\nza\nqi', slList = 'plaža\nčaša\nmorje\nsonce\nsladoled\nče\nše\nže' } = {}) {
  const dict = createDictionaryStore();
  dict.declare(['enable', 'friendly', 'slovenian']);
  dict.load('enable', enWords);
  dict.load('friendly', 'za\nqi');
  dict.load('slovenian', slList);
  dict.setSelection({ enable: true, friendly: true });
  return createEngine(dict);
}

describe('Beach modes: Fun Slovenian, Bilingual, Friendly Rules & Allow-Word', () => {
  it('SLOVENIAN.txt includes everyday beach/vacation words', () => {
    for (const w of ['sladoled', 'brisača', 'lubenica', 'meduza', 'koktajl', 'živjo', 'adijo', 'burek', 'potica', 'špricer']) {
      expect(slWords.has(w), w).toBe(true);
    }
  });

  it('bilingual language has 104 tiles, 29-letter alphabet, and combines EN + SL dictionaries', () => {
    expect(createTileBag('bilingual')).toHaveLength(104);
    const alpha = getAlphabet('bilingual');
    expect(alpha).toHaveLength(29);
    for (const ch of ['q', 'w', 'x', 'y', 'č', 'š', 'ž']) expect(alpha).toContain(ch);

    const sel = selectionForNewGame('bilingual', {}, ['enable', 'friendly', 'slovenian']);
    expect(sel).toEqual({ csw21: false, nwl2023: false, enable: true, friendly: true, slovenian: true });
  });

  it('uses authentic Slovenian square labels only for slovenian games', () => {
    expect(squareLabelsFor('slovenian')).toEqual({ tw: '3B', dw: '2B', tl: '3Č', dl: '2Č', center: '★' });
    expect(squareLabelsFor('english')).toEqual({ tw: 'TW', dw: 'DW', tl: 'TL', dl: 'DL', center: '★' });
  });

  it('funMode awards Šumnik (+5), Šumnik Combo (+15), and Poletna beseda (+10) in Slovenian', () => {
    const engine = makeEngine();
    engine.dispatch({ type: 'restart', playerCount: 2, language: 'slovenian', funMode: true });
    engine.debugSetRack(1, ['p', 'l', 'a', 'ž', 'a', 'e', 'i']);
    // P(3)+L(1)+A(1)+Ž(10)+A(1) = 16 * 2 (center) = 32 + 5 (Šumnik) + 10 (Poletna beseda) = 47
    for (let i = 0; i < 5; i++) {
      expect(engine.dispatch({ type: 'place-tile', playerId: 1, rackIndex: 0, row: 7, col: 5 + i }).success).toBe(true);
    }
    const res = engine.dispatch({ type: 'play-word', playerId: 1 });
    expect(res.success).toBe(true);
    expect(res.score).toBe(47);
    expect(res.gameState.message).toContain('Šumnik');
    expect(res.gameState.message).toContain('Poletna beseda');

    // ČAŠA -> 2 šumniki -> +15 Šumnik Combo!
    const engine2 = makeEngine();
    engine2.dispatch({ type: 'restart', playerCount: 2, language: 'slovenian', funMode: true });
    engine2.debugSetRack(1, ['č', 'a', 'š', 'a', 'e', 'i', 'o']);
    // Č(5)+A(1)+Š(6)+A(1) = 13 * 2 (center) = 26 + 15 (Šumnik Combo) = 41
    for (let i = 0; i < 4; i++) {
      expect(engine2.dispatch({ type: 'place-tile', playerId: 1, rackIndex: 0, row: 7, col: 6 + i }).success).toBe(true);
    }
    const res2 = engine2.dispatch({ type: 'play-word', playerId: 1 });
    expect(res2.success).toBe(true);
    expect(res2.score).toBe(41);
    expect(res2.gameState.message).toContain('Šumnik Combo');
  });

  it('funMode awards Beach word (+10) in English', () => {
    const engine = makeEngine();
    engine.dispatch({ type: 'restart', playerCount: 2, language: 'english', funMode: true });
    engine.debugSetRack(1, ['s', 'u', 'n', 'x', 'y', 'z', 'q']);
    // S(1)+U(1)+N(1) = 3 * 2 (center) = 6 + 10 (Beach word) = 16
    for (let i = 0; i < 3; i++) {
      engine.dispatch({ type: 'place-tile', playerId: 1, rackIndex: 0, row: 7, col: 6 + i });
    }
    const res = engine.dispatch({ type: 'play-word', playerId: 1 });
    expect(res.success).toBe(true);
    expect(res.score).toBe(16);
    expect(res.gameState.message).toContain('Beach word');
  });

  it('bilingual mode accepts English and Slovenian words in the same game', () => {
    const engine = makeEngine();
    engine.dispatch({ type: 'restart', playerCount: 2, language: 'bilingual' });
    engine.debugSetRack(1, ['c', 'a', 't', 'e', 'i', 'o', 'u']);
    for (let i = 0; i < 3; i++) {
      engine.dispatch({ type: 'place-tile', playerId: 1, rackIndex: 0, row: 7, col: 6 + i });
    }
    expect(engine.dispatch({ type: 'play-word', playerId: 1 }).success).toBe(true);

    // Player 2 hooks Slovenian word PLAŽA vertically through A at (7,7): P(5,7) L(6,7) [A(7,7)] Ž(8,7) A(9,7)
    engine.debugSetRack(2, ['p', 'l', 'ž', 'a', 'e', 'i', 'o']);
    engine.dispatch({ type: 'place-tile', playerId: 2, rackIndex: 0, row: 5, col: 7 });
    engine.dispatch({ type: 'place-tile', playerId: 2, rackIndex: 0, row: 6, col: 7 });
    engine.dispatch({ type: 'place-tile', playerId: 2, rackIndex: 0, row: 8, col: 7 });
    engine.dispatch({ type: 'place-tile', playerId: 2, rackIndex: 0, row: 9, col: 7 });
    const res = engine.dispatch({ type: 'play-word', playerId: 2 });
    expect(res.success).toBe(true);
  });

  it('friendlyRules keeps tiles & turn on invalid word, supports allowInvalid override, and requires 6 passes', () => {
    const engine = makeEngine();
    engine.dispatch({ type: 'restart', playerCount: 2, language: 'slovenian', friendlyRules: true });
    engine.debugSetRack(1, ['z', 'z', 'a', 'b', 'c', 'd', 'e']);
    engine.dispatch({ type: 'place-tile', playerId: 1, rackIndex: 0, row: 7, col: 7 });
    engine.dispatch({ type: 'place-tile', playerId: 1, rackIndex: 0, row: 7, col: 8 });

    // First attempt: refused cleanly without forfeiting turn or removing tiles!
    const bad = engine.dispatch({ type: 'play-word', playerId: 1 });
    expect(bad.success).toBe(false);
    expect(bad.canAllow).toBe(true);
    expect(bad.invalidWords).toEqual(['ZZ']);
    expect(bad.gameState.currentPlayer).toBe(1);
    expect(bad.gameState.board[7][7].letter).toBe('z');

    // Mutual agreement override succeeds!
    const allowed = engine.dispatch({ type: 'play-word', playerId: 1, allowInvalid: true });
    expect(allowed.success).toBe(true);
    expect(allowed.gameState.currentPlayer).toBe(2);
    expect(allowed.gameState.message).toContain('(agreed)');
    expect(allowed.gameState.player1.history.at(-1).agreed).toBe(true);

    // 5 consecutive passes do NOT end the game; 6th does!
    for (let i = 0; i < 5; i++) {
      const seat = engine.getState().currentPlayer;
      const p = engine.dispatch({ type: 'pass', playerId: seat });
      expect(p.success).toBe(true);
      expect(p.gameState.gameOver).toBe(false);
    }
    const lastSeat = engine.getState().currentPlayer;
    const p6 = engine.dispatch({ type: 'pass', playerId: lastSeat });
    expect(p6.gameState.gameOver).toBe(true);
  });

  it('strict mode (default) ignores allowInvalid override', () => {
    const engine = makeEngine();
    engine.dispatch({ type: 'restart', playerCount: 2, language: 'english' });
    engine.debugSetRack(1, ['z', 'z', 'a', 'b', 'c', 'd', 'e']);
    engine.dispatch({ type: 'place-tile', playerId: 1, rackIndex: 0, row: 7, col: 7 });
    engine.dispatch({ type: 'place-tile', playerId: 1, rackIndex: 0, row: 7, col: 8 });
    const res = engine.dispatch({ type: 'play-word', playerId: 1, allowInvalid: true });
    expect(res.success).toBe(false);
    expect(res.gameState.currentPlayer).toBe(2);
  });
});
