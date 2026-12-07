// Stop and line names as riders read them. ALSA's data writes the same place several ways
// ("Mouquaouama", "Moukawama", "Al Mouquaquama": all المقاومة), leaves its return-direction marker in
// ("Dar soleil v"), its line numbers ("Aghroud 1 L33"), and drops accents ("Ecole", "Hopital").
// One spelling per place, French accents and casing, abbreviations a voice can read aloud.

// Words written several ways, or missing their accents. Matched as whole words, any case.
const WORDS = {
  entree: "Entrée", ecole: "École", hopital: "Hôpital", hop: "Hôpital", cimetiere: "Cimetière",
  theatre: "Théâtre", routiere: "Routière", mosquee: "Mosquée", mosque: "Mosquée", lycee: "Lycée",
  pepiniere: "Pépinière", reservoir: "Réservoir", residence: "Résidence", cafe: "Café", college: "Collège",
  faculte: "Faculté", pecheur: "Pêcheur", peche: "Pêche", aeroport: "Aéroport", hotel: "Hôtel",
  sante: "Santé", fetes: "Fêtes", depot: "Dépôt", superieures: "Supérieures", cooperative: "Coopérative",
  feminine: "Féminine", adminstrative: "Administrative", droguorie: "Droguerie", droguerie: "Droguerie",
  pharmaie: "Pharmacie", phar: "Pharmacie", inegane: "Inezgane", afriqia: "Afriquia", hamam: "Hammam",
  hamman: "Hammam", hmam: "Hammam", lala: "Lalla", iman: "Imam", mohemmadi: "Mohammadi",
  mohammedie: "Mohammadi", dchaira: "Dcheira", imm: "Immeuble", arrond: "Arrondissement",
  assoc: "Association", lot: "Lotissement", mly: "Moulay", uni: "Université", poind: "Point",
  mouquaouama: "Moukaouama", moukawama: "Moukaouama", mouquaquama: "Moukaouama", moukaouama: "Moukaouama",
  bobker: "Boubker", credit: "Crédit", siege: "Siège", eglise: "Église", sale: "Salé", aout: "Août", reseau: "Réseau",
  patisserie: "Pâtisserie", arret: "Arrêt", ets: "Éts", bd: "Bd", administratif: "Administrative",
  qi: "Quartier Industriel", zi: "Zone Industrielle", cinema: "Cinéma", belvedere: "Belvédère",
  abdlz: "Abdelaziz", abdelah: "Abdellah", attamyouz: "Attamayouz", attamayouz: "Attamayouz",
};
// Kept as written: acronyms and names that look like words above but aren't.
const UPPER = new Set(["chu", "one", "onep", "cnss", "rtm", "encg", "erac", "riu", "rn", "rn1", "aga"]);
const SMALL = new Set(["de", "des", "du", "aux", "et", "en", "d"]);
// "la", "le", "les" only after "de" ("Rue de la Foire"); elsewhere they start a name ("La Cossa").
const ARTICLES = new Set(["la", "le", "les"]);
// Whole names that rules can't fix.
const WHOLE = {
  "prov ministere de l'education": "Délégation de l'Éducation",
  "soc mar. des fertilisants": "Société Marocaine des Fertilisants",
  "abdr bouabid afoulki": "Abderrahim Bouabid – Afoulki",
  "uni-ecoles superieures": "Université – Écoles Supérieures",
  "fac de lettres": "Faculté des Lettres",
  "fac de sciences": "Faculté des Sciences",
  "fac de sciences 2": "Faculté des Sciences 2",
  "salam fac de sciences-assalam": "Salam – Faculté des Sciences",
  "salam fac des lettres-assalam": "Salam – Faculté des Lettres",
  "20 nov istat-c. de diagnostic": "20 Novembre – Centre de Diagnostic",
  "av. 29 fev. centre de sante": "Av. 29 Février – Centre de Santé",
  "win-kolea": "Winxo Kolea",
  "dom-villa limoun": "Villa Limoun",
  "les amicales rn1-afriquia-": "Les Amicales RN1 – Afriquia",
  "moukawama qi": "Moukaouama Quartier Industriel",
  "assaka -tikiouine zi": "Assaka – Tikiouine Zone Industrielle",
  "zi sortie": "Zone Industrielle – Sortie",
  "terminus amskroud poste": "Terminus Amskroud Poste",
  "centre de sante ben": "Bensergao – Centre de Santé",
  "salle couverte bens": "Bensergao – Salle Couverte",
  "ben sergaou centre": "Bensergao Centre",
  "ben sergaou pepn": "Bensergao Pépinière",
  "imam boukhari tafoukt": "Imam Boukhari – Tafoukt",
  "les amicales rn1-afriquia": "Les Amicales RN1 – Afriquia",
  "rn1 arrond urbain-stationshell": "RN1 Arrondissement Urbain – Station Shell",
  "rue de fez-boutchakate": "Rue de Fez – Boutchakate",
  "rue de fez-cinema salam": "Rue de Fez – Cinéma Salam",
  "chouhada med 5-arret 2": "Chouhada Mohammed V – Arrêt 2",
  "aghrouda": "Aghroud",
  // Riders say Kamra (reported by a rider, 2026-12-07); the map has it as "Al Kamba".
  "al kamba": "Al Kamra",
  // The Aerobus's hotel codes, written out as its own stop list writes them (2025).
  "h.r.atlas": "Royal Atlas",
  "h.b.club": "Beach Club",
  "h.riu": "Riu Tikida",
  "h.amadil": "Amadil",
  "v.sonaba": "Villa Sonaba",
  "baguette doree": "Iken Park",
  "terminus founty": "Entrée Founty",
  "p.e. vallee des oiseaux": "Vallée des Oiseaux",
};

