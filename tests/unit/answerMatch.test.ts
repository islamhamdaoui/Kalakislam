import { describe, expect, it } from "vitest";
import { editDistance, fuzzyEqual, matchAnswer, skeletonEqual } from "@/lib/answerMatch";
import { sameTransliterationGroup, transliterationVariants } from "@/lib/transliteration";

const answer = (
  submitted: string,
  canonicalAnswer: string,
  aliases: string[] = [],
) => matchAnswer({ canonicalAnswer, aliases, submitted });

describe("editDistance", () => {
  it("counts insertions, deletions, substitutions and transpositions", () => {
    expect(editDistance("فرنسا", "فرنسا")).toBe(0);
    expect(editDistance("france", "france")).toBe(0);
    expect(editDistance("france", "fransa")).toBe(2); // two substitutions (c->s, e->a)
    expect(editDistance("france", "frans")).toBe(2); // c->s and e dropped
    expect(editDistance("france", "frnce")).toBe(1); // deletion
    expect(editDistance("france", "frances")).toBe(1); // insertion
    expect(editDistance("france", "franse")).toBe(1); // substitution
    expect(editDistance("france", "frnace")).toBe(1); // transposition
    expect(editDistance("cat", "dog")).toBe(3);
  });

  it("respects the max distance cut-off", () => {
    expect(editDistance("abcdef", "zzzzzz", 1)).toBeGreaterThan(1);
  });
});

describe("matchAnswer — the brief's example", () => {
  it("recognises spelling variants, transliterations and the Latin form of فرنسا", () => {
    const results = ["فرنسا", "فرانسيا", "فرونسا", "France", "Francia"].map((s) => answer(s, "فرنسا"));
    for (const result of results) {
      expect(result.matched, JSON.stringify(result)).toBe(true);
    }
    expect(answer("فرنسا", "فرنسا").method).toBe("exact");
    expect(answer("France", "فرنسا").matched).toBe(true);
    expect(answer("França", "فرنسا").matched).toBe(true);
    // stretched Arabic spellings of the same name
    expect(answer("فرانسا", "فرنسا").matched).toBe(true);
    expect(answer("فرونسا", "فرنسا").matched).toBe(true);
    expect(answer("فرانسيا", "فرنسا").matched).toBe(true);
  });

  it("rejects confidently wrong answers to the same question", () => {
    for (const wrong of ["ألمانيا", "إسبانيا", "Italy", "Paris", "باريس", "فرن", "فرنساااا"]) {
      expect(answer(wrong, "فرنسا").matched, wrong).toBe(false);
    }
  });
});

describe("matchAnswer — Arabic variants", () => {
  it("matches hamza/alef and ta-marbuta variants exactly", () => {
    expect(answer("المانيا", "ألمانيا")).toMatchObject({ matched: true, method: "exact" });
    expect(answer("مدرسه", "مدرسة")).toMatchObject({ matched: true, method: "exact" });
    expect(answer("مصطفى", "مصطفي")).toMatchObject({ matched: true });
    expect(answer("اسبانيا", "إسبانيا")).toMatchObject({ matched: true, method: "exact" });
  });

  it("matches through the definite article", () => {
    expect(answer("جزائر", "الجزائر")).toMatchObject({ matched: true, method: "loose" });
    expect(answer("الجزائر", "جزائر")).toMatchObject({ matched: true, method: "loose" });
  });

  it("matches small Arabic typos", () => {
    expect(answer("الجزاءر", "الجزائر").matched).toBe(true); // hamza written as bare alef? -> normalized equal
    expect(answer("سعوديه", "السعودية").matched).toBe(true);
    expect(answer("بغدات", "بغداد").matched).toBe(true); // one-letter typo
    expect(answer("الخرطون", "الخرطوم").matched).toBe(true);
  });

  it("refuses short answers with a difference", () => {
    expect(answer("عمان", "عمان").matched).toBe(true);
    expect(answer("عمان", "عمانه").matched).toBe(false);
    expect(answer("دبي", "دبا").matched).toBe(false);
    expect(answer("قطر", "قطن").matched).toBe(false);
    expect(answer("بار", "باريس").matched).toBe(false);
  });

  it("refuses fragments of the answer", () => {
    expect(answer("جزائر", "الجزائر").matched).toBe(true); // known variant via loose
    expect(answer("فرنس", "فرنسا").matched).toBe(false); // 4-letter fragment
    expect(answer("فرن", "فرنسا").matched).toBe(false);
    // Documented near-equivalence: one letter apart in a 5+ letter word counts as "close".
    expect(answer("فرنسي", "فرنسا")).toMatchObject({ matched: true, method: "fuzzy" });
    expect(answer("باريس", "بار").matched).toBe(false);
    expect(answer("المان", "المانيا").matched).toBe(false);
  });
});

describe("matchAnswer — numbers stay exact", () => {
  it("never fuzzes years or counts", () => {
    expect(answer("1990", "1990").matched).toBe(true);
    expect(answer("1990", "1991").matched).toBe(false);
    expect(answer("1990", "199").matched).toBe(false);
    expect(answer("١٩٩٠", "1990").matched).toBe(true);
    expect(answer("٤٢", "42").matched).toBe(true);
    expect(answer("42", "43").matched).toBe(false);
  });

  it("matches a numeric canonical answer written in words only via an explicit alias", () => {
    expect(answer("خمسة", "5").matched).toBe(false);
    expect(answer("خمسة", "5", ["خمسة"]).matched).toBe(true);
  });
});

