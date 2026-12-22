/**
 * Two-stage offline Indian code-mix language detector.
 * Zero external dependencies.
 *
 * Stage 1: Unicode Devanagari script detection (\u0900-\u097F).
 * Stage 2: Romanized Hinglish lexicon + bigram heuristic.
 */

const DEVANAGARI_RE = /[\u0900-\u097F]/g;
const LATIN_WORD_RE = /[A-Za-z]+/g;
const WORD_TOKEN_RE = /[A-Za-z]+/g;

/**
 * High-confidence Romanized Hindi / Hinglish lexical cues.
 * Intentionally excludes Indian-English food loanwords (biryani, paneer, masala, dosa, chai, dal, roti, tikka)
 * so pure English queries like "chicken biryani for two" stay classified as English.
 */
const STRONG_HINGLISH_WORDS = new Set([
  'nahi',
  'nahin',
  'nhi',
  'mat',
  'bilkul',
  'bina',
  'karo',
  'kardo',
  'karna',
  'krna',
  'dijiye',
  'dijo',
  'dena',
  'dedo',
  'chahiye',
  'chahie',
  'chaahiye',
  'mangao',
  'mangwa',
  'mangwao',
  'mangana',
  'batao',
  'btao',
  'dikhao',
  'dikha',
  'hata',
  'hatao',
  'hatado',
  'badlo',
  'badal',
  'rakho',
  'daalo',
  'dalo',
  'daalna',
  'dalna',
  'mujhe',
  'mujhko',
  'mera',
  'meri',
  'mere',
  'aaj',
  'abhi',
  'kya',
  'koi',
  'kuch',
  'kuchh',
  'thoda',
  'thodi',
  'zyada',
  'jyada',
  'accha',
  'achha',
  'acha',
  'theek',
  'thik',
  'haan',
  'hanji',
  'bhai',
  'yaar',
  'khana',
  'khaana',
  'teekha',
  'tikha',
  'mirchi',
  'meetha',
  'namkeen',
  'moongfali',
  'mungfali',
  'badam',
  'kaju',
  'akhrot',
  'pista',
  'anda',
  'ande',
  'pyaz',
  'pyaaz',
  'lehsun',
  'lahsun',
  'lasun',
  'doodh',
  'dudh',
  'gehun',
  'gehu',
  'jhinga',
  'sasta',
  'sasti',
  'mahanga',
  'mehenga',
  'rupaye',
  'kitna',
  'kitne',
  'kitni',
  'kahan',
  'kaun',
  'isko',
  'iske',
  'iskaa',
  'usko',
  'woh',
  'yeh',
  'wala',
  'wali',
  'wale',
  'jaldi',
  'khula',
  'khuli',
  'pehle',
  'phir',
  'saath',
  'sath',
  'sirf',
  'bhejo',
  'lagao',
  'lagado',
  'chalta',
  'chalega',
  'hai',
  'hain',
  'hoon',
  'hun',
  'ho',
  'jayega',
  'jaega',
  'karwa',
  'shukriya',
  'dhanyawad',
  'kripya',
  'namaste',
  'arrey',
  'arre',
  'mera',
  'apna',
  'apne',
  'sabse',
  'kam',
  'mein',
  'nhi',
  'bhi',
  'aur',
  'ek',
  'lekin',
  'agar',
  'kyunki',
  'rahega',
  'hoga',
  'hogi',
  'milega',
  'milegi',
  'milta',
  'milti',
]);

/**
 * Weak/ambiguous tokens that also occur in English/abbreviations;
 * only count when accompanied by another Hinglish cue or bigram.
 */
const WEAK_HINGLISH_WORDS = new Set([
  'kar',
  'de',
  'do',
  'le',
  'lo',
  'se',
  'ke',
  'ki',
  'ka',
  'ko',
  'pe',
  'par',
  'ye',
  'wo',
  'na',
  'ji',
  'bas',
  'band',
  'bhi',
  'haan',
  'han',
  'haa',
  'teen',
  'chaar',
  'paanch',
  'panch',
  'der',
  'sab',
  'khabar',
  'tak',
  'andar',
  'bahar',
  'wala',
  'mein',
  'mai',
  'hum',
  'tum',
  'aap',
  'mera',
  'ek',
  'aur',
  'toh',
  'bina',
]);

/**
 * High-precision Hinglish bigrams (lowercased, space-joined).
 */
