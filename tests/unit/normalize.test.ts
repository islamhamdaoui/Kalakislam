import { describe, expect, it } from "vitest";
import {
  digitsOf,
  hasArabic,
  hasLatin,
  isNumericAnswer,
  normalizeAnswer,
  normalizeLoose,
  skeleton,
  tokenize,
} from "@/lib/normalize";

describe("normalizeAnswer", () => {
  it("folds the Arabic letter variants that writers mix up", () => {
    expect(normalizeAnswer("ألمانيا")).toBe("المانيا");
    expect(normalizeAnswer("إسبانيا")).toBe("اسبانيا");
    expect(normalizeAnswer("آسيا")).toBe("اسيا");
    expect(normalizeAnswer("ٱلله")).toBe("الله");
    expect(normalizeAnswer("مدرسة")).toBe("مدرسه");
    expect(normalizeAnswer("مصطفى")).toBe("مصطفي");
    expect(normalizeAnswer("مؤمن")).toBe("مومن");
    expect(normalizeAnswer("سائل")).toBe("سايل");
  });

  it("removes diacritics and tatweel", () => {
    expect(normalizeAnswer("فَرَنسا")).toBe("فرنسا");
    expect(normalizeAnswer("الـجَزائِر")).toBe("الجزاير");
    expect(normalizeAnswer("سُــوريَا")).toBe("سوريا");
  });

  it("strips punctuation, collapses spaces and trims", () => {
    expect(normalizeAnswer("  فرنسا  ")).toBe("فرنسا");
    expect(normalizeAnswer("الجزائر،")).toBe("الجزاير");
    expect(normalizeAnswer("ما هو؟!")).toBe("ما هو");
    expect(normalizeAnswer("أ    ب")).toBe("ا ب");
    expect(normalizeAnswer("France!")).toBe("france");
    expect(normalizeAnswer("(Paris)")).toBe("paris");
  });

  it("lowercases and unaccents Latin text", () => {
    expect(normalizeAnswer("France")).toBe("france");
    expect(normalizeAnswer("FRÀNCE")).toBe("france");
    expect(normalizeAnswer("Frànçe")).toBe("france");
    expect(normalizeAnswer("ÉCOLE")).toBe("ecole");
    expect(normalizeAnswer("Zürich")).toBe("zurich");
  });

  it("folds Arabic-Indic and Persian digits to ASCII", () => {
    expect(normalizeAnswer("٢٠٢٤")).toBe("2024");
    expect(normalizeAnswer("٨٨")).toBe("88");
    expect(normalizeAnswer("۱۹۹۰")).toBe("1990");
  });

  it("keeps existing separators out but does not glue words together", () => {
    expect(normalizeAnswer("أبو ظبي")).toBe("ابو ظبي");
    expect(normalizeAnswer("ABC-123  x")).toBe("abc123 x");
  });

  it("handles empty and whitespace-only input", () => {
    expect(normalizeAnswer("")).toBe("");
    expect(normalizeAnswer("   ")).toBe("");
    expect(normalizeAnswer("!!!")).toBe("");
  });

  it("is idempotent", () => {
    const samples = ["فَرَنسا", "Frànçe!", "الجزائرُ", "٢٠٢٤", "  أبو   ظبي "];
    for (const s of samples) {
      expect(normalizeAnswer(normalizeAnswer(s))).toBe(normalizeAnswer(s));
    }
  });
});

describe("normalizeLoose", () => {
  it("drops a leading definite article", () => {
    expect(normalizeLoose("الجزائر")).toBe("جزاير");
    expect(normalizeLoose("جزائر")).toBe("جزاير");
    expect(normalizeLoose("الجزائرُ")).toBe("جزاير");
  });

  it("does not strip short words or non-prefixed words", () => {
    expect(normalizeLoose("ال")).toBe("ال");
    expect(normalizeLoose("الان")).toBe("الان");
    // Too short after the article would be a different word, so it is left alone.
    expect(normalizeLoose("المانيا")).toBe("مانيا");
    expect(normalizeLoose("الهند")).toBe("هند");
  });
});

describe("skeleton", () => {
  it("collapses transliteration variants of the same name", () => {
    const forms = ["France", "Francia", "Fransa", "فرنسا"];
    const skeletons = new Set(forms.map((f) => skeleton(f)));
    expect(skeletons.size).toBe(1);
    expect(skeleton("France")).toBe("frns");
    // "França" folds to "franca", which the curated transliteration table covers instead.
    expect(skeleton("França")).toBe("frnk");
  });

  it("collapses Arabic and Latin spellings of cities", () => {
    expect(skeleton("باريس")).toBe(skeleton("Paris"));
    expect(skeleton("لندن")).toBe(skeleton("London"));
    expect(skeleton("روما")).toBe(skeleton("Rome"));
  });

  it("keeps genuinely different words apart", () => {
    expect(skeleton("France")).not.toBe(skeleton("Spain"));
    expect(skeleton("باريس")).not.toBe(skeleton("برلين"));
    expect(skeleton("المانيا")).not.toBe(skeleton("الهند"));
  });

  it("returns an empty skeleton for empty or punctuation-only input", () => {
    expect(skeleton("")).toBe("");
    expect(skeleton("!!!")).toBe("");
  });
});

describe("helpers", () => {
  it("detects scripts", () => {
    expect(hasArabic("فرنسا")).toBe(true);
    expect(hasArabic("France")).toBe(false);
    expect(hasLatin("France")).toBe(true);
    expect(hasLatin("فرنسا")).toBe(false);
  });

  it("extracts digits and recognises numeric answers", () => {
    expect(digitsOf("٢٠٢٤")).toBe("2024");
    expect(digitsOf("سنة 1990")).toBe("1990");
    expect(isNumericAnswer("1990")).toBe(true);
    expect(isNumericAnswer("فرنسا")).toBe(false);
  });

  it("tokenizes on normalized whitespace", () => {
    expect(tokenize("  أبو   ظبي ")).toEqual(["ابو", "ظبي"]);
    expect(tokenize("France")).toEqual(["france"]);
  });
});
