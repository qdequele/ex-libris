/**
 * Categories of a work: Thema subject codes (EDItEUR's book-trade classification, version 1.7),
 * two characters deep, three for comics (European, American, manga). No source carries Thema, so the codes are derived from what the
 * sources do carry: a Dewey number, a Library of Congress call number, free-text subjects.
 *
 * The tables below are data: the ingestion turns them into SQL (`classification.ts` of
 * `ingest-openlibrary`) and its tests compare that SQL with the functions of this file. Codes are
 * language-neutral; the app translates them.
 */

/** Official English headings, from https://ns.editeur.org/thema/en (version 1.7). */
export const THEMA_HEADINGS = {
  A: 'The Arts',
  AB: 'The arts: general topics',
  AF: 'The Arts: art forms',
  AG: 'The visual, decorative or fine arts: treatments and subjects',
  AJ: 'Photography and photographs',
  AK: 'Design, Industrial and commercial arts, illustration',
  AM: 'Architecture',
  AT: 'Performing arts',
  AV: 'Music',
  C: 'Language and Linguistics',
  CB: 'Language: reference and general',
  CF: 'Linguistics',
  CJ: 'Language teaching and learning',
  D: 'Biography, Literature and Literary studies',
  DB: 'Ancient, classical and medieval texts',
  DC: 'Poetry / Poems',
  DD: 'Plays, playscripts, drama',
  DH: 'Oral literature',
  DN: 'Biography and non-fiction prose or narratives',
  DS: 'Literature: history and criticism',
  F: 'Fiction',
  FB: 'Fiction: literary / general',
  FC: 'Biographical fiction / autobiographical fiction',
  FD: 'Speculative fiction',
  FF: 'Crime and / or mystery fiction',
  FG: 'Sports fiction',
  FH: 'Thriller / suspense fiction',
  FJ: 'Adventure / action or military fiction',
  FK: 'Horror, ghost stories and supernatural fiction',
  FL: 'Science fiction',
  FM: 'Fantasy',
  FN: 'Traditional or cultural fiction and true stories, tales and narratives',
  FP: 'Erotic fiction / erotica',
  FQ: 'Contemporary lifestyle fiction',
  FR: 'Romance',
  FS: 'Family life fiction / stories about family',
  FT: 'Family saga / generational saga fiction',
  FU: 'Humorous fiction',
  FV: 'Historical fiction',
  FW: 'Religious and spiritual fiction',
  FX: 'Fiction / Literature / Comics / Graphic novels: narrative themes',
  FY: 'Fiction / Literature / Comics / Graphic novels: special features or aspects of the content',
  FZ: 'Fiction companion works',
  G: 'Reference, Information and Interdisciplinary subjects',
  GB: 'Encyclopaedias and reference works',
  GL: 'Library and information sciences / museology',
  GM: 'Orality / oral transmission',
  GP: 'Research and information: general',
  GT: 'Interdisciplinary studies',
  J: 'Society and Social Sciences',
  JB: 'Society and culture: general',
  JH: 'Sociology and anthropology',
  JK: 'Social services and welfare, criminology',
  JM: 'Psychology',
  JN: 'Education / educational sciences / pedagogy',
  JP: 'Politics and government',
  JW: 'Warfare and defence',
  K: 'Economics, Finance, Business and Management',
  KC: 'Economics',
  KF: 'Finance and accounting',
  KJ: 'Business and management',
  KN: 'Industry, industry sectors and industrial studies',
  L: 'Law',
  LA: 'Jurisprudence and general issues',
  LB: 'International law',
  LN: 'Laws of specific jurisdictions and specific areas of law',
  LW: 'Shariah law',
  LX: 'Law: study and revision guides',
  M: 'Medicine and Nursing',
  MB: 'Medicine / Healthcare: general issues / topics',
  MF: 'Pre-clinical medicine: basic sciences',
  MJ: 'Clinical and internal medicine',
  MK: 'Medical specialties, branches of medicine',
  MN: 'Surgery',
  MQ: 'Nursing and ancillary services',
  MR: 'Medical education, study and revision guides and reference material',
  MX: 'Complementary, integrated and alternative medicine and therapies',
  MZ: 'Veterinary medicine',
  N: 'History and Archaeology',
  NH: 'History',
  NK: 'Archaeology',
  P: 'Mathematics and Science',
  PB: 'Mathematics',
  PD: 'Science: general issues',
  PG: 'Astronomy, space and time',
  PH: 'Physics',
  PN: 'Chemistry',
  PS: 'Biology, life sciences',
  Q: 'Philosophy and Religion',
  QD: 'Philosophy',
  QR: 'Religion and beliefs',
  R: 'Earth Sciences, Geography, Environment, Planning',
  RB: 'Earth sciences',
  RG: 'Geography',
  RN: 'The environment',
  RP: 'Regional and area planning',
  S: 'Sports and Active outdoor recreation',
  SC: 'Sport: general',
  SF: 'Ball sports / ball games',
  SH: 'Athletics, gymnastics and related sports',
  SK: 'Equestrian and animal sports',
  SM: 'Vehicle sports',
  SP: 'Water sports and recreations',
  SR: 'Combat sports and self-defence',
  ST: 'Winter sports / activities',
  SV: 'Field sports: fishing, hunting, shooting',
  SX: 'Other sports and competitive activities',
  SZ: 'Active outdoor pursuits and activities',
  T: 'Technology, Engineering, Agriculture, Industrial processes',
  TB: 'Technology: general issues',
  TC: 'Biochemical engineering',
  TD: 'Industrial chemistry and manufacturing technologies',
  TG: 'Mechanical engineering and materials',
  TH: 'Energy technology and engineering',
  TJ: 'Electronics and communications engineering',
  TN: 'Civil engineering, surveying and building',
  TQ: 'Environmental science, engineering and technology',
  TR: 'Transport technology and trades',
  TT: 'Other technologies and applied sciences',
  TV: 'Agriculture and farming',
  U: 'Computing and Information Technology',
  UB: 'Digital and Information technology: general topics',
  UD: 'Digital Lifestyle, aspects of AI and the online world: general guides',
  UF: 'Business applications',
  UG: 'Graphical and digital media applications',
  UK: 'Computer hardware',
  UL: 'Operating systems',
  UM: 'Computer programming / software engineering',
  UN: 'Databases / data management',
  UP: 'Practical applications of information technology',
  UQ: 'Computer certification',
  UR: 'Computer security',
  UT: 'Computer networking and communications',
  UX: 'Applied computing',
  UY: 'Computer science',
  V: 'Health, Relationships and Personal development',
  VF: 'Family and health',
  VS: 'Self-help, personal development and practical advice',
  VX: 'Mind, body, spirit',
  W: 'Lifestyle, Hobbies and Leisure',
  WB: 'Cookery / food and drink / food writing / cookbooks',
  WC: 'Antiques, vintage and collectables',
  WD: 'Hobbies, quizzes and games',
  WF: 'Handicrafts, decorative arts and crafts',
  WG: 'Transport: general interest',
  WH: 'Humour',
  WJ: 'Lifestyle and personal style guides',
  WK: 'Home and house maintenance / renovation / building',
  WM: 'Gardening',
  WN: 'Nature and the natural world: general interest / nature writing',
  WQ: 'Local and family history, nostalgia',
  WT: 'Travel and holiday',
  WZ: 'Stationery and miscellaneous items',
  X: 'Graphic novels, Comic books, Manga, Cartoons',
  XA: 'Graphic novel / comic book / manga: styles / traditions',
  XAB: 'Graphic novels',
  XAD: 'European style / tradition comic books',
  XAK: 'American style / tradition comic books',
  XAM: 'Manga and other East Asian style / tradition comic books (manhwa, manhua, international manga, etc)',
  XQ: 'Comics (graphic novel / comic book / manga etc): genres',
  XR: 'Graphic novel / Comic book / Manga: Reference, guides and reviews',
  XY: 'Funny cartoons and comic strips',
  Y: 'Children’s, Teenage and Educational',
  YB: 'Children’s: picture books, activity books, early learning concepts',
  YD: 'Children’s / Teenage poetry, anthologies, annuals',
  YF: 'Children’s / Teenage fiction and true stories',
  YN: 'Children’s / Teenage: General interest',
  YP: 'Educational material',
  YR: 'Children’s / Teenage reference material',
  YX: 'Children’s / Teenage: Personal and social topics',
  YZ: 'Children’s / Teenage stationery and miscellaneous items',
} as const;

