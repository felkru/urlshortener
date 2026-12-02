"use strict";
// Random slugs that are easy to read, say and type on a laptop keyboard: lowercase only (no
// Shift), no digits or symbols, and consonant-vowel syllables ("bakotemufa..."), so a slug
// can be read aloud and retyped from a screenshot. Letters that look alike are left out:
// l (vs I and 1), i (vs l), o (vs 0); and because every consonant is followed by a vowel, pairs
// like "rn" (vs m) can't occur.
//
//   consonants: b d f g h k m n p r s t v z  (14)
//   vowels:     a e u                         (3)
//
// One syllable is one of 14 x 3 = 42, about 5.39 bits. Nine syllables (18 letters) give
// 42^9 = 4.1e14 slugs, about 48.5 bits: at the redirect rate limit (240 per minute and
// address), guessing one of 5000 links would take on the order of a million years per address.
const crypto = require("crypto");

const CONSONANTS = "bdfghkmnprstvz";
const VOWELS = "aeu";
const SYLLABLES = 9;

function randomSlug(syllables = SYLLABLES, randomInt = crypto.randomInt) {
  let s = "";
  for (let i = 0; i < syllables; i++) s += CONSONANTS[randomInt(CONSONANTS.length)] + VOWELS[randomInt(VOWELS.length)];
  return s;
}

const bits = (syllables = SYLLABLES) => syllables * Math.log2(CONSONANTS.length * VOWELS.length);

module.exports = { randomSlug, bits, CONSONANTS, VOWELS, SYLLABLES };
