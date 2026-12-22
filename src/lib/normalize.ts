/**
 * Answer normalization + transliteration skeletons.
 *
 * Pure functions, no dependencies: used by the answer matcher (server-side, on the
 * hot path of every submission) and by the admin duplicate detector.
 *
 * Three levels, from strict to loose:
 *   1. normalizeAnswer()  — canonical text form. Used for exact equality and for
 *                           merging identical submissions into one option.
 *   2. normalizeLoose()   — same, plus a leading definite article ("ال") is dropped.
 *                           Used only as a *secondary* matching key.
 *   3. skeleton()         — script-independent phonetic key (Arabic and Latin collapse
 *                           to the same letters). Used only for cross-script and
 *                           transliteration comparisons, never on its own for very
 *                           short answers.
 *
 * The rules are deliberately conservative: nothing here guesses. It removes what is
 * typographically insignificant (diacritics, tatweel, punctuation, spacing), folds the
 * letter variants that Arabic writers mix up, and then compares.
 */

/** Arabic diacritics (harakat), Quranic marks and the tatweel/kashida. */
const ARABIC_MARKS = /[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
/** Anything that is not a letter, a digit or a space. Includes Arabic punctuation. */
const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~«»…–—‐‑‒―•·،؛؟]/g;
/** Control characters. */
const CONTROL = /[\u0000-\u001F\u007F]/g;
/** Whitespace runs. */
const SPACES = /\s+/g;

/** Arabic letter folding, applied left to right. */
const ARABIC_FOLD: ReadonlyArray<[RegExp, string]> = [
  [/[\u0622\u0623\u0625\u0627\u0671\u0672\u0673]/g, "ا"], // آ أ إ ا ٱ -> ا
  [/\u0629/g, "ه"], // ة -> ه
  [/\u0649/g, "ي"], // ى -> ي
  [/\u0624/g, "و"], // ؤ -> و
  [/\u0626/g, "ي"], // ئ -> ي
  [/[\u06A9\u06AA]/g, "ك"], // Persian/Urdu kaf -> ك
  [/[\u06CC\u06D0\u06D2]/g, "ي"], // Persian yeh -> ي
  [/[\u06C1\u06D5]/g, "ه"], // heh goal -> ه
];

const ARABIC_DIGITS: Record<string, string> = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
};

/** Lowercase Latin + strip diacritics only (NOT ligatures, NOT apostrophes). */
function foldLatin(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC");
}

/**
 * Canonical form of an answer.
 *
 *   "  فَرَنسا  "   -> "فرنسا"
 *   "الجزائرُ"      -> "الجزاير"
 *   "Frànçe!"       -> "france"
 *   "٢٠٢٤"          -> "2024"
 *   "ABC-123  x"    -> "abc123 x"
 */
export function normalizeAnswer(input: string): string {
  if (!input) return "";
  let text = input.replace(CONTROL, " ").replace(ARABIC_MARKS, "");
  for (const [pattern, replacement] of ARABIC_FOLD) text = text.replace(pattern, replacement);
  text = foldLatin(text);
  text = text.replace(/[٠-٩۰-۹]/g, (d) => ARABIC_DIGITS[d] ?? d);
  text = text.replace(PUNCTUATION, "");
  text = text.replace(SPACES, " ").trim();
  return text;
}

/**
 * Same as normalizeAnswer, but also drops a leading definite article.
 * "الجزائر" -> "جزاير". Only meaningful for matching, never for display.
 */
export function normalizeLoose(input: string): string {
  const normalized = normalizeAnswer(input);
  // Only meaningful for real words: "ال" + 2 letters would turn "المانيا" into "مانيا",
  // so require at least 3 letters after the article.
  return normalized.replace(/^ال(?=.{3,})/, "");
}

/**
 * Are the letters of this answer Latin? True only for a Latin-script answer: mixed
 * text such as "فرنسا France" is treated as Arabic, so cross-script rules never fire
 * on a transliteration a player appended to an Arabic answer.
 */
export function hasLatin(text: string): boolean {
  return /[a-z]/.test(foldLatin(text)) && !hasArabicOnly(text);
}

function hasArabicOnly(text: string): boolean {
  return /[\u0621-\u064A]/.test(text);
}

