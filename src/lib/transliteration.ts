/**
 * Arabic <-> Latin place-name / common-word transliteration keys.
 *
 * This is a small, curated bridge, not a general translation engine. Its only job is
 * to let a player answer "France" (or "Francia", "Fransa") when the bank's canonical
 * answer is "فرنسا", and vice versa, without the admin having to type every variant.
 *
 * Everything it produces is still subject to the same strictness rules as any other
 * alias in src/lib/answerMatch.ts, and anything it gets wrong can be corrected by
 * adding an accepted_answer row for that one question.
 */
import { normalizeAnswer } from "./normalize";

/** Pairs: [Arabic, Latin]. Latin entries may list several spellings. */
const RAW_PAIRS: Array<[string, string[]]> = [
  // Countries that come up constantly in Arabic quizzes
  ["فرنسا", ["france", "francia", "fransa", "franca"]],
  ["ايطاليا", ["italy", "italia", "italie"]],
  ["المانيا", ["germany", "alemania", "allemagne", "deutschland"]],
  ["اسبانيا", ["spain", "espana", "espagne", "spanien"]],
  ["انجلترا", ["england", "angleterre", "inglaterra"]],
  ["بريطانيا", ["britain", "britain", "great britain", "uk", "united kingdom", "royaume uni"]],
  ["تركيا", ["turkey", "turquia", "turkiye", "turquie"]],
  ["مصر", ["egypt", "egipto", "egypte"]],
  ["الجزاير", ["algeria", "argelia", "algerie"]],
  ["المغرب", ["morocco", "marruecos", "maroc"]],
  ["تونس", ["tunisia", "tunez", "tunisie"]],
  ["ليبيا", ["libya", "libia", "libye"]],
  ["السعوديه", ["saudi arabia", "arabia saudita", "arabie saoudite"]],
  ["العراق", ["iraq", "irak", "iraque"]],
  ["سوريا", ["syria", "siria", "syrie"]],
  ["لبنان", ["lebanon", "libano", "liban"]],
  ["الاردن", ["jordan", "jordania", "jordanie"]],
  ["فلسطين", ["palestine", "palestina"]],
  ["اليمن", ["yemen", "yemen"]],
  ["السودان", ["sudan", "sudan"]],
  ["الصومال", ["somalia", "somalia"]],
  ["اثيوبيا", ["ethiopia", "etiopia", "ethiopie"]],
  ["نيجيريا", ["nigeria", "nigeria"]],
  ["كينيا", ["kenya", "kenia"]],
  ["الصين", ["china", "china"]],
  ["اليابان", ["japan", "japon", "japon"]],
  ["كوريا", ["korea", "corea", "coree"]],
  ["الهند", ["india", "india", "inde"]],
  ["باكستان", ["pakistan", "paquistan", "pakistan"]],
  ["روسيا", ["russia", "rusia", "russie"]],
  ["اوكرانيا", ["ukraine", "ucrania", "ukraine"]],
  ["بولندا", ["poland", "polonia", "pologne"]],
  ["اليونان", ["greece", "grecia", "grece"]],
  ["البرتغال", ["portugal", "portugal"]],
  ["هولندا", ["netherlands", "holanda", "pays bas", "holland"]],
  ["بلجيكا", ["belgium", "belgica", "belgique"]],
  ["سويسرا", ["switzerland", "suiza", "suisse"]],
  ["النمسا", ["austria", "austria", "autriche"]],
  ["السويد", ["sweden", "suecia", "suede"]],
  ["النرويج", ["norway", "noruega", "norvege"]],
  ["الدنمارك", ["denmark", "dinamarca", "danemark"]],
  ["فنلندا", ["finland", "finlandia", "finlande"]],
  ["ايسلندا", ["iceland", "islandia", "islande"]],
  ["ايرلندا", ["ireland", "irlanda", "irlande"]],
  ["المكسيك", ["mexico", "mexico", "mexique"]],
  ["البرازيل", ["brazil", "brasil", "bresil"]],
  ["الارجنتين", ["argentina", "argentina", "argentine"]],
  ["كندا", ["canada", "canada"]],
  ["امريكا", ["usa", "united states", "america", "estados unidos", "etats unis"]],
  ["استراليا", ["australia", "australia", "australie"]],
  ["نيوزيلندا", ["new zealand", "nueva zelanda", "nouvelle zelande"]],
  ["اندونيسيا", ["indonesia", "indonesia", "indonesie"]],
  ["ماليزيا", ["malaysia", "malasia", "malaisie"]],
  ["ايران", ["iran", "iran"]],
  ["افغانستان", ["afghanistan", "afganistan", "afghanistan"]],
  ["كازاخستان", ["kazakhstan", "kazajistan", "kazakhstan"]],
  ["المجر", ["hungary", "hungria", "hongrie"]],
  ["رومانيا", ["romania", "rumania", "roumanie"]],
  ["بلغاريا", ["bulgaria", "bulgaria", "bulgarie"]],
  ["صربيا", ["serbia", "serbia", "serbie"]],
  ["كرواتيا", ["croatia", "croacia", "croatie"]],
  ["تشيكيا", ["czechia", "chequia", "tchequie", "czech republic"]],
  ["سلوفاكيا", ["slovakia", "eslovaquia", "slovaquie"]],
  ["جورجيا", ["georgia", "georgia", "georgie"]],
  ["ارمينيا", ["armenia", "armenia", "armenie"]],
  ["اذربيجان", ["azerbaijan", "azerbaiyan", "azerbaidjan"]],
  ["ميانمار", ["myanmar", "myanmar", "birmanie", "burma"]],
  ["تايلاند", ["thailand", "tailandia", "thailande"]],
  ["فيتنام", ["vietnam", "vietnam"]],
  ["الفلبين", ["philippines", "filipinas", "philippines"]],
  ["سنغافوره", ["singapore", "singapur", "singapour"]],
  ["بنغلاديش", ["bangladesh", "bangladesh"]],
  ["سريلانكا", ["sri lanka", "sri lanka"]],
  ["نيبال", ["nepal", "nepal"]],
  ["المغرب العربي", ["maghreb", "magreb", "maghreb"]],
  ["الخليج", ["gulf", "golfo", "golfe"]],

  // Capitals and major cities
  ["باريس", ["paris", "paris"]],
  ["لندن", ["london", "londres", "londres"]],
  ["روما", ["rome", "roma", "rome"]],
  ["مدريد", ["madrid", "madrid"]],
  ["برلين", ["berlin", "berlin", "berlin"]],
  ["فيينا", ["vienna", "viena", "vienne"]],
  ["اثينا", ["athens", "atenas", "athenes"]],
  ["موسكو", ["moscow", "moscu", "moscou"]],
  ["بكين", ["beijing", "pekin", "pekin"]],
  ["كوريا الشماليه", ["north korea", "corea del norte", "coree du nord"]],
  ["كوريا الجنوبيه", ["south korea", "corea del sur", "coree du sud"]],
  ["طوكيو", ["tokyo", "tokio", "tokio", "توكيو"]],
  ["القاهره", ["cairo", "el cairo", "le caire"]],
  ["الجزايره", ["algiers", "argel", "alger"]],
  ["الرباط", ["rabat", "rabat"]],
  ["تونس العاصمه", ["tunis", "tunez", "tunis"]],
  ["الخرطوم", ["khartoum", "jartum", "khartoum"]],
  ["بغداد", ["baghdad", "bagdad", "bagdad"]],
  ["دمشق", ["damascus", "damasco", "damas"]],
  ["بيروت", ["beirut", "beirut", "beyrouth"]],
  ["عمان", ["amman", "aman", "ammam"]],
  ["الرياض", ["riyadh", "riad", "riad"]],
  ["الدوحه", ["doha", "doha", "doha"]],
  ["الكويت", ["kuwait", "kuwait"]],
  ["الددار البيضاء", ["casablanca", "casablanca"]],
  ["اسطنبول", ["istanbul", "estambul", "istanbul"]],
  ["نيويورك", ["new york", "nueva york", "new york"]],
  ["واشنطن", ["washington", "washington"]],
  ["لوس انجلوس", ["los angeles", "los angeles"]],
  ["دبي", ["dubai", "dubai", "dubai"]],
  ["القدس", ["jerusalem", "jerusalen", "jerusalem"]],
  ["مكه", ["mecca", "meca", "la mecque"]],
  ["المدينه", ["medina", "medina", "medine"]],
  ["الاسكندريه", ["alexandria", "alejandria", "alexandrie"]],
  ["مراكش", ["marrakesh", "marruecos", "marrakech"]],
  ["وهران", ["oran", "oran", "oran"]],
  ["قسنطينه", ["constantine", "constantina", "constantine"]],
  ["عنابه", ["annaba", "annaba", "annaba"]],
  ["تلمسان", ["tlemcen", "tremecen", "tlemcen"]],
  ["بجایه", ["bejaia", "bugia", "bejaia"]],
  ["سطيف", ["setif", "setif", "setif"]],
  ["باتنه", ["batna", "batna", "batna"]],
  ["البحر المتوسط", ["mediterranean", "mediterraneo", "mediterranee"]],
  ["الاطلس", ["atlas", "atlas", "atlas"]],
  ["الصحراء الكبرى", ["sahara", "sahara", "sahara"]],
  ["النيل", ["nile", "nilo", "nil"]],
  ["الامازون", ["amazon", "amazonas", "amazone"]],
  ["الاندلس", ["andalusia", "andalucia", "andalousie"]],
  ["قرطبه", ["cordoba", "cordoba", "cordoue"]],
  ["اشبيليه", ["seville", "sevilla", "seville"]],
  ["غرناطه", ["granada", "granada", "grenade"]],
  ["بابل", ["babylon", "babilonia", "babylone"]],
  ["روما القديمه", ["ancient rome", "roma antigua", "rome antique"]],
  ["الاسكندريه القديمه", ["alexandria", "alejandria", "alexandrie"]],

  // Very common quiz words / names
  ["القران", ["quran", "koran", "coran"]],
  ["الانجليزيه", ["english", "ingles", "anglais"]],
  ["الفرنسيه", ["french", "frances", "francais"]],
  ["العربيه", ["arabic", "arabe", "arabe"]],
  ["الاسبانيه", ["spanish", "espanol", "espagnol"]],
  ["الالمانيه", ["german", "aleman", "allemand"]],
  ["الرياضيات", ["mathematics", "matematicas", "mathematiques", "maths"]],
  ["الفيزياء", ["physics", "fisica", "physique"]],
  ["الكيمياء", ["chemistry", "quimica", "chimie"]],
  ["الاحياء", ["biology", "biologia", "biologie"]],
  ["المريخ", ["mars", "marte", "mars"]],
  ["الزهره", ["venus", "venus", "venus"]],
  ["المشتري", ["jupiter", "jupiter", "jupiter"]],
  ["زحل", ["saturn", "saturno", "saturne"]],
  ["عطارد", ["mercury", "mercurio", "mercure"]],
  ["الارض", ["earth", "tierra", "terre"]],
  ["الشمس", ["sun", "sol", "soleil"]],
  ["القمر", ["moon", "luna", "lune"]],
  ["الاكسجين", ["oxygen", "oxigeno", "oxygene"]],
  ["الهيدروجين", ["hydrogen", "hidrogeno", "hydrogene"]],
  ["الذهب", ["gold", "oro", "or"]],
  ["الفضه", ["silver", "plata", "argent"]],
  ["الحديد", ["iron", "hierro", "fer"]],
  ["الماء", ["water", "agua", "eau"]],
  ["الدم", ["blood", "sangre", "sang"]],
  ["القلب", ["heart", "corazon", "coeur"]],
  ["الرئه", ["lung", "pulmon", "poumon"]],
  ["الكبد", ["liver", "higado", "foie"]],
  ["الدماغ", ["brain", "cerebro", "cerveau"]],
  ["العين", ["eye", "ojo", "oeil"]],
  ["الاذن", ["ear", "oido", "oreille"]],
  ["الانف", ["nose", "nariz", "nez"]],
  ["القدم", ["foot", "pie", "pied"]],
  ["اليد", ["hand", "mano", "main"]],
  ["الاسد", ["lion", "leon", "lion"]],
  ["النمر", ["tiger", "tigre", "tigre"]],
  ["الفيل", ["elephant", "elefante", "elephant"]],
  ["الجمل", ["camel", "camello", "chameau"]],
  ["الحصان", ["horse", "caballo", "cheval"]],
  ["القط", ["cat", "gato", "chat"]],
  ["الكلب", ["dog", "perro", "chien"]],
  ["النسر", ["eagle", "aguila", "aigle"]],
  ["الحوت", ["whale", "ballena", "baleine"]],
  ["الدلفين", ["dolphin", "delfin", "dauphin"]],
  ["القرش", ["shark", "tiburon", "requin"]],
  ["الاخطبوط", ["octopus", "pulpo", "pieuvre"]],
  ["البطريق", ["penguin", "pinguino", "pingouin"]],
  ["الزرافه", ["giraffe", "jirafa", "girafe"]],
  ["الفهد", ["cheetah", "guepardo", "guepard"]],
  ["الدب", ["bear", "oso", "ours"]],
  ["الذيب", ["wolf", "lobo", "loup"]],
  ["الثعلب", ["fox", "zorro", "renard"]],
  ["الارنب", ["rabbit", "conejo", "lapin"]],
  ["النحله", ["bee", "abeja", "abeille"]],
  ["النمله", ["ant", "hormiga", "fourmi"]],
  ["العنكبوت", ["spider", "arana", "araignee"]],
  ["الفراشه", ["butterfly", "mariposa", "papillon"]],
  ["الشجره", ["tree", "arbol", "arbre"]],
  ["الورده", ["rose", "rosa", "rose"]],
];