export type ThemaCode = keyof typeof THEMA_HEADINGS;

export function isThemaCode(value: string): value is ThemaCode {
  return Object.hasOwn(THEMA_HEADINGS, value);
}

/** Categories kept per work. */
export const MAX_THEMA_CODES = 3;

/**
 * Literature whose form is unknown (a Dewey 839, a call number in PQ): a novel as likely as its
 * criticism. Dropped as soon as the subjects say more.
 */
const LITERATURE: ThemaCode = 'D';

// ---------------------------------------------------------------------------------------------
// Dewey
// ---------------------------------------------------------------------------------------------

/**
 * Dewey as written in the sources ("843/.914", "[Fic]", "813.54 22") to "843.914", "FIC" or "E".
 * `[Fic]` and `[E]` are what the Library of Congress gives children's fiction and picture books.
 */
export const DEWEY_TOKEN_PATTERN = '^\\s*\\[?(fic|e)\\]?\\s*$';
export const DEWEY_NUMBER_PATTERN = '(?:^|[^0-9.])([0-9]{3}(?:\\.[0-9]{1,6})?)(?:[^0-9]|$)';

export function normalizeDewey(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const text = raw.replaceAll('/', '').toLowerCase();
  const token = new RegExp(DEWEY_TOKEN_PATTERN).exec(text);
  if (token) return token[1]!.toUpperCase();
  return new RegExp(DEWEY_NUMBER_PATTERN).exec(text)?.[1] ?? null;
}