const key = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

function words(s) {
  // "Med V", "Med 5", "Med Vi": Mohammed V / VI (an avenue, not a direction marker).
  s = s.replace(/\bMed\s+(VI|Vi|vi)\b/g, "Mohammed VI").replace(/\bMed\s+(V|5)\b/g, "Mohammed V");
  // Prefixes that add nothing to a stop's name.
  s = s.replace(/^Arret\s+/i, "").replace(/\bHassan\s+2\b/g, "Hassan II").replace(/\bP\.E\.\s*/g, "");
  // "3Eme" → "3e", "Rond Poind" → "Rond-Point".
  s = s.replace(/\b(\d+)\s*Eme\b/gi, "$1e").replace(/\bRond[\s-]?Poin[dt]\b/gi, "Rond-Point");
  // "Marche Verte" is the Green March; any other "Marche" is a market.
  s = s.replace(/\bMarche\b(?!\s+Vert)/gi, "Marché").replace(/\bMarche\s+Vert\b/gi, "Marche Verte");
  const word = (w, at) => {
    const lower = w.toLowerCase();
    if (UPPER.has(lower)) return lower.toUpperCase();
    // "Wifaq1" → "Wifaq 1", "Bobker1" → "Boubker 1".
    const glued = /^(\p{L}{3,})(\d+)$/u.exec(w);
    if (glued) return `${word(glued[1], at)} ${glued[2]}`;
    if (WORDS[lower]) return WORDS[lower];
    if (at > 0 && SMALL.has(lower)) return lower;
    if (at > 0 && ARTICLES.has(lower) && /\bde\s+$/i.test(src.slice(0, at))) return lower;
    if (/^[ivx]+$/i.test(w) && w.length <= 3 && at > 0) return w.toUpperCase(); // Hassan II, Med VI
    // "SAADA" → "Saada"; short capitals ("H.R.") stay.
    const rest = w.length > 3 && w === w.toUpperCase() ? w.slice(1).toLowerCase() : w.slice(1);
    return w[0].toUpperCase() + rest;
  };
  const src = s;
  return s.replace(/[\p{L}\d]+/gu, word);
}

/**
 * The name a rider reads, from ALSA's. `known` holds the other names (as `key()`s): a trailing
 * "V" is ALSA's mark for the return direction only when the name without it exists too.
 * @param {string} raw
 * @param {Set<string>} [known]
 */
export function fixName(raw, known = new Set()) {
  let s = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!s) return s;
  // The return-direction marker: "Dar soleil v", "Iberostarv", "Entrée Tamait-V", "Mosquee V.".
  const bare = s.replace(/(?:\s*-\s*|\s+)?[Vv]\.?$/, "").replace(/([a-zé\d])[Vv]$/, "$1").trim();
  // Always a marker: "V." at the end, or a capital V glued to a small letter ("AttamayouzV").
  if (bare !== s && (known.has(key(bare)) || /\sV\.$/.test(s) || /[a-zé]V$/.test(s))) s = bare;
  // Line numbers left in names: "Aghroud 1 L33", "El Houda Banques L3".
  s = s.replace(/\s+L\d{1,3}$/, "");
  s = s.replace(/[-–\s]+$/, "");
  if (WHOLE[key(s)]) return WHOLE[key(s)];
  // Hyphens between two names read as a dash: "Jihadia-Souk Inezgane" → "Jihadia – Souk Inezgane".
  // Only between words of 4 letters or more ("Amm-Plas" stays), and before a capital or a digit.
  s = s.replace(/\s*-\s*(?=[\p{Lu}\d])/gu, (m, at) => (/[\p{L}\d]{4}$/u.test(s.slice(0, at)) ? " – " : m));
  s = s.replace(/^Av[.\s-]+/i, "Av. ");
  s = words(s);
  // Hotel codes: "H.R.ATLAS" → "H.R. Atlas", "H.AMADIL" → "H. Amadil".
  s = s.replace(/^H\.([A-Z]\.)?(?=[A-Z])/, (_, b) => `H.${b ?? ""} `);
  return s.replace(/\s+/g, " ").trim();
}

/** A direction's end, as "→ Taoukt": the word "Terminus" adds nothing there. */
export function endName(name) {
  const s = String(name ?? "").replace(/\s*[-–]?\s*\bterminus\b\s*[-–]?\s*/gi, " ").replace(/\s+/g, " ").trim();
  return s || name;
}

export { key as nameKey };
