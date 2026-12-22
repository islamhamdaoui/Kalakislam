/**
 * Starter question bank.
 *
 * A deliberately modest, fact-checked set to make the game playable on day one.
 * It is data, not code: grow it from the admin panel or with `npm run questions:import`.
 *
 * Convention: `answer` is the single canonical correct answer (short, in Arabic).
 * `aliases` holds the variants players actually type: spelling variants, Latin
 * transliterations, and common alternative names.
 */
export type Difficulty = "easy" | "medium" | "hard";

export interface SeedQuestion {
  category: string;
  subcategory?: string;
  question: string;
  answer: string;
  aliases?: string[];
  difficulty: Difficulty;
  explanation?: string;
}

export const SEED_QUESTIONS: SeedQuestion[] = [
  // ------------------------------------------------------------------ الجغرافيا
  { category: "geography", subcategory: "geography-capitals", question: "ما هي عاصمة فرنسا؟", answer: "باريس", aliases: ["Paris"], difficulty: "easy", explanation: "باريس هي عاصمة فرنسا وأكبر مدنها." },
  { category: "geography", subcategory: "geography-rivers", question: "ما أطول نهر في أفريقيا؟", answer: "النيل", aliases: ["نهر النيل", "Nile"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-countries", question: "ما أكبر دولة في العالم من حيث المساحة؟", answer: "روسيا", aliases: ["Russia"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-capitals", question: "ما هي عاصمة اليابان؟", answer: "طوكيو", aliases: ["Tokyo"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-countries", question: "في أي قارة تقع الجزائر؟", answer: "أفريقيا", aliases: ["افريقيا", "Africa"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-rivers", question: "ما أكبر محيط في العالم؟", answer: "المحيط الهادئ", aliases: ["الهادئ", "باسيفيك", "Pacific", "Pacific Ocean"], difficulty: "medium" },
  { category: "geography", subcategory: "geography-capitals", question: "ما هي عاصمة أستراليا؟", answer: "كانبيرا", aliases: ["كانبرا", "Canberra"], difficulty: "medium" },
  { category: "geography", subcategory: "geography-mountains", question: "ما أعلى جبل في العالم؟", answer: "إيفرست", aliases: ["ايفرست", "قمة إيفرست", "Everest", "Mount Everest"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-capitals", question: "ما هي عاصمة كندا؟", answer: "أوتاوا", aliases: ["اوتاوا", "Ottawa"], difficulty: "medium" },
  { category: "geography", subcategory: "geography-countries", question: "ما أصغر دولة في العالم من حيث المساحة؟", answer: "الفاتيكان", aliases: ["دولة الفاتيكان", "Vatican"], difficulty: "medium" },
  { category: "geography", subcategory: "geography-capitals", question: "ما هي عاصمة إسبانيا؟", answer: "مدريد", aliases: ["Madrid"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-rivers", question: "ما البحر الذي يفصل بين أوروبا وأفريقيا؟", answer: "البحر الأبيض المتوسط", aliases: ["المتوسط", "البحر المتوسط", "Mediterranean"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-capitals", question: "ما هي عاصمة المغرب؟", answer: "الرباط", aliases: ["Rabat"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-countries", question: "ما الدولة التي تُلقّب ببلاد الشمس المشرقة؟", answer: "اليابان", aliases: ["Japan"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-landmarks", question: "ما أكبر صحراء حارة في العالم؟", answer: "الصحراء الكبرى", aliases: ["الصحراء الافريقية", "Sahara"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-capitals", question: "ما هي عاصمة تركيا؟", answer: "أنقرة", aliases: ["انقرة", "Ankara"], difficulty: "medium" },
  { category: "geography", subcategory: "geography-rivers", question: "ما النهر الذي يمر بمدينة بغداد؟", answer: "دجلة", aliases: ["نهر دجلة", "Tigris"], difficulty: "medium" },
  { category: "geography", subcategory: "geography-capitals", question: "ما هي عاصمة مصر؟", answer: "القاهرة", aliases: ["Cairo"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-countries", question: "ما أكبر جزيرة في العالم؟", answer: "غرينلاند", aliases: ["Greenland"], difficulty: "medium" },
  { category: "geography", subcategory: "geography-capitals", question: "ما هي عاصمة ألمانيا؟", answer: "برلين", aliases: ["Berlin"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-capitals", question: "ما هي عاصمة المملكة العربية السعودية؟", answer: "الرياض", aliases: ["Riyadh"], difficulty: "easy" },
  { category: "geography", subcategory: "geography-countries", question: "ما الدولة الأوروبية التي تقع عاصمتها على ضفاف نهر السين؟", answer: "فرنسا", aliases: ["France", "Francia", "Fransa"], difficulty: "easy", explanation: "عاصمة فرنسا هي باريس، وتقع على ضفاف نهر السين." },

  // ------------------------------------------------------------------ التاريخ
  { category: "history", subcategory: "history-events", question: "في أي عام بدأت الحرب العالمية الأولى؟", answer: "1914", difficulty: "medium" },
  { category: "history", subcategory: "history-events", question: "في أي عام انتهت الحرب العالمية الثانية؟", answer: "1945", difficulty: "medium" },
  { category: "history", subcategory: "history-islamic", question: "من هو أول خليفة للمسلمين؟", answer: "أبو بكر الصديق", aliases: ["ابو بكر", "ابو بكر الصديق"], difficulty: "medium" },
  { category: "history", subcategory: "history-ancient", question: "أي حضارة قديمة بنت الأهرامات؟", answer: "الفراعنة", aliases: ["مصر القديمة", "قدماء المصريين", "Pharaohs"], difficulty: "easy" },
  { category: "history", subcategory: "history-events", question: "في أي عام استقلّت الجزائر؟", answer: "1962", difficulty: "easy" },
  { category: "history", subcategory: "history-islamic", question: "من هو القائد الذي فتح مصر في عهد عمر بن الخطاب؟", answer: "عمرو بن العاص", aliases: ["عمرو بن العاص"], difficulty: "medium" },
  { category: "history", subcategory: "history-figures", question: "من هو مؤسس علم الاجتماع وصاحب كتاب «المقدمة»؟", answer: "ابن خلدون", difficulty: "medium" },
  { category: "history", subcategory: "history-events", question: "في أي عام سقطت غرناطة آخر معاقل المسلمين في الأندلس؟", answer: "1492", difficulty: "hard" },
  { category: "history", subcategory: "history-figures", question: "من هو القائد الذي حرّر القدس من الصليبيين؟", answer: "صلاح الدين الأيوبي", aliases: ["صلاح الدين"], difficulty: "easy" },
  { category: "history", subcategory: "history-empires", question: "ما الإمبراطورية التي أسّسها جنكيز خان؟", answer: "المغول", aliases: ["الامبراطورية المغولية", "Mongol"], difficulty: "medium" },
  { category: "history", subcategory: "history-events", question: "من هو البحّار الذي وصل إلى أمريكا عام 1492؟", answer: "كولومبوس", aliases: ["كريستوفر كولومبوس", "Columbus"], difficulty: "easy" },
  { category: "history", subcategory: "history-figures", question: "من هي الملكة المصرية القديمة التي اشتهرت باسمها في السينما؟", answer: "كليوباترا", aliases: ["Cleopatra"], difficulty: "easy" },

  // ------------------------------------------------------------------ العلوم
  { category: "science", subcategory: "science-chemistry", question: "ما الصيغة الكيميائية للماء؟", answer: "H2O", aliases: ["H₂O"], difficulty: "easy" },
  { category: "science", subcategory: "science-astronomy", question: "كم عدد كواكب المجموعة الشمسية؟", answer: "8", aliases: ["ثمانية", "ثمانيه"], difficulty: "easy" },
  { category: "science", subcategory: "science-body", question: "ما العضو المسؤول عن ضخ الدم في الجسم؟", answer: "القلب", aliases: ["heart"], difficulty: "easy" },
  { category: "science", subcategory: "science-astronomy", question: "ما أقرب كوكب إلى الشمس؟", answer: "عطارد", aliases: ["Mercury"], difficulty: "medium" },
  { category: "science", subcategory: "science-astronomy", question: "ما أكبر كوكب في المجموعة الشمسية؟", answer: "المشتري", aliases: ["Jupiter"], difficulty: "easy" },
  { category: "science", subcategory: "science-chemistry", question: "ما الغاز الذي يحتاجه الإنسان للتنفس؟", answer: "الأكسجين", aliases: ["الاكسجين", "Oxygen"], difficulty: "easy" },
  { category: "science", subcategory: "science-chemistry", question: "ما الرمز الكيميائي للذهب؟", answer: "Au", difficulty: "medium" },
  { category: "science", subcategory: "science-physics", question: "ما وحدة قياس القوة؟", answer: "نيوتن", aliases: ["Newton"], difficulty: "medium" },
  { category: "science", subcategory: "science-body", question: "كم عدد عظام جسم الإنسان البالغ؟", answer: "206", difficulty: "medium" },
  { category: "science", subcategory: "science-physics", question: "ما القيمة التقريبية للعدد π؟", answer: "3.14", aliases: ["3,14"], difficulty: "easy" },
  { category: "science", subcategory: "science-physics", question: "من صاحب نظرية النسبية؟", answer: "أينشتاين", aliases: ["اينشتاين", "Einstein"], difficulty: "easy" },
  { category: "science", subcategory: "science-body", question: "ما أكبر عضو في جسم الإنسان؟", answer: "الجلد", aliases: ["skin"], difficulty: "medium" },
  { category: "science", subcategory: "science-astronomy", question: "ما الكوكب المعروف بالكوكب الأحمر؟", answer: "المريخ", aliases: ["Mars"], difficulty: "easy" },
  { category: "science", subcategory: "science-space", question: "في أي عام هبط الإنسان على سطح القمر لأول مرة؟", answer: "1969", difficulty: "easy" },

  // ------------------------------------------------------------------ الرياضة
  { category: "sports", subcategory: "sports-football", question: "كم عدد لاعبي فريق كرة القدم داخل الملعب؟", answer: "11", aliases: ["احد عشر", "11 لاعب"], difficulty: "easy" },
  { category: "sports", subcategory: "sports-worldcup", question: "ما المنتخب الذي فاز بكأس العالم 2022؟", answer: "الأرجنتين", aliases: ["الارجنتين", "Argentina"], difficulty: "easy" },
  { category: "sports", subcategory: "sports-players", question: "من هو اللاعب الذي فاز بالكرة الذهبية ثماني مرات؟", answer: "ميسي", aliases: ["ليونيل ميسي", "Messi"], difficulty: "easy" },
  { category: "sports", subcategory: "sports-olympics", question: "كل كم سنة تُقام الألعاب الأولمبية الصيفية؟", answer: "4", aliases: ["اربع سنوات", "4 سنوات", "أربع سنوات"], difficulty: "easy" },
  { category: "sports", subcategory: "sports-basketball", question: "كم عدد لاعبي فريق كرة السلة داخل الملعب؟", answer: "5", aliases: ["خمسة"], difficulty: "easy" },
  { category: "sports", subcategory: "sports-clubs", question: "ما النادي الإنجليزي الملقّب بالشياطين الحمر؟", answer: "مانشستر يونايتد", aliases: ["Manchester United", "مان يونايتد"], difficulty: "medium" },
  { category: "sports", subcategory: "sports-worldcup", question: "في أي دولة أُقيمت كأس العالم 2010؟", answer: "جنوب أفريقيا", aliases: ["جنوب افريقيا", "South Africa"], difficulty: "medium" },
  { category: "sports", subcategory: "sports-football", question: "كم دقيقة تستغرق مباراة كرة القدم الرسمية؟", answer: "90", aliases: ["90 دقيقة", "تسعون"], difficulty: "easy" },
  { category: "sports", subcategory: "sports-football", question: "ما المنتخب الذي فاز بكأس أمم أفريقيا 2019؟", answer: "الجزائر", aliases: ["Algeria"], difficulty: "medium" },
  { category: "sports", subcategory: "sports-other", question: "ما الرياضة التي اشتهر بها محمد علي كلاي؟", answer: "الملاكمة", aliases: ["Boxing"], difficulty: "easy" },
  { category: "sports", subcategory: "sports-olympics", question: "في أي مدينة أُقيمت الألعاب الأولمبية الصيفية 2024؟", answer: "باريس", aliases: ["Paris"], difficulty: "medium" },
  { category: "sports", subcategory: "sports-olympics", question: "كم عدد حلقات الشعار الأولمبي؟", answer: "5", aliases: ["خمسة", "خمس حلقات"], difficulty: "easy" },

  // ------------------------------------------------------------------ التكنولوجيا
  { category: "technology", subcategory: "technology-companies", question: "من هو المؤسس الشهير لشركة آبل؟", answer: "ستيف جوبز", aliases: ["Steve Jobs"], difficulty: "easy" },
  { category: "technology", subcategory: "technology-companies", question: "من هو مؤسس فيسبوك؟", answer: "مارك زوكربيرغ", aliases: ["مارك زوكربرغ", "Mark Zuckerberg"], difficulty: "easy" },
  { category: "technology", subcategory: "technology-companies", question: "من هو مالك شركتي تيسلا وسبيس إكس؟", answer: "إيلون ماسك", aliases: ["ايلون ماسك", "Elon Musk"], difficulty: "easy" },
  { category: "technology", subcategory: "technology-programming", question: "ما اللغة الأساسية المستخدمة في بناء صفحات الويب؟", answer: "HTML", difficulty: "medium" },
  { category: "technology", subcategory: "technology-computers", question: "ما وحدة البيانات الأصغر في الحاسوب؟", answer: "البت", aliases: ["بت", "Bit"], difficulty: "medium" },
  { category: "technology", subcategory: "technology-phones", question: "ما الشركة المطوّرة لنظام أندرويد؟", answer: "جوجل", aliases: ["Google", "غوغل"], difficulty: "easy" },
  { category: "technology", subcategory: "technology-ai", question: "ماذا يعني الاختصار AI؟", answer: "الذكاء الاصطناعي", aliases: ["الذكاء الصناعي", "Artificial Intelligence"], difficulty: "easy" },
  { category: "technology", subcategory: "technology-internet", question: "ما أشهر منصة لمشاركة الفيديوهات في العالم؟", answer: "يوتيوب", aliases: ["YouTube", "يوتيوب"], difficulty: "easy" },
  { category: "technology", subcategory: "technology-computers", question: "ما نظام التشغيل الذي تطوّره شركة مايكروسوفت؟", answer: "ويندوز", aliases: ["Windows"], difficulty: "easy" },

  // ------------------------------------------------------------------ الأدب واللغة
  { category: "literature-language", subcategory: "literature-poetry", question: "من هو الشاعر الملقّب بأبي الطيب؟", answer: "المتنبي", aliases: ["أبو الطيب المتنبي", "Al Mutanabbi"], difficulty: "medium" },
  { category: "literature-language", subcategory: "literature-books", question: "من هو مؤلف كتاب «المقدمة»؟", answer: "ابن خلدون", difficulty: "medium" },
  { category: "literature-language", subcategory: "literature-languages", question: "كم عدد حروف اللغة العربية؟", answer: "28", aliases: ["ثمانية وعشرون", "28 حرفا"], difficulty: "easy" },
  { category: "literature-language", subcategory: "literature-poetry", question: "من هو الشاعر الجاهلي صاحب معلقة «قفا نبك»؟", answer: "امرؤ القيس", aliases: ["امرؤ القيس", "Imru al Qais"], difficulty: "hard" },
  { category: "literature-language", subcategory: "literature-books", question: "من هو مؤلف رواية «البؤساء»؟", answer: "فيكتور هوغو", aliases: ["فيكتور هيغو", "Victor Hugo"], difficulty: "medium" },
  { category: "literature-language", subcategory: "literature-books", question: "ما أطول سورة في القرآن الكريم؟", answer: "البقرة", aliases: ["سورة البقرة"], difficulty: "easy" },
  { category: "literature-language", subcategory: "literature-poetry", question: "من هو الشاعر الفلسطيني صاحب قصيدة «سجّل أنا عربي»؟", answer: "محمود درويش", difficulty: "medium" },

  // ------------------------------------------------------------------ السينما والتلفزيون
  { category: "cinema-tv", subcategory: "cinema-directors", question: "من هو مخرج فيلم «تايتانيك»؟", answer: "جيمس كاميرون", aliases: ["James Cameron"], difficulty: "medium" },
  { category: "cinema-tv", subcategory: "cinema-actors", question: "من هو بطل سلسلة أفلام «المهمة المستحيلة»؟", answer: "توم كروز", aliases: ["Tom Cruise"], difficulty: "easy" },
  { category: "cinema-tv", subcategory: "cinema-actors", question: "من هو الممثل الذي أدّى شخصية الجوكر في فيلم 2019؟", answer: "خواكين فينيكس", aliases: ["خواكين فينكس", "Joaquin Phoenix"], difficulty: "medium" },
  { category: "cinema-tv", subcategory: "cinema-movies", question: "ما اسم الشركة المنتجة لأفلام «الأسد الملك» و«فروزن»؟", answer: "ديزني", aliases: ["Disney", "والت ديزني"], difficulty: "easy" },
  { category: "cinema-tv", subcategory: "cinema-international", question: "ما الدولة التي يُنسب إليها فن «أنمي»؟", answer: "اليابان", aliases: ["Japan"], difficulty: "easy" },

  // ------------------------------------------------------------------ الأنمي والألعاب
  { category: "anime-games", subcategory: "anime-anime", question: "ما اسم القرية التي ينتمي إليها ناروتو؟", answer: "كونوها", aliases: ["Konoha", "قرية الورق", "قرية الاوراق"], difficulty: "medium" },
  { category: "anime-games", subcategory: "anime-characters", question: "من هو بطل سلسلة ألعاب نينتندو الشهير بقبعته الحمراء؟", answer: "ماريو", aliases: ["Mario"], difficulty: "easy" },
  { category: "anime-games", subcategory: "anime-videogames", question: "ما اللعبة الشهيرة القائمة على بناء المكعبات ومواجهة الزومبي؟", answer: "ماين كرافت", aliases: ["Minecraft", "ماينكرافت"], difficulty: "easy" },
  { category: "anime-games", subcategory: "anime-anime", question: "من هو بطل أنمي «المحقق كونان»؟", answer: "كونان إيدوغاوا", aliases: ["كونان", "Conan"], difficulty: "easy" },
  { category: "anime-games", subcategory: "anime-videogames", question: "ما أشهر سلسلة ألعاب كرة قدم في العالم؟", answer: "فيفا", aliases: ["FIFA", "EA FC", "FC"], difficulty: "easy" },

  // ------------------------------------------------------------------ الثقافة العامة
  { category: "general-knowledge", subcategory: "general-everyday", question: "كم عدد ألوان قوس قزح؟", answer: "7", aliases: ["سبعة", "سبع"], difficulty: "easy" },
  { category: "general-knowledge", subcategory: "general-everyday", question: "كم يوماً في السنة الكبيسة؟", answer: "366", difficulty: "easy" },
  { category: "general-knowledge", subcategory: "general-everyday", question: "ما الحيوان الملقّب بسفينة الصحراء؟", answer: "الجمل", aliases: ["جمل", "Camel"], difficulty: "easy" },
  { category: "general-knowledge", subcategory: "general-people", question: "من هو مخترع المصباح الكهربائي؟", answer: "توماس إديسون", aliases: ["اديسون", "إديسون", "Edison", "Thomas Edison"], difficulty: "easy" },
  { category: "general-knowledge", subcategory: "general-everyday", question: "ما هي العملة الرسمية لليابان؟", answer: "الين", aliases: ["ين", "Yen"], difficulty: "medium" },
  { category: "general-knowledge", subcategory: "general-everyday", question: "ما عدد أيام الأسبوع؟", answer: "7", aliases: ["سبعة"], difficulty: "easy" },

  // ------------------------------------------------------------------ الطبيعة والحيوانات
  { category: "nature-animals", subcategory: "nature-marine", question: "ما أكبر حيوان على وجه الأرض؟", answer: "الحوت الأزرق", aliases: ["الحوت الازرق", "Blue Whale"], difficulty: "easy" },
  { category: "nature-animals", subcategory: "nature-birds", question: "ما الطائر الذي لا يطير ويعيش في القطب الجنوبي؟", answer: "البطريق", aliases: ["Penguin"], difficulty: "easy" },
  { category: "nature-animals", subcategory: "nature-mammals", question: "كم عدد أرجل العنكبوت؟", answer: "8", aliases: ["ثمانية", "ثمان"], difficulty: "easy" },
  { category: "nature-animals", subcategory: "nature-mammals", question: "ما أسرع حيوان بري في العالم؟", answer: "الفهد", aliases: ["Cheetah"], difficulty: "easy" },
  { category: "nature-animals", subcategory: "nature-mammals", question: "ما الحيوان الذي ينام واقفاً؟", answer: "الحصان", aliases: ["horse"], difficulty: "easy" },
  { category: "nature-animals", subcategory: "nature-marine", question: "كم عدد قلوب الأخطبوط؟", answer: "3", aliases: ["ثلاثة", "ثلاث"], difficulty: "medium" },
  { category: "nature-animals", subcategory: "nature-mammals", question: "ما الحيوان الملقّب بملك الغابة؟", answer: "الأسد", aliases: ["الاسد", "Lion"], difficulty: "easy" },
  { category: "nature-animals", subcategory: "nature-plants", question: "ما الغاز الذي تنتجه النباتات في عملية البناء الضوئي؟", answer: "الأكسجين", aliases: ["الاكسجين", "Oxygen"], difficulty: "medium" },

  // ------------------------------------------------------------------ العالم العربي
  { category: "arab-world", subcategory: "arab-cities", question: "ما أكبر مدينة عربية من حيث عدد السكان؟", answer: "القاهرة", aliases: ["Cairo"], difficulty: "medium" },
  { category: "arab-world", subcategory: "arab-countries", question: "ما هي عاصمة الأردن؟", answer: "عمّان", aliases: ["عمان", "Amman"], difficulty: "easy" },
  { category: "arab-world", subcategory: "arab-countries", question: "ما هي عملة المملكة العربية السعودية؟", answer: "الريال", aliases: ["ريال", "الريال السعودي", "Riyal"], difficulty: "easy" },
  { category: "arab-world", subcategory: "arab-countries", question: "أي دولة عربية عاصمتها بيروت؟", answer: "لبنان", aliases: ["Lebanon"], difficulty: "easy" },
  { category: "arab-world", subcategory: "arab-cities", question: "في أي دولة تقع مدينة قرطاج الأثرية؟", answer: "تونس", aliases: ["Tunisia"], difficulty: "medium" },
  { category: "arab-world", subcategory: "arab-cities", question: "ما المدينة الأثرية الشهيرة الموجودة في الأردن؟", answer: "البتراء", aliases: ["Petra"], difficulty: "easy" },
  { category: "arab-world", subcategory: "arab-countries", question: "ما أكبر دولة عربية من حيث المساحة؟", answer: "الجزائر", aliases: ["Algeria"], difficulty: "easy" },
  { category: "arab-world", subcategory: "arab-history", question: "في أي مدينة يقع المسجد الأقصى؟", answer: "القدس", aliases: ["Jerusalem"], difficulty: "easy" },

  // ------------------------------------------------------------------ الجزائر
  { category: "algeria", subcategory: "algeria-wilayas", question: "ما هي عاصمة الجزائر؟", answer: "مدينة الجزائر", aliases: ["الجزائر العاصمة", "الجزائر", "Algiers"], difficulty: "easy" },
  { category: "algeria", subcategory: "algeria-history", question: "في أي عام استقلّت الجزائر عن فرنسا؟", answer: "1962", difficulty: "easy" },
  { category: "algeria", subcategory: "algeria-geography", question: "ما أكبر ولاية جزائرية من حيث المساحة؟", answer: "تمنراست", aliases: ["Tamanrasset"], difficulty: "medium" },
  { category: "algeria", subcategory: "algeria-wilayas", question: "كم عدد ولايات الجزائر؟", answer: "58", difficulty: "medium" },
  { category: "algeria", subcategory: "algeria-geography", question: "ما هي العملة الرسمية للجزائر؟", answer: "الدينار", aliases: ["الدينار الجزائري", "دينار", "Dinar"], difficulty: "easy" },
  { category: "algeria", subcategory: "algeria-people", question: "من هو أول رئيس للجزائر بعد الاستقلال؟", answer: "أحمد بن بلة", aliases: ["احمد بن بلة", "Ben Bella"], difficulty: "medium" },
  { category: "algeria", subcategory: "algeria-geography", question: "ما اسم أعلى قمة جبلية في الجزائر؟", answer: "تاهات", aliases: ["جبل تاهات", "Tahat"], difficulty: "medium" },
  { category: "algeria", subcategory: "algeria-wilayas", question: "ما ثاني أكبر مدينة في الجزائر من حيث عدد السكان؟", answer: "وهران", aliases: ["Oran"], difficulty: "medium" },
  { category: "algeria", subcategory: "algeria-sports", question: "من هو اللاعب الجزائري الذي فاز بالكرة الذهبية الأفريقية مرتين؟", answer: "رياض محرز", aliases: ["محرز", "Riyad Mahrez", "Mahrez"], difficulty: "medium" },
  { category: "algeria", subcategory: "algeria-culture", question: "ما اسم النشيد الوطني الجزائري؟", answer: "قسماً", aliases: ["قسما", "Kassaman"], difficulty: "medium" },
  { category: "algeria", subcategory: "algeria-history", question: "في أي سنة انطلقت الثورة التحريرية الجزائرية؟", answer: "1954", difficulty: "easy" },
  { category: "algeria", subcategory: "algeria-culture", question: "ما الطبق الجزائري الأشهر في المناسبات؟", answer: "الكسكس", aliases: ["كسكس", "Couscous"], difficulty: "easy" },
  { category: "algeria", subcategory: "algeria-geography", question: "ما البحر الذي تقع عليه الجزائر؟", answer: "البحر الأبيض المتوسط", aliases: ["المتوسط", "البحر المتوسط", "Mediterranean"], difficulty: "easy" },
  { category: "algeria", subcategory: "algeria-landmarks", question: "ما اسم أكبر مسجد في الجزائر العاصمة؟", answer: "جامع الجزائر", aliases: ["الجامع الأعظم", "جامع الجزائر الأعظم"], difficulty: "medium" },

  // ------------------------------------------------------------------ الطعام والمطبخ
  { category: "food-cuisine", subcategory: "food-international", question: "من أي دولة جاءت البيتزا؟", answer: "إيطاليا", aliases: ["ايطاليا", "Italy"], difficulty: "easy" },
  { category: "food-cuisine", subcategory: "food-international", question: "ما أشهر طبق ياباني تقليدي؟", answer: "السوشي", aliases: ["Sushi"], difficulty: "easy" },
  { category: "food-cuisine", subcategory: "food-ingredients", question: "ما المكوّن الرئيسي في طبق الحمّص؟", answer: "الحمص", aliases: ["حمص", "Hummus", "Chickpeas"], difficulty: "medium" },
  { category: "food-cuisine", subcategory: "food-drinks", question: "ما المشروب الذي يُصنع من أوراق نبات الكاميليا؟", answer: "الشاي", aliases: ["شاي", "Tea"], difficulty: "medium" },
  { category: "food-cuisine", subcategory: "food-arab", question: "ما الطبق العربي الشهير المصنوع من الأرز واللحم والبهارات؟", answer: "المندي", aliases: ["مندي", "الكبسة", "كبسة"], difficulty: "medium" },
  { category: "food-cuisine", subcategory: "food-ingredients", question: "من أي نبات يُستخرج زيت الزيتون؟", answer: "الزيتون", aliases: ["زيتون", "Olive"], difficulty: "easy" },

  // ------------------------------------------------------------------ الفنون والثقافة
  { category: "arts-culture", subcategory: "arts-painting", question: "من هو رسام لوحة «الموناليزا»؟", answer: "ليوناردو دافنشي", aliases: ["دافنشي", "Da Vinci", "Leonardo da Vinci"], difficulty: "easy" },
  { category: "arts-culture", subcategory: "arts-music", question: "من هو الملحن الألماني الذي أصابه الصمم؟", answer: "بيتهوفن", aliases: ["Beethoven"], difficulty: "medium" },
  { category: "arts-culture", subcategory: "arts-music", question: "ما الآلة الموسيقية ذات 88 مفتاحاً؟", answer: "البيانو", aliases: ["بيانو", "Piano"], difficulty: "easy" },
  { category: "arts-culture", subcategory: "arts-music", question: "ما الآلة الوترية الشهيرة في الموسيقى العربية؟", answer: "العود", aliases: ["عود", "Oud"], difficulty: "easy" },
  { category: "arts-culture", subcategory: "arts-architecture", question: "في أي مدينة يقع برج إيفل؟", answer: "باريس", aliases: ["Paris"], difficulty: "easy" },
  { category: "arts-culture", subcategory: "arts-heritage", question: "في أي دولة توجد مدينة جميلة الأثرية الرومانية؟", answer: "الجزائر", aliases: ["Algeria"], difficulty: "medium", explanation: "مدينة جميلة الأثرية بولاية باتنة، وهي من مواقع التراث العالمي." },

  // ------------------------------------------------------------------ الشخصيات المشهورة
  { category: "famous-people", subcategory: "people-scientists", question: "من هو صاحب قانون الجاذبية الأرضية؟", answer: "نيوتن", aliases: ["إسحاق نيوتن", "Newton", "Isaac Newton"], difficulty: "easy" },
  { category: "famous-people", subcategory: "people-scientists", question: "من هو أول إنسان مشى على سطح القمر؟", answer: "نيل أرمسترونغ", aliases: ["ارمسترونغ", "Neil Armstrong", "Armstrong"], difficulty: "medium" },
  { category: "famous-people", subcategory: "people-scientists", question: "من هو العالم المسلم الملقّب بمؤسس علم الجبر؟", answer: "الخوارزمي", aliases: ["Al Khwarizmi"], difficulty: "medium" },
  { category: "famous-people", subcategory: "people-scientists", question: "من هو الطبيب المسلم صاحب كتاب «القانون في الطب»؟", answer: "ابن سينا", aliases: ["Avicenna"], difficulty: "medium" },
  { category: "famous-people", subcategory: "people-scientists", question: "من هو مكتشف البنسلين؟", answer: "ألكسندر فلمنغ", aliases: ["فلمنغ", "Fleming"], difficulty: "hard" },
  { category: "famous-people", subcategory: "people-leaders", question: "من هو الزعيم الهندي الذي قاد مقاومة سلمية ضد الاستعمار البريطاني؟", answer: "غاندي", aliases: ["المهاتما غاندي", "Gandhi"], difficulty: "easy" },

  // ------------------------------------------------------------------ الاختراعات والاكتشافات
  { category: "inventions-discoveries", question: "من هو مخترع الهاتف؟", answer: "غراهام بيل", aliases: ["جراهام بيل", "Alexander Graham Bell", "Bell"], difficulty: "easy" },
  { category: "inventions-discoveries", question: "من هو مخترع الراديو؟", answer: "ماركوني", aliases: ["Marconi"], difficulty: "medium" },
  { category: "inventions-discoveries", question: "من هما مخترعا الطائرة؟", answer: "الأخوان رايت", aliases: ["الاخوان رايت", "Wright Brothers", "رايت"], difficulty: "medium" },
  { category: "inventions-discoveries", question: "من هو مخترع آلة الطباعة؟", answer: "غوتنبرغ", aliases: ["Gutenberg", "جوتنبرج"], difficulty: "medium" },
  { category: "inventions-discoveries", question: "من هو مخترع الديناميت ومؤسس الجوائز الشهيرة؟", answer: "نوبل", aliases: ["ألفريد نوبل", "Nobel"], difficulty: "medium" },
  { category: "inventions-discoveries", question: "من هو مخترع المصباح الكهربائي؟", answer: "إديسون", aliases: ["توماس إديسون", "Edison"], difficulty: "easy" },

  // ------------------------------------------------------------------ معلومات متنوعة
  { category: "mixed-knowledge", question: "كم عدد أيام السنة الميلادية العادية؟", answer: "365", difficulty: "easy" },
  { category: "mixed-knowledge", question: "ما أول شهر في السنة الهجرية؟", answer: "محرم", aliases: ["شهر محرم", "Muharram"], difficulty: "medium" },
  { category: "mixed-knowledge", question: "كم عدد ألوان العلم الجزائري؟", answer: "3", aliases: ["ثلاثة", "ثلاث"], difficulty: "medium" },
  { category: "mixed-knowledge", question: "كم عدد أشهر السنة الميلادية؟", answer: "12", aliases: ["اثنا عشر", "اثني عشر"], difficulty: "easy" },
  { category: "mixed-knowledge", question: "ما أكبر قارة في العالم من حيث المساحة؟", answer: "آسيا", aliases: ["اسيا", "Asia"], difficulty: "easy" },
];
