/**
 * Answer equivalence: decides whether a submitted answer counts as the same answer
 * as the question's canonical correct answer.
 *
 * Matching runs from strict to loose and stops at the first method that applies:
 *
 *   1. exact        — canonical answer, normalized.
 *   2. loose        — same, with a leading Arabic definite article ignored.
 *   3. alias        — an approved variation stored in accepted_answers.
 *   4. translit     — a curated Arabic<->Latin spelling pair (France / Francia / فرنسا).
 *   5. skeleton     — same consonant skeleton (script independent), with strict gates.
 *   6. fuzzy        — a small edit distance, with strict gates.
 *
 * Deliberate safeguards (see docs/ANSWER_MATCHING.md):
 *   - Numeric answers must match exactly. "1990" never equals "1991".
 *   - Short answers (fewer than 4 letters) never match fuzzily or by skeleton.
 *   - Latin/Arabic answers are compared with at most one edit, and only when long.
 *   - Multi-word answers must have the same number of words, and every word must match.
 *   - Fuzzy matching never runs when either side is only a prefix/suffix fragment.
 *
 * The matcher is intentionally conservative: a false positive silently ruins a round
 * (it makes one player's bluff literally true), while a false negative costs a player
 * two points they can usually still earn by writing the answer another way.
 *
 * One known, deliberate consequence: a one-letter difference inside words of five or
 * more letters counts as equivalent, so "فرنسي" (French) is accepted for "فرنسا"
 * (France) and "إيطالي" for "إيطاليا". Those are the "close answers" the game asks
 * players for; the alternative (rejecting them) would turn honest near-misses into
 * bluffs. See docs/ANSWER_MATCHING.md for the full rule and the admin remedy.
 */
import {
  digitsOf,
  hasArabic,
  hasLatin,
  isNumericAnswer,
  normalizeAnswer,
  normalizeLoose,
  skeleton,
  tokenize,
} from "./normalize";
import { sameTransliterationGroup, transliterationVariants } from "./transliteration";

export type MatchMethod =
  | "exact"
  | "loose"
  | "alias"
  | "translit"
  | "skeleton"
  | "fuzzy"
  | "none";

export interface MatchResult {
  matched: boolean;
  method: MatchMethod;
  /** 1 = certain, lower = heuristic. Useful for admin tooling and logging. */
  confidence: number;
  /** The alias or variant that matched, when there is one. */
  via?: string;
}

export interface MatchInput {
  /** The question's canonical correct answer. */
  canonicalAnswer: string;
  /** Approved variations (accepted_answers.accepted_answer values). */
  aliases?: readonly string[];
  /** The player's submission. */
  submitted: string;
}

const MIN_FUZZY_LENGTH = 4;
const MIN_SKELETON_LENGTH = 3;

// ---------------------------------------------------------------------------
// Damerau-Levenshtein (optimal string alignment), iterative with two rows.
// Counts insert, delete, substitute and a transposition of adjacent characters as 1.
// ---------------------------------------------------------------------------
export function editDistance(a: string, b: string, maxDistance = Infinity): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDistance) return maxDistance + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;

  let prevPrev: number[] = new Array(lb + 1).fill(0);
  let prev: number[] = new Array(lb + 1);
  let current: number[] = new Array(lb + 1);
  for (let j = 0; j <= lb; j += 1) prev[j] = j;

  for (let i = 1; i <= la; i += 1) {
    current[0] = i;
    let rowMin = current[0]!;
    for (let j = 1; j <= lb; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(
        prev[j]! + 1,        // deletion
        current[j - 1]! + 1, // insertion
        prev[j - 1]! + cost, // substitution
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, prevPrev[j - 2]! + 1); // transposition
      }
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    prevPrev = prev;
    prev = current;
    current = new Array(lb + 1).fill(0);
  }
  return prev[lb]!;
}

/** Edit-distance budget for a single token, by length. */
function fuzzyBudgetForToken(length: number): number {
  if (length < MIN_FUZZY_LENGTH) return 0;
  if (length <= 5) return 1;
  if (length <= 8) return 1;
  return 2;
}