/** The ten forms of the literatures 810 to 860 (third digit of the number). */
const LITERATURE_FORMS: readonly ThemaCode[] = [
  'DS', // x0: history and criticism of the literature
  'DC', // x1: poetry
  'DD', // x2: drama
  'FB', // x3: fiction
  'DN', // x4: essays
  'DN', // x5: speeches
  'DN', // x6: letters
  'WH', // x7: humour and satire
  'DN', // x8: miscellaneous writings
  LITERATURE, // x9: other literatures of the language family, form further right
];

const DEWEY_BASE: Record<string, ThemaCode> = {
  // Longest prefix wins: 8, 7 or 5 characters, then the 3-digit class, then the 2-digit division.
  // 741.59 is followed by the country the comic comes from: 4 Europe, 51 China and Korea,
  // 52 Japan, 7 North America.
  '741.594': 'XAD',
  '741.5951': 'XAM',
  '741.5952': 'XAM',
  '741.597': 'XAK',
  '398.2': 'FN',
  '741.5': 'XA',
  '930.1': 'NK',
  FIC: 'YF',
  E: 'YB',
  // 000 Computer science, information, general works
  '00': 'GP',
  '004': 'UB',
  '005': 'UB',
  '006': 'UB',
  '01': 'GB',
  '02': 'GL',
  '03': 'GB',
  '04': 'GB',
  '05': 'GB',
  '06': 'GL',
  '07': 'JB',
  '08': 'GB',
  '09': 'GL',
  // 100 Philosophy and psychology
  '10': 'QD',
  '11': 'QD',
  '12': 'QD',
  '13': 'VX',
  '14': 'QD',
  '15': 'JM',
  '16': 'QD',
  '17': 'QD',
  '18': 'QD',
  '19': 'QD',
  // 200 Religion
  '20': 'QR',
  '21': 'QR',
  '22': 'QR',
  '23': 'QR',
  '24': 'QR',
  '25': 'QR',
  '26': 'QR',
  '27': 'QR',
  '28': 'QR',
  '29': 'QR',
  // 300 Social sciences
  '30': 'JH',
  '31': 'JH',
  '32': 'JP',
  '33': 'KC',
  '34': 'L',
  '35': 'JP',
  '355': 'JW',
  '356': 'JW',
  '357': 'JW',
  '358': 'JW',
  '359': 'JW',
  '36': 'JK',
  '37': 'JN',
  '38': 'KN',
  '39': 'JB',
  // 400 Language
  '40': 'CB',
  '41': 'CF',
  '42': 'CB',
  '43': 'CB',
  '44': 'CB',
  '45': 'CB',
  '46': 'CB',
  '47': 'CB',
  '48': 'CB',
  '49': 'CB',
  // 500 Science
  '50': 'PD',
  '51': 'PB',
  '52': 'PG',
  '53': 'PH',
  '54': 'PN',
  '55': 'RB',
  '56': 'RB',
  '57': 'PS',
  '58': 'PS',
  '59': 'PS',
  // 600 Technology
  '60': 'TB',
  '61': 'MB',
  '613': 'VF',
  '62': 'TB',
  '624': 'TN',
  '629': 'TR',
  '63': 'TV',
  '635': 'WM',
  '64': 'WK',
  '641': 'WB',
  '642': 'WB',
  '646': 'WJ',
  '649': 'VF',
  '65': 'KJ',
  '657': 'KF',
  '66': 'TD',
  '67': 'TD',
  '68': 'TD',
  '69': 'TN',
  // 700 Arts and recreation
  '70': 'AB',
  '71': 'RP',
  '72': 'AM',
  '73': 'AF',
  '74': 'AF',
  '745': 'WF',
  '746': 'WF',
  '747': 'AK',
  '75': 'AF',
  '76': 'AF',
  '77': 'AJ',
  '78': 'AV',
  '79': 'AT',
  '793': 'WD',
  '794': 'WD',
  '795': 'WD',
  '796': 'SC',
  '797': 'SP',
  '798': 'SK',
  '799': 'SV',
  // 800 Literature: 810 to 860 are filled from LITERATURE_FORMS below
  '80': 'DS',
  '87': 'DB',
  '88': 'DB',
  '889': LITERATURE,
  '89': LITERATURE,
  // 900 History and geography
  '90': 'NH',
  '91': 'RG',
  '914': 'WT',
  '915': 'WT',
  '916': 'WT',
  '917': 'WT',
  '918': 'WT',
  '919': 'WT',
  '92': 'DN',
  '929': 'WQ',
  '93': 'NH',
  '94': 'NH',
  '95': 'NH',
  '96': 'NH',
  '97': 'NH',
  '98': 'NH',
  '99': 'NH',
};