describe("matchAnswer — aliases", () => {
  it("uses an explicit alias, exact and loose", () => {
    expect(answer("France", "فرنسا", ["France"])).toMatchObject({ matched: true, method: "alias" });
    expect(answer("La France", "فرنسا", ["France"]).matched).toBe(false);
    expect(answer("الجزيرة", "الجزيرة", []).matched).toBe(true);
    expect(answer("République algérienne", "الجزائر", ["Republique algerienne"])).toMatchObject({
      matched: true,
      method: "alias",
    });
  });

  it("prefers the canonical method when the answer is already the canonical one", () => {
    expect(answer("فرنسا", "فرنسا", ["France"]).method).toBe("exact");
  });

  it("does not treat an alias as a license to fuzz arbitrary other answers", () => {
    expect(answer("ألمانيا", "فرنسا", ["France"]).matched).toBe(false);
  });
});

describe("matchAnswer — Latin and transliteration", () => {
  it("matches Latin transliterations of Arabic answers", () => {
    expect(answer("Algeria", "الجزائر").matched).toBe(true);
    expect(answer("Egypt", "مصر").matched).toBe(true);
    expect(answer("Cairo", "القاهرة").matched).toBe(true);
    expect(answer("Paris", "باريس").matched).toBe(true);
    expect(answer("Rome", "روما").matched).toBe(true);
  });

  it("matches Arabic answers for Latin canonical answers", () => {
    expect(answer("فرنسا", "France").matched).toBe(true);
    expect(answer("مصر", "Egypt").matched).toBe(true);
  });

  it("exposes the transliteration groups it uses", () => {
    expect(transliterationVariants("France")).toContain("فرنسا");
    expect(transliterationVariants("فرنسا")).toContain("france");
    expect(sameTransliterationGroup("France", "Francia")).toBe(true);
    expect(sameTransliterationGroup("France", "Spain")).toBe(false);
  });

  it("does not let transliteration match a different country", () => {
    expect(answer("Algeria", "مصر").matched).toBe(false);
    expect(answer("Madrid", "باريس").matched).toBe(false);
    expect(answer("España", "فرنسا").matched).toBe(false);
  });

  it("tolerates one Latin typo in longer words only", () => {
    expect(answer("Frnace", "France").matched).toBe(true); // transposition
    expect(answer("Framce", "France").matched).toBe(true); // substitution
    expect(answer("Fracne", "France").matched).toBe(true);
    expect(answer("F", "France").matched).toBe(false);
    expect(answer("Fr", "France").matched).toBe(false);
    expect(answer("Fra", "France").matched).toBe(false);
    expect(answer("Fran", "France").matched).toBe(false);
  });
});

describe("matchAnswer — multi-word answers", () => {
  it("ignores spacing differences and matches word by word", () => {
    expect(answer("ابوظبي", "أبو ظبي").matched).toBe(true);
    expect(answer("ابو ظبى", "أبو ظبي").matched).toBe(true);
    expect(answer("ابو ظبی", "أبو ظبي").matched).toBe(true);
    expect(answer("ابو دبي", "أبو ظبي").matched).toBe(false);
    expect(answer("ظبي", "أبو ظبي").matched).toBe(false);
    expect(answer("ابو", "أبو ظبي").matched).toBe(false);
  });

  it("requires the same number of words", () => {
    expect(answer("south korea", "South Korea").matched).toBe(true);
    expect(answer("korea", "South Korea").matched).toBe(false);
    expect(answer("south", "South Korea").matched).toBe(false);
  });
});

describe("matchAnswer — garbage in, safe out", () => {
  it("never matches empty or punctuation-only submissions", () => {
    for (const junk of ["", "   ", "!!!", "؟؟", "-", "..."]) {
      expect(answer(junk, "فرنسا").matched, junk).toBe(false);
    }
  });

  it("never throws on odd input", () => {
    const odd = ["\u0000\u0001", "🤔", "a".repeat(500), "فرنسا\n"];
    for (const value of odd) {
      expect(() => answer(value, "فرنسا")).not.toThrow();
    }
  });

  it("does not match on the strength of a couple of shared letters", () => {
    expect(fuzzyEqual("المانيا", "الجزائر")).toBe(false);
    expect(fuzzyEqual("مصر", "مصير")).toBe(false);
    expect(skeletonEqual("المانيا", "الهند")).toBe(false);
    expect(answer("جزاير", "فرنسا").matched).toBe(false);
  });
});

describe("confidence ordering", () => {
  it("ranks exact above alias above heuristic methods", () => {
    const exact = answer("فرنسا", "فرنسا");
    const alias = answer("France", "فرنسا", ["France"]);
    const fuzzy = answer("Frnace", "France");
    expect(exact.confidence).toBeGreaterThan(alias.confidence);
    expect(alias.confidence).toBeGreaterThan(fuzzy.confidence);
  });
});