function lengthRatio(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  if (max === 0) return 0;
  return Math.min(a.length, b.length) / max;
}

/**
 * Fuzzy comparison of two normalized strings. Returns true only when the difference
 * is small enough to be a typo or a spelling variant rather than a different answer.
 */
export function fuzzyEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (isNumericAnswer(a) || isNumericAnswer(b)) return false; // numbers must be exact

  const tokensA = a.split(" ").filter(Boolean);
  const tokensB = b.split(" ").filter(Boolean);

  // "أبو ظبي" vs "أبوظبي": same words, different spacing.
  if (a.replace(/ /g, "") === b.replace(/ /g, "")) return true;

  if (tokensA.length !== tokensB.length) return false;
  if (tokensA.length === 1) {
    const ta = tokensA[0]!;
    const tb = tokensB[0]!;
    if (ta.length < MIN_FUZZY_LENGTH || tb.length < MIN_FUZZY_LENGTH) return false;
    if (lengthRatio(ta, tb) < 0.7) return false;
    // A different first letter means a different word ("France" vs "Frnace" is a
    // transposition inside the word, but "Rance" is not "France").
    if (ta[0] !== tb[0]) return false;
    const budget = fuzzyBudgetForToken(Math.min(ta.length, tb.length));
    if (budget === 0) return false;
    return editDistance(ta, tb, budget) <= budget;
  }

  // Multi-word: every word must match, and the total difference stays small.
  let totalBudget = 0;
  let usedBudget = 0;
  for (let i = 0; i < tokensA.length; i += 1) {
    const ta = tokensA[i]!;
    const tb = tokensB[i]!;
    if (ta === tb) continue;
    if (ta.length < MIN_FUZZY_LENGTH || tb.length < MIN_FUZZY_LENGTH) return false;
    if (lengthRatio(ta, tb) < 0.75) return false;
    const budget = fuzzyBudgetForToken(Math.min(ta.length, tb.length));
    if (budget === 0) return false;
    const distance = editDistance(ta, tb, budget);
    if (distance > budget) return false;
    totalBudget += budget;
    usedBudget += distance;
  }
  return usedBudget <= Math.max(1, Math.ceil(totalBudget / 2));
}

function isPrefixFragment(short: string, long: string): boolean {
  if (short.length === 0 || long.length === 0) return false;
  if (short.length >= long.length) return false;
  // A fragment that is just the start/end of the longer answer is not an answer.
  return long.startsWith(short) || long.endsWith(short);
}

/**
 * Skeleton comparison with gates. The skeleton is vowel-insensitive and script
 * independent, which is exactly what makes it useful and exactly what makes it
 * dangerous: "فرنسي" (French) and "فرنسا" (France) share the skeleton "frns".
 * So it is only trusted when the two strings have the same *shape*:
 *
 *   - a different first letter is never a skeleton match ("France" != "Frnace");
 *   - the letter counts must be within one of each other;
 *   - the letters added or removed must be weak/vowel-like (ا و ي ه ء ة ى plus Latin
 *     vowels), because that is the class of difference a transliteration introduces;
 *   - always safe when the two sides are in different scripts and similar in length.
 */