/** Prefix of a normalised Dewey number → Thema code. Keys are 2, 3, 5, 7 or 8 characters, or a token. */
export const DEWEY_TO_THEMA: Readonly<Record<string, ThemaCode>> = {
  ...DEWEY_BASE,
  ...Object.fromEntries(
    [81, 82, 83, 84, 85, 86].flatMap((division) =>
      LITERATURE_FORMS.map((code, form) => [`${division}${form}`, code] as const),
    ),
  ),
};

/** Lengths of the keys of `DEWEY_TO_THEMA`, longest first. */
export const DEWEY_PREFIX_LENGTHS = [8, 7, 5, 3, 2] as const;

export function themaFromDewey(dewey: string | null | undefined): ThemaCode | null {
  if (!dewey) return null;
  for (const length of DEWEY_PREFIX_LENGTHS) {
    const code = DEWEY_TO_THEMA[dewey.slice(0, length)];
    if (code) return code;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Library of Congress Classification
// ---------------------------------------------------------------------------------------------

/** A call number ("PQ2603.O825 E8 1957", "pz7 .r79") to its class and number: "PQ2603", "PZ7". */
export const LCC_PATTERN = '^\\s*([A-Z]{1,3})\\s*([0-9]{1,4})';

export function normalizeLcc(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const match = new RegExp(LCC_PATTERN).exec(raw.toUpperCase());
  return match ? `${match[1]}${match[2]}` : null;
}

/** Class letters → Thema code. The longest of the 3, 2 or 1 first letters wins. */
export const LCC_TO_THEMA: Readonly<Record<string, ThemaCode>> = {
  A: 'GB',
  AM: 'GL',
  B: 'QD',
  BF: 'JM',
  BL: 'QR',
  BM: 'QR',
  BP: 'QR',
  BQ: 'QR',
  BR: 'QR',
  BS: 'QR',
  BT: 'QR',
  BV: 'QR',
  BX: 'QR',
  C: 'NH',
  CC: 'NK',
  CS: 'WQ',
  CT: 'DN',
  D: 'NH',
  E: 'NH',
  F: 'NH',
  G: 'RG',
  GB: 'RB',
  GC: 'RB',
  GE: 'RN',
  GF: 'RN',
  GN: 'JH',
  GR: 'JB',
  GT: 'JB',
  GV: 'SC',
  H: 'JH',
  HB: 'KC',
  HC: 'KC',
  HD: 'KC',
  HE: 'KN',
  HF: 'KJ',
  HG: 'KF',
  HJ: 'KF',
  HV: 'JK',
  HX: 'JP',
  J: 'JP',
  K: 'L',
  L: 'JN',
  M: 'AV',
  N: 'AB',
  NA: 'AM',
  NB: 'AF',
  NC: 'AF',
  ND: 'AF',
  NE: 'AF',
  NK: 'AK',
  P: 'CF',
  PA: 'DB',
  PB: 'CB',
  PC: 'CB',
  PD: 'CB',
  PE: 'CB',
  PF: 'CB',
  PG: LITERATURE,
  PH: 'CB',
  PJ: LITERATURE,
  PK: LITERATURE,
  PL: LITERATURE,
  PM: 'CB',
  PN: 'DS',
  PQ: LITERATURE,
  PR: LITERATURE,
  PS: LITERATURE,
  PT: LITERATURE,
  PZ: 'FB',
  Q: 'PD',
  QA: 'PB',
  QB: 'PG',
  QC: 'PH',
  QD: 'PN',
  QE: 'RB',
  QH: 'PS',
  QK: 'PS',
  QL: 'PS',
  QM: 'PS',
  QP: 'PS',
  QR: 'PS',
  R: 'MB',
  RD: 'MN',
  RT: 'MQ',
  RX: 'MX',
  RZ: 'MX',
  S: 'TV',
  SK: 'SV',
  T: 'TB',
  TC: 'TN',
  TD: 'TQ',
  TE: 'TN',
  TF: 'TN',
  TG: 'TN',
  TH: 'TN',
  TJ: 'TG',
  TK: 'TJ',
  TL: 'TR',
  TP: 'TD',
  TR: 'AJ',
  TS: 'TD',
  TT: 'WF',
  TX: 'WB',
  U: 'JW',
  V: 'JW',
  Z: 'GL',
  ZA: 'GP',
};

/** Number ranges of a class that leave its subject: checked before `LCC_TO_THEMA`. */
export const LCC_RANGES: readonly (readonly [
  letters: string,
  from: number,
  to: number,
  ThemaCode,
])[] = [
  ['PN', 1990, 3307, 'AT'], // broadcasting, cinema, theatre
  ['PN', 4699, 5650, 'JB'], // journalism
  ['PN', 6700, 6790, 'XA'], // comic books and strips
  ['PZ', 5, 90, 'YF'], // juvenile belles lettres
  ['QA', 75, 76, 'UB'], // computers
];

export function themaFromLcc(lcc: string | null | undefined): ThemaCode | null {
  if (!lcc) return null;
  const match = /^([A-Z]{1,3})([0-9]{1,4})$/.exec(lcc);
  if (!match) return null;
  const letters = match[1]!;
  const number = Number(match[2]);
  for (const [range, from, to, code] of LCC_RANGES) {
    if (letters === range && number >= from && number <= to) return code;
  }
  for (let length = letters.length; length >= 1; length--) {
    const code = LCC_TO_THEMA[letters.slice(0, length)];
    if (code) return code;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Subjects
// ---------------------------------------------------------------------------------------------

/** Lowercased, trimmed subject → Thema code. Checked before `SUBJECT_PATTERNS`. */
export const SUBJECT_TO_THEMA: Readonly<Record<string, ThemaCode>> = {
  // Fiction and its genres
  fiction: 'FB',
  'general fiction': 'FB',
  'literary fiction': 'FB',
  novels: 'FB',
  roman: 'FB',
  romans: 'FB',
  'romans, nouvelles': 'FB',
  'roman français': 'FB',
  novela: 'FB',
  'short stories': 'FB',
  nouvelles: 'FB',
  'psychological fiction': 'FB',
  'detective and mystery stories': 'FF',
  'mystery and detective stories': 'FF',
  'mystery fiction': 'FF',
  'crime fiction': 'FF',
  mystery: 'FF',
  'roman policier': 'FF',
  'romans policiers': 'FF',
  'suspense fiction': 'FH',
  suspense: 'FH',
  thrillers: 'FH',
  thriller: 'FH',
  'spy stories': 'FH',
  'adventure stories': 'FJ',
  'adventure fiction': 'FJ',
  'adventure and adventurers': 'FJ',
  'war stories': 'FJ',
  'western stories': 'FJ',
  'sea stories': 'FJ',
  'horror tales': 'FK',
  'horror stories': 'FK',
  'horror fiction': 'FK',
  horror: 'FK',
  'ghost stories': 'FK',
  'science fiction': 'FL',
  'science-fiction': 'FL',
  'fantasy fiction': 'FM',
  fantasy: 'FM',
  'fairy tales': 'FN',
  fables: 'FN',
  'folk tales': 'FN',
  legends: 'FN',
  contes: 'FN',
  'erotic stories': 'FP',
  'erotic fiction': 'FP',
  'love stories': 'FR',
  'romance fiction': 'FR',
  romance: 'FR',
  'domestic fiction': 'FS',
  'historical fiction': 'FV',
  'roman historique': 'FV',
  'christian fiction': 'FW',
  'humorous stories': 'FU',
  'humorous fiction': 'FU',
  // Comics
  'comic books, strips': 'XA',
  'comics & graphic novels': 'XA',
  'graphic novels': 'XAB',
  'graphic novel': 'XAB',
  'romans graphiques': 'XAB',
  'cartoons and comics': 'XA',
  'bandes dessinées': 'XAD',
  'bande dessinée': 'XAD',
  manga: 'XAM',
  mangas: 'XAM',
  manhwa: 'XAM',
  manhua: 'XAM',
  comics: 'XA',
  // Children's
  "children's fiction": 'YF',
  'juvenile fiction': 'YF',
  "children's stories": 'YF',
  'young adult fiction': 'YF',
  'picture books': 'YB',
  'picture books for children': 'YB',
  'juvenile poetry': 'YD',
  "children's poetry": 'YD',
  'juvenile literature': 'YN',
  "children's literature": 'YN',
  'ouvrages pour la jeunesse': 'YN',
  // Literature other than fiction
  poetry: 'DC',
  poésie: 'DC',
  poems: 'DC',
  drama: 'DD',
  plays: 'DD',
  théâtre: 'DD',
  theatre: 'DD',
  biography: 'DN',
  biographies: 'DN',
  autobiography: 'DN',
  correspondence: 'DN',
  diaries: 'DN',
  essays: 'DN',
  'history and criticism': 'DS',
  'criticism and interpretation': 'DS',
  'literary criticism': 'DS',
  'histoire et critique': 'DS',
  'critique et interprétation': 'DS',
  // Non-fiction
  art: 'AB',
  arts: 'AB',
  painting: 'AF',
  sculpture: 'AF',
  photography: 'AJ',
  design: 'AK',
  architecture: 'AM',
  'motion pictures': 'AT',
  theater: 'AT',
  dance: 'AT',
  music: 'AV',
  dictionaries: 'CB',
  linguistics: 'CF',
  encyclopedias: 'GB',
  bibliography: 'GB',
  'social life and customs': 'JB',
  'manners and customs': 'JB',
  folklore: 'JB',
  women: 'JB',
  'social conditions': 'JH',
  sociology: 'JH',
  anthropology: 'JH',
  'social sciences': 'JH',
  psychology: 'JM',
  education: 'JN',
  'study and teaching': 'JN',
  'politics and government': 'JP',
  'political science': 'JP',
  'foreign relations': 'JP',
  politics: 'JP',
  'military history': 'JW',
  'economic conditions': 'KC',
  'economic policy': 'KC',
  economics: 'KC',
  finance: 'KF',
  accounting: 'KF',
  management: 'KJ',
  business: 'KJ',
  'business & economics': 'KJ',
  marketing: 'KJ',
  law: 'L',
  'law and legislation': 'L',
  medicine: 'MB',
  medical: 'MB',
  history: 'NH',
  histoire: 'NH',
  civilization: 'NH',
  'world war, 1939-1945': 'NH',
  'world war, 1914-1918': 'NH',
  antiquities: 'NK',
  archaeology: 'NK',
  mathematics: 'PB',
  science: 'PD',
  astronomy: 'PG',
  physics: 'PH',
  chemistry: 'PN',
  biology: 'PS',
  botany: 'PS',
  zoology: 'PS',
  philosophy: 'QD',
  philosophie: 'QD',
  ethics: 'QD',
  religion: 'QR',
  bible: 'QR',
  christianity: 'QR',
  'catholic church': 'QR',
  'church history': 'QR',
  theology: 'QR',
  islam: 'QR',
  judaism: 'QR',
  buddhism: 'QR',
  'religious aspects': 'QR',
  geology: 'RB',
  geography: 'RG',
  'environmental aspects': 'RN',
  ecology: 'RN',
  sports: 'SC',
  'sports & recreation': 'SC',
  technology: 'TB',
  engineering: 'TB',
  agriculture: 'TV',
  computers: 'UB',
  'computer science': 'UB',
  health: 'VF',
  'self-help': 'VS',
  cooking: 'WB',
  cookery: 'WB',
  cookbooks: 'WB',
  handicraft: 'WF',
  'wit and humor': 'WH',
  humor: 'WH',
  gardening: 'WM',
  'nature study': 'WN',
  genealogy: 'WQ',
  'description and travel': 'WT',
  guidebooks: 'WT',
  travel: 'WT',
};

/**
 * Patterns over a lowercased, trimmed subject, first match wins. Open Library carries many
 * retailer headings ("Fiction, mystery & detective, general") and inverted ones ("France,
 * fiction"). Written in the syntax RE2 (DuckDB) and JavaScript share.
 */
export const SUBJECT_PATTERNS: readonly (readonly [pattern: string, ThemaCode])[] = [
  ['^fiction, mystery & detective', 'FF'],
  ['^fiction, (thrillers|suspense|espionage)', 'FH'],
  ['^fiction, science fiction', 'FL'],
  ['^fiction, fantasy', 'FM'],
  ['^fiction, romance', 'FR'],
  ['^fiction, historical', 'FV'],
  ['^fiction, (horror|ghost|occult)', 'FK'],
  ['^fiction, (action & adventure|war & military|westerns|sea stories)', 'FJ'],
  ['^fiction, humorous', 'FU'],
  ['^fiction, (family life|domestic)', 'FS'],
  ['^fiction, sagas', 'FT'],
  ['^fiction, (christian|religious)', 'FW'],
  ['^fiction, erotica', 'FP'],
  ['^fiction, (fairy tales|folk tales)', 'FN'],
  ['^(juvenile|young adult) fiction', 'YF'],
  ['^juvenile nonfiction', 'YN'],
  [', juvenile fiction$', 'YF'],
  [', juvenile literature$', 'YN'],
  ['^comics & graphic novels, manga', 'XAM'],
  ['^comics & graphic novels', 'XA'],
  ['^fiction, ', 'FB'],
  [', fiction$', 'FB'],
  [' fiction$', 'FB'],
  [' poetry$', 'DC'],
  [' drama$', 'DD'],
  [' language$', 'CB'],
];

export function themaFromSubject(subject: string): ThemaCode | null {
  const text = subject.trim().toLowerCase();
  const exact = SUBJECT_TO_THEMA[text];
  if (exact && Object.hasOwn(SUBJECT_TO_THEMA, text)) return exact;
  for (const [pattern, code] of SUBJECT_PATTERNS) {
    if (new RegExp(pattern).test(text)) return code;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Categories of a work
// ---------------------------------------------------------------------------------------------

/** Codes saying what kind of story a book is: Dewey and LCC cannot tell them apart. */
function isNarrative(code: ThemaCode): boolean {
  return code.startsWith('F') || code.startsWith('X') || ['YB', 'YD', 'YF'].includes(code);
}

/** Drops a code another code of the list makes precise: `XA` next to `XAM`. */
function withoutPrefixes(codes: readonly ThemaCode[]): ThemaCode[] {
  return codes.filter((code) => !codes.some((other) => other !== code && other.startsWith(code)));
}

export interface ClassificationSignals {
  /** Normalised: see `normalizeDewey`. */
  dewey?: string | null;
  /** Normalised: see `normalizeLcc`. */
  lcc?: string | null;
  subjects?: readonly string[] | null;
}

/**
 * At most `MAX_THEMA_CODES` codes, most telling first:
 *
 * 1. the genres the subjects name (crime, science fiction, children's fiction, comics…), unless
 *    the subjects also say the book is criticism: a study of the crime novel is not a crime novel.
 *    Comics only when the class is comics too, or unknown: Open Library groups adaptations with
 *    the work they adapt, so one manga edition of _The Scarlet Letter_ puts « Manga » among the
 *    novel's subjects;
 * 2. the class of the Dewey number, else of the call number: one of the two, they say the same
 *    thing. Dropped when it only says "fiction" or "literature" and step 1 was more precise;
 *    a code that only says less than another one (`XA` next to `XAM`) is dropped too;
 * 3. without any of the above, what the remaining subjects name.
 *
 * Within a step the codes are in alphabetical order, so the result does not depend on the order
 * of the subjects.
 */
export function themaCategories(signals: ClassificationSignals): ThemaCode[] {
  const fromSubjects = [
    ...new Set(
      (signals.subjects ?? [])
        .map((subject) => themaFromSubject(subject))
        .filter((code): code is ThemaCode => code !== null),
    ),
  ].sort();
  const criticism = fromSubjects.includes('DS');
  const classCode = themaFromDewey(signals.dewey) ?? themaFromLcc(signals.lcc);
  let genres = criticism ? [] : fromSubjects.filter(isNarrative);
  if (classCode && !classCode.startsWith('X'))
    genres = genres.filter((code) => !code.startsWith('X'));
  if (genres.some((code) => code !== 'FB')) genres = genres.filter((code) => code !== 'FB');
  genres = withoutPrefixes(genres).slice(0, MAX_THEMA_CODES - 1);

  let fromClass = classCode;
  if (fromClass === LITERATURE && criticism) fromClass = 'DS';
  if ((fromClass === LITERATURE || fromClass === 'FB') && genres.length > 0) fromClass = null;

  const codes = [...genres];
  if (fromClass && !codes.includes(fromClass)) codes.push(fromClass);
  if (codes.length === 0) codes.push(...fromSubjects);
  return withoutPrefixes(codes).slice(0, MAX_THEMA_CODES);
}