/** Does the answer contain Arabic letters? */
export function hasArabic(text: string): boolean {
  return /[\u0621-\u064A]/.test(text);
}

/** Splits normalized text into non-empty tokens. */
export function tokenize(input: string): string[] {
  return normalizeAnswer(input).split(" ").filter(Boolean);
}

// ---------------------------------------------------------------------------
// Transliteration skeleton
// ---------------------------------------------------------------------------
// Both scripts are mapped onto the same small alphabet of consonant sounds.
// Vowels are dropped (they are what writers disagree about: France / Francia /
// Fransa / فرنسا), doubled letters collapse, and sounds Arabic writes with one
// letter but Latin writes with several are unified.

const ARABIC_TO_SOUND: Record<string, string> = {
  ا: "", // vowel carrier / long a
  ب: "b",
  ت: "t",
  ث: "t",
  ج: "j",
  ح: "h",
  خ: "k",
  د: "d",
  ذ: "d",
  ر: "r",
  ز: "z",
  س: "s",
  ش: "x", // x = sh
  ص: "s",
  ض: "d",
  ط: "t",
  ظ: "z",
  ع: "", // ayn: often a vowel in transliteration, safest to drop
  غ: "g",
  ف: "f",
  ق: "k",
  ك: "k",
  ل: "l",
  م: "m",
  ن: "n",
  ه: "h",
  و: "", // waw: long u/o or consonant w — dropped to stay symmetric with Latin vowels
  ي: "", // ya: long i or consonant y — dropped
  ء: "",
  لا: "l",
};

/** Latin spelling -> sound. Longest patterns first. */
const LATIN_TO_SOUND: ReadonlyArray<[RegExp, string]> = [
  [/ph/g, "f"],
  [/sh/g, "x"],
  [/ch/g, "x"],
  [/kh/g, "k"],
  [/gh/g, "g"],
  [/th/g, "t"],
  [/dh/g, "d"],
  [/qu/g, "k"],
  [/ck/g, "k"],
  [/cia/g, "s"],
  [/ci/g, "s"],
  [/ce/g, "s"],
  [/c(?=[aou])/g, "k"],
  [/c/g, "k"],
  [/q/g, "k"],
  [/v/g, "f"],
  [/p/g, "b"],
  [/w/g, ""],
  [/x/g, "ks"],
  [/y/g, ""],
  [/z/g, "z"],
];

const VOWELS = /[aeiou]/g;

/**
 * Script-independent phonetic key. Empty string when the input has no usable
 * sounds (e.g. only punctuation), so callers can treat it as "no signal".
 *
 *   skeleton("France")  -> "frns"
 *   skeleton("Francia") -> "frns"
 *   skeleton("Fransa")  -> "frns"
 *   skeleton("فرنسا")   -> "frns"
 *   skeleton("باريس")   -> "brs"
 *   skeleton("Paris")   -> "brs"
 */
export function skeleton(input: string): string {
  const normalized = normalizeAnswer(input);
  if (!normalized) return "";

  let out = "";
  const chars = [...normalized];

  if (hasArabic(normalized)) {
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i]!;
      if (ch === " ") continue;
      // lam-alef written as two letters: ل + ا -> "l"
      if (ch === "ل" && chars[i + 1] === "ا") {
        out += "l";
        i += 1;
        continue;
      }
      out += ARABIC_TO_SOUND[ch] ?? "";
    }
  } else {
    let latin = normalized;
    for (const [pattern, replacement] of LATIN_TO_SOUND) latin = latin.replace(pattern, replacement);
    // Keep only the letters the sound table produced, plus j/z/s/t/d/r/l/m/n/b/k/f/g/h/x.
    out = latin.replace(/[^a-z]/g, "");
  }

  // Drop vowels and collapse doubles: "aa" and "a" transliterate the same.
  out = out.replace(VOWELS, "").replace(/(.)\1+/g, "$1");
  return out;
}

/** Digits in an answer, with Arabic-Indic digits folded. Used to block fuzzy matches. */
export function digitsOf(input: string): string {
  return normalizeAnswer(input).replace(/\D/g, "");
}

/**
 * Does this answer look like a year or a number? Used by the matcher to require an
 * exact numeric match, so "1990" never matches "1991".
 */
export function isNumericAnswer(input: string): boolean {
  return digitsOf(input).length > 0;
}