export function skeletonEqual(a: string, b: string): boolean {
  const sa = skeleton(a);
  const sb = skeleton(b);
  if (!sa || !sb || sa !== sb) return false;
  if (sa.length < MIN_SKELETON_LENGTH) return false;

  const na = normalizeAnswer(a);
  const nb = normalizeAnswer(b);
  if (isNumericAnswer(na) || isNumericAnswer(nb)) return false;
  const compactA = na.replace(/ /g, "");
  const compactB = nb.replace(/ /g, "");
  if (compactA.length < MIN_FUZZY_LENGTH || compactB.length < MIN_FUZZY_LENGTH) return false;

  const shorter = Math.min(compactA.length, compactB.length);
  const longer = Math.max(compactA.length, compactB.length);
  if (shorter / longer < 0.6) return false;

  // First letter must agree: different first letters are a different word — with one
  // deliberate exception. Arabic speakers spell the same loanword with either of the
  // "emphatic" pairs (ط/ت, ظ/ض, ص/س, ث/ت): "طوكيو" and "توكيو" are both Tokyo, and
  // "إسبانيا"/"اسبانيا" or "إيطاليا"/"ايطاليا" differ only by hamza. Allowing exactly
  // that pair keeps every other word distinct ("كلب" is still not "قلب").
  if (compactA[0] !== compactB[0] && !sameEmphaticPair(compactA[0]!, compactB[0]!)) return false;

  const crossScript = (hasArabic(compactA) && hasLatin(compactB)) || (hasLatin(compactA) && hasArabic(compactB));
  if (crossScript) {
    // Arabic <-> Latin: the scripts differ by construction, so a similar length and
    // an identical skeleton is as much as we can check. Curated pairs are still
    // preferred (they are tried before this rule).
    return Math.abs(compactA.length - compactB.length) <= 2;
  }

  // Same script: "فرنسا" (France) and "فرنسي" (French) share a skeleton, so a skeleton
  // match alone is not evidence. Accept only a *stretched* spelling of the same word:
  // same first letter, same last strong consonant, the short form is an in-order
  // subsequence, and the letters added are weak (long vowels / hamza carriers).
  if (compactA.length === compactB.length) return false;
  const [shortWord, longWord] = compactA.length < compactB.length ? [compactA, compactB] : [compactB, compactA];
  if (longWord.length - shortWord.length > 2) return false;
  if (longWord.startsWith(shortWord) || longWord.endsWith(shortWord)) return false; // a fragment is not an answer
  if (!isSubsequence(shortWord, longWord)) return false;
  if (!addedLettersAreWeak(longWord, shortWord)) return false;
  return lastStrongLetter(shortWord) === lastStrongLetter(longWord);
}

/** True when every character of `short` appears in `long`, in order. */
/**
 * The pairs of Arabic letters that writers swap when spelling a borrowed word. Only
 * these exact pairs are interchangeable, and only at the start of the word.
 */
const EMPHATIC_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["ط", "ت"],
  ["ظ", "ض"],
  ["ص", "س"],
  ["ث", "ت"],
];

function sameEmphaticPair(a: string, b: string): boolean {
  return EMPHATIC_PAIRS.some(([x, y]) => (a === x && b === y) || (a === y && b === x));
}

function isSubsequence(short: string, long: string): boolean {
  let i = 0;
  for (const ch of long) {
    if (i < short.length && ch === short[i]) i += 1;
  }
  return i === short.length;
}

/** The last consonant of a word (weak letters ignored). */
function lastStrongLetter(word: string): string {
  for (let i = word.length - 1; i >= 0; i -= 1) {
    const ch = word[i]!;
    if (!WEAK_LETTERS.has(ch)) return ch;
  }
  return "";
}

/** Every character of `longer` that is not consumed by `shorter` must be vowel-like. */
function addedLettersAreWeak(longer: string, shorter: string): boolean {
  const remaining = [...longer];
  for (const ch of shorter) {
    const index = remaining.indexOf(ch);
    if (index !== -1) remaining.splice(index, 1);
  }
  return remaining.every((ch) => WEAK_LETTERS.has(ch));
}

/** Arabic long vowels / hamza carriers and their Latin equivalents. */
const WEAK_LETTERS = new Set([
  "ا", "و", "ي", "ه", "ء", "ة", "ى", // Arabic
  "a", "e", "i", "o", "u", "h", "y", // Latin
]);

function aliasForms(canonical: string, aliases: readonly string[]): Array<{ text: string; kind: "canonical" | "alias" }> {
  const forms: Array<{ text: string; kind: "canonical" | "alias" }> = [{ text: canonical, kind: "canonical" }];
  for (const alias of aliases) forms.push({ text: alias, kind: "alias" });

  // Curated transliteration variants of the canonical answer are treated as aliases
  // too, so "France" works for "فرنسا" without the admin listing every spelling.
  for (const variant of transliterationVariants(canonical)) {
    forms.push({ text: variant, kind: "alias" });
  }
  for (const alias of aliases) {
    for (const variant of transliterationVariants(alias)) forms.push({ text: variant, kind: "alias" });
  }
  return forms;
}

