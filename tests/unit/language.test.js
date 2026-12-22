import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { detectLanguage } from '../../src/agent/language.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');

describe('detectLanguage (two-stage offline Indian code-mix detector)', () => {
  it('detects pure Devanagari Hindi as hi / devanagari', () => {
    const res = detectLanguage('मुझे बिना प्याज लहसुन का जैन खाना चाहिए');
    assert.equal(res.language, 'hi');
    assert.equal(res.script, 'devanagari');
    assert.ok(res.confidence >= 0.85 && res.confidence <= 1);
    assert.ok(res.cues.length > 0);
  });

  it('detects mixed Devanagari + English text with mixed script', () => {
    const res = detectLanguage('मुझे veg biryani under 300 चाहिए');
    assert.equal(res.script, 'mixed');
    assert.ok(res.language === 'hi' || res.language === 'hinglish');
    assert.ok(res.confidence > 0.7);
  });

  it('detects all 6 eval Hinglish prompts as hinglish / latin', () => {
    const hinglishCases = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'evals/hinglish-intents.json'), 'utf8')
    );
    assert.equal(hinglishCases.length, 6);
    for (const tc of hinglishCases) {
      const res = detectLanguage(tc.text);
      assert.equal(res.language, 'hinglish', `Expected hinglish for ${tc.id}: "${tc.text}", got ${JSON.stringify(res)}`);
      assert.equal(res.script, 'latin');
      assert.ok(res.confidence >= 0.55);
      assert.ok(res.cues.length >= 1);
    }
  });

  it('keeps English intents (including Indian food loanwords) classified as en / latin', () => {
    const enIntents = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data/intents.json'), 'utf8'));
    for (const tc of enIntents) {
      const res = detectLanguage(tc.text);
      assert.equal(res.language, 'en', `Expected en for intent #${tc.id}: "${tc.text}", got ${JSON.stringify(res)}`);
      assert.equal(res.script, 'latin');
    }
  });

  it('handles empty, whitespace, and punctuation-only input safely', () => {
    for (const sample of ['', '   ', '12345', '???']) {
      const res = detectLanguage(sample);
      assert.equal(res.language, 'en');
      assert.equal(res.script, 'latin');
      assert.ok(Array.isArray(res.cues));
    }
  });
});