export interface TransliterationEntry {
  /** normalized Arabic key */
  ar: string;
  /** normalized Latin spellings */
  latin: string[];
  /** the full set of keys this entry links together */
  keys: string[];
}

function buildEntries(): TransliterationEntry[] {
  const entries: TransliterationEntry[] = [];
  for (const [arabic, latinList] of RAW_PAIRS) {
    const ar = normalizeAnswer(arabic);
    const latin = latinList.map(normalizeAnswer).filter(Boolean);
    const keys = Array.from(new Set([ar, ...latin].filter(Boolean)));
    if (keys.length > 1) entries.push({ ar, latin, keys });
  }
  return entries;
}

let cachedEntries: TransliterationEntry[] | null = null;
let cachedIndex: Map<string, string[]> | null = null;

function entries(): TransliterationEntry[] {
  if (!cachedEntries) cachedEntries = buildEntries();
  return cachedEntries;
}

function index(): Map<string, string[]> {
  if (cachedIndex) return cachedIndex;
  const map = new Map<string, string[]>();
  for (const entry of entries()) {
    for (const key of entry.keys) {
      const existing = map.get(key);
      if (existing) existing.push(...entry.keys.filter((k) => !existing.includes(k)));
      else map.set(key, [...entry.keys]);
    }
  }
  cachedIndex = map;
  return map;
}

/**
 * Returns the other spellings known for this answer (empty when unknown).
 * "France" -> ["france", "francia", "fransa", "franca", "فرنسا"]
 * "فرنسا"  -> the same set.
 */
export function transliterationVariants(input: string): string[] {
  const key = normalizeAnswer(input);
  if (!key) return [];
  const found = index().get(key);
  return found ? [...found] : [];
}

/** Do two answers belong to the same curated transliteration group? */
export function sameTransliterationGroup(a: string, b: string): boolean {
  const ka = normalizeAnswer(a);
  const kb = normalizeAnswer(b);
  if (!ka || !kb) return false;
  const group = index().get(ka);
  return Boolean(group && group.includes(kb));
}