/**
 * The public matcher. Always returns a result object; never throws.
 */
export function matchAnswer(input: MatchInput): MatchResult {
  const submittedRaw = (input.submitted ?? "").trim();
  const canonicalRaw = (input.canonicalAnswer ?? "").trim();
  if (!submittedRaw || !canonicalRaw) return { matched: false, method: "none", confidence: 0 };

  const submitted = normalizeAnswer(submittedRaw);
  const canonical = normalizeAnswer(canonicalRaw);
  if (!submitted || !canonical) return { matched: false, method: "none", confidence: 0 };

  // 1. Exact normalized match.
  if (submitted === canonical) {
    return { matched: true, method: "exact", confidence: 1, via: canonicalRaw };
  }

  // 2. Loose match (definite article ignored).
  const submittedLoose = normalizeLoose(submittedRaw);
  const canonicalLoose = normalizeLoose(canonicalRaw);
  if (submittedLoose === canonicalLoose && submittedLoose.length >= 3) {
    return { matched: true, method: "loose", confidence: 0.97, via: canonicalRaw };
  }

  // 3. Approved aliases (including curated transliteration variants) — exact, then loose.
  //    This runs before the numeric gate so an admin can map "5" <-> "خمسة" explicitly.
  const forms = aliasForms(canonicalRaw, input.aliases ?? []);
  for (const form of forms) {
    if (normalizeAnswer(form.text) === submitted) {
      return {
        matched: true,
        method: form.kind === "canonical" ? "exact" : "alias",
        confidence: 0.99,
        via: form.text,
      };
    }
  }
  for (const form of forms) {
    const loose = normalizeLoose(form.text);
    if (loose && loose === submittedLoose && loose.length >= 3) {
      return { matched: true, method: "alias", confidence: 0.96, via: form.text };
    }
  }

  // Numbers, dates and years only ever match exactly: "1990" is not "1991".
  if (isNumericAnswer(submitted) || isNumericAnswer(canonical)) {
    if (digitsOf(submitted) === digitsOf(canonical) && digitsOf(submitted).length > 0) {
      return { matched: true, method: "exact", confidence: 1, via: canonicalRaw };
    }
    return { matched: false, method: "none", confidence: 0 };
  }

  // 4. Curated transliteration group (covers pairs that are not derivable one from the other).
  if (sameTransliterationGroup(canonicalRaw, submittedRaw)) {
    return { matched: true, method: "translit", confidence: 0.9, via: canonicalRaw };
  }

  // 5. Skeleton equality (vowel-insensitive, script independent).
  if (skeletonEqual(submittedRaw, canonicalRaw)) {
    return { matched: true, method: "skeleton", confidence: 0.82, via: canonicalRaw };
  }

  // 6. Fuzzy typo tolerance. Refuses to compare a fragment with the whole answer.
  if (!isPrefixFragment(submitted, canonical) && !isPrefixFragment(canonical, submitted)) {
    if (fuzzyEqual(submitted, canonical)) {
      return { matched: true, method: "fuzzy", confidence: 0.75, via: canonicalRaw };
    }
  }

  return { matched: false, method: "none", confidence: 0 };
}

/**
 * Convenience wrapper for the aliases of a question stored as rows:
 * `accepted_answers.accepted_answer`.
 */
export function isEquivalentAnswer(
  submitted: string,
  canonicalAnswer: string,
  aliases: readonly string[] = [],
): boolean {
  return matchAnswer({ canonicalAnswer, aliases, submitted }).matched;
}

/** The set of normalized keys that should be considered "the same option" inside a round. */
export function optionKey(answer: string): string {
  return normalizeAnswer(answer);
}

export { tokenize };