const HINGLISH_BIGRAMS = new Set([
  'kar do',
  'kar dena',
  'kar de',
  'kar dijiye',
  'add kar',
  'order kar',
  'confirm kar',
  'place kar',
  'cancel kar',
  'remove kar',
  'track kar',
  'ek aur',
  'do kar',
  'mat dena',
  'mat dalna',
  'mat daalna',
  'mat dalo',
  'mat karo',
  'bilkul nahi',
  'bilkul nhi',
  'bina pyaz',
  'bina pyaaz',
  'pyaz lehsun',
  'pyaaz lehsun',
  'pyaz lahsun',
  'bina lehsun',
  'bina lahsun',
  'bina doodh',
  'bina dudh',
  'bina anda',
  'bina ande',
  'bina moongfali',
  'bina mungfali',
  'bina kaju',
  'bina badam',
  'hata do',
  'hata de',
  'hata dena',
  'de do',
  'de dena',
  'le lo',
  'bata do',
  'bata de',
  'dikha do',
  'dikha de',
  'nahi chahiye',
  'nhi chahiye',
  'na ho',
  'kuch accha',
  'kuch achha',
  'kuch acha',
  'kya hai',
  'kitne ka',
  'kitna hai',
  'kitna time',
  'se kam',
  'ke andar',
  'under mein',
  'theek hai',
  'thik hai',
  'haan ji',
  'ji haan',
  'ho jayega',
  'mil jayega',
  'chahiye tha',
  'bhej do',
  'laga do',
  'isko hata',
  'isko remove',
  'isko add',
  'isko do',
  'isko double',
  'double kar',
  'wahi wala',
  'wo wala',
  'ye wala',
  'thoda teekha',
  'thoda tikha',
  'kam teekha',
  'bahut teekha',
  'zyada teekha',
  'moongfali bilkul',
  'anda mat',
  'allergy hai',
  'veg hai',
  'jain hai',
  'khula hai',
  'band hai',
  'paas mein',
  'jaldi aaye',
  'jaldi bhejo',
  'sasta wala',
]);

/**
 * Detect whether a user message is English, Hindi (Devanagari/mixed), or Romanized Hinglish.
 *
 * @param {string} text
 * @returns {{ language: 'en' | 'hi' | 'hinglish', script: 'latin' | 'devanagari' | 'mixed', confidence: number, cues: string[] }}
 */
export function detectLanguage(text) {
  const input = typeof text === 'string' ? text.trim() : '';
  if (!input) {
    return { language: 'en', script: 'latin', confidence: 0.5, cues: [] };
  }

  // Stage 1: Offline Unicode Devanagari script detection
  const devanagariMatches = input.match(DEVANAGARI_RE) ?? [];
  const latinWords = input.match(LATIN_WORD_RE) ?? [];
  const devanagariChars = devanagariMatches.length;
  const latinChars = latinWords.join('').length;

  if (devanagariChars > 0) {
    const devanagariRatio = devanagariChars / Math.max(1, devanagariChars + latinChars);
    const hasLatin = latinWords.length > 0;
    const cues = [`devanagari_chars:${devanagariChars}`];
    if (!hasLatin || devanagariRatio >= 0.8) {
      return {
        language: 'hi',
        script: hasLatin ? 'mixed' : 'devanagari',
        confidence: Math.min(0.99, Number((0.88 + devanagariRatio * 0.11).toFixed(2))),
        cues,
      };
    }
    // Mixed Devanagari + substantial Latin words
    const lowerLatin = latinWords.map((w) => w.toLowerCase());
    const hinglishMatches = lowerLatin.filter((w) => STRONG_HINGLISH_WORDS.has(w));
    if (hinglishMatches.length > 0) {
      cues.push(...hinglishMatches.slice(0, 4).map((w) => `word:${w}`));
    }
    const language = devanagariRatio >= 0.4 ? 'hi' : 'hinglish';
    return {
      language,
      script: 'mixed',
      confidence: Math.min(0.95, Number((0.75 + Math.abs(devanagariRatio - 0.5) * 0.3).toFixed(2))),
      cues,
    };
  }

  // Stage 2: Romanized Hinglish lexicon + bigram heuristic
  const tokens = (input.toLowerCase().match(WORD_TOKEN_RE) ?? []);
  if (tokens.length === 0) {
    return { language: 'en', script: 'latin', confidence: 0.5, cues: [] };
  }

  const cues = [];
  let strongCount = 0;
  let weakCount = 0;
  let bigramCount = 0;

  const seenTokens = new Set();
  for (const tok of tokens) {
    if (STRONG_HINGLISH_WORDS.has(tok)) {
      strongCount += 1;
      if (!seenTokens.has(tok)) {
        seenTokens.add(tok);
        cues.push(`word:${tok}`);
      }
    } else if (WEAK_HINGLISH_WORDS.has(tok)) {
      weakCount += 1;
      if (!seenTokens.has(tok)) {
        seenTokens.add(tok);
        cues.push(`weak:${tok}`);
      }
    }
  }

  for (let i = 0; i < tokens.length - 1; i += 1) {
    const bigram = `${tokens[i]} ${tokens[i + 1]}`;
    if (HINGLISH_BIGRAMS.has(bigram)) {
      bigramCount += 1;
      cues.push(`bigram:${bigram}`);
    }
  }

  // Weighted score prevents accidental triggers from single ambiguous tokens like "do" or "no"
  const score = bigramCount * 2.2 + strongCount * 1.3 + weakCount * 0.45;
  const ratio = (strongCount + weakCount * 0.5) / tokens.length;

  const isHinglish =
    bigramCount >= 1 ||
    strongCount >= 2 ||
    (strongCount === 1 && weakCount >= 1) ||
    (strongCount === 1 && tokens.length <= 3);

  if (isHinglish) {
    const confidence = Math.min(
      0.98,
      Number((0.58 + Math.min(0.28, score * 0.07) + Math.min(0.12, ratio * 0.25)).toFixed(2))
    );
    return {
      language: 'hinglish',
      script: 'latin',
      confidence,
      cues: cues.slice(0, 8),
    };
  }

  const enConfidence = weakCount === 0 && strongCount === 0 ? 0.92 : Math.max(0.6, 0.85 - score * 0.1);
  return {
    language: 'en',
    script: 'latin',
    confidence: Number(enConfidence.toFixed(2)),
    cues: [],
  };
}
