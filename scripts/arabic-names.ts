// Stop names in Arabic script, from sources only: places named in both scripts on the map (OSM), the
// word table of morocco-communes (HCP names and Ministry school lists, written both ways), standard names
// of the towns and Trambus stations, and common words. A name gets Arabic only when every word in it is
// known; the others stay in Latin script rather than be spelt out letter by letter.
//
//   node scripts/arabic-names.ts [path to morocco-communes]   (after `bun run data`)
//   writes cities/agadir-names-ar.json, which the next data build applies.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const communes = resolve(process.argv[2] ?? process.env.COMMUNES_DIR ?? "../morocco-communes");
const { normalise } = await import(`${communes}/api/src/lib/normalise.ts`);
const { latinWords } = await import(`${communes}/api/src/lib/translitWords.ts`);
const table = JSON.parse(readFileSync(`${communes}/api/generated/translit-words.json`, "utf8")).toArabic as Record<string, string>;
const net = JSON.parse(readFileSync("public/data/agadir.json", "utf8"));

// Whole names known in both scripts, from Tobis's map (OSM): the most reliable source.
const phrases = new Map<string, string>();
// A name written in several scripts ("Inezgane ⵉⵏⵣⴳⴰⵏ إنزكان") gives its Latin part.
const latinOf = (n: { d?: string; fr?: string; en?: string }) => n.fr ?? n.en ?? (n.d ?? "").replace(/[^\p{Script=Latin}\d\s'’-]/gu, " ").replace(/\s+/g, " ").trim();
for (const p of net.places) {
  const lat = latinOf(p.n);
  if (lat && p.n.ar && !phrases.has(normalise(lat))) phrases.set(normalise(lat), p.n.ar);
}
// The operator's own spellings (ALSA's posts: "الأميكال (Les Amicales)"), the Trambus stations and main
// towns by their standard Arabic names (the uncertain ones are left
// out: Al Kamba, Al Fidiya, Place Al Ouid, Soubri). These win over the map's spelling variants.
const KNOWN: Record<string, string> = {
  "rue de la foire": "شارع المعرض", "al inbiaat": "الانبعاث", "al moukaouama": "المقاومة", "hay al hassani": "حي الحسني",
  "souk al ahad": "سوق الأحد", "al massira": "المسيرة", "facultes": "الكليات", "al houda": "الهدى", "al mahaj": "المحج",
  "place argane": "ساحة أركان", "targa": "تاركة", "sidi fares": "سيدي فارس", "azaghar": "أزغار", "assaka": "أساكا",
  "souk lakhmis": "سوق الخميس", "azzaitoune": "الزيتون", "place al amal": "ساحة الأمل", "el hajeb": "الحاجب",
  "inezgane": "إنزكان", "anza": "أنزا", "dcheira": "الدشيرة", "founty": "فونتي", "ait melloul": "أيت ملول",
  "taoukt": "تاوكت", "talborjt": "تالبرجت", "tikiouine": "تيكيوين", "amskroud": "أمسكروض", "biougra": "بيوكرى",
  "les amicales": "الأميكال", taddart: "تادارت", tadart: "تادارت", "kasbah tahar": "قصبة الطاهر", "vallee des oiseaux": "وادي الطيور", "ameskroud": "أمسكروض",
  "imimiki": "إميميكي", "souk lhad": "سوق الحد", "port de peche": "ميناء الصيد", "jihadia": "الجهادية",
  "lamzar": "لمزار", "agadir kasbah oufela": "أكادير أوفلا", "taghazout village": "قرية تغازوت", "klea": "القليعة",
  "cite des metiers": "مدينة المهن والكفاءات", "faculte des lettres": "كلية الآداب", "faculte des sciences": "كلية العلوم", "marche des poissons": "سوق السمك",
};
for (const [k, v] of Object.entries(KNOWN)) phrases.set(k, v);

// Common words, in the form they take before a name (construct state): "Hôpital Inezgane" = مستشفى إنزكان.
const COMMON: Record<string, string> = {
  hopital: "مستشفى", ecole: "مدرسة", mosquee: "مسجد", entree: "مدخل", pharmacie: "صيدلية", cafe: "مقهى",
  lycee: "ثانوية", college: "إعدادية", cimetiere: "مقبرة", poste: "بريد", souk: "سوق", place: "ساحة",
  av: "شارع", avenue: "شارع", bd: "شارع", rue: "زنقة", hay: "حي", douar: "دوار", centre: "مركز",
  station: "محطة", commune: "جماعة", faculte: "كلية", marche: "سوق", terrain: "ملعب", stade: "ملعب",
  hammam: "حمام", residence: "إقامة", cooperative: "تعاونية", immeuble: "عمارة", lotissement: "تجزئة",
  arrondissement: "مقاطعة", annexe: "ملحقة", sortie: "مخرج", port: "ميناء", carrefour: "ملتقى",
  chu: "المركز الاستشفائي الجامعي", cnss: "الضمان الاجتماعي", wilaya: "الولاية", tribunal: "المحكمة", prison: "السجن",
  marina: "المارينا", abattoir: "المجزرة", aeroport: "المطار", gendarmerie: "الدرك", caserne: "الثكنة",
  "mohammed v": "محمد الخامس", "mohammed vi": "محمد السادس", "hassan ii": "الحسن الثاني", "hassan i": "الحسن الأول",
  "quartier industriel": "الحي الصناعي", "zone industrielle": "المنطقة الصناعية", "marche verte": "المسيرة الخضراء",
  "aswak assalam": "أسواق السلام", "el hassania": "الحسنية", "hotel de ville": "البلدية", "salle des fetes": "قاعة الحفلات",
  "centre de sante": "المركز الصحي", "gare routiere": "المحطة الطرقية",
  quartier: "حي", complexe: "مركب", pepiniere: "مشتل", salle: "قاعة", km: "كلم", zone: "منطقة",
  association: "جمعية", hotel: "فندق", camping: "مخيم", cercle: "دائرة", commissariat: "مفوضية الشرطة",
  domaine: "ضيعة", depot: "مستودع", institut: "معهد", clinique: "مصحة", banque: "بنك", usine: "معمل",
  chouhada: "الشهداء", moukaouama: "المقاومة", drarga: "الدراركة", hansali: "الحنصالي", amsernat: "أمسرنات",
  et: "و", de: "", des: "", du: "", la: "", le: "", les: "", d: "",
};
const TERMINUS = /\bterminus\b/i;
const SKIP = new Set(["admin", "h", "n", "do", "st", "ste"]);
// Words that head a name in Arabic when French puts them last.
const HEADS = new Set(["centre", "souk", "mosquee", "pepiniere", "sortie", "ecole", "college", "lycee", "stade", "cimetiere", "entree", "poste", "station", "commune", "marche", "pharmacie", "hammam"]);

type Out = { ar: string | null; how: string[] };
// Common nouns that take the article when they stand alone (Port = الميناء); never a proper name.
const NOUNS = new Set(["port", "station", "poste", "centre", "souk", "marche", "stade", "cimetiere", "hammam", "terrain"]);
/** A name in parts ("Salam – Faculté des Lettres"): each part on its own, joined by the same dash. */
function arabic(name: string): Out {
  const parts = name.split(/\s+–\s+/);
  if (parts.length > 1) {
    const done = parts.map(arabicPart);
    if (done.some((d) => !d.ar)) return { ar: null, how: done.flatMap((d) => d.how) };
    return { ar: done.map((d) => d.ar).join(" – "), how: done.flatMap((d) => d.how) };
  }
  return arabicPart(name);
}
function arabicPart(name: string): Out {
  const whole = normalise(name.replace(TERMINUS, "").replace(/\s+/g, " ").trim());
  const term = TERMINUS.test(name);
  const wrap = (ar: string) => (term ? `${ar} (المحطة النهائية)` : ar);
  if (phrases.has(whole)) return { ar: wrap(phrases.get(whole)!.replace(/(^|\s)ايت(?=\s)/g, "$1أيت")), how: ["place"] };
  // Multi-word common names first ("Mohammed V"), then word by word as the engine splits them.
  let rest = whole;
  for (const k of Object.keys(COMMON).filter((k) => k.includes(" "))) rest = rest.replace(new RegExp(`\\b${k}\\b`, "g"), k.replace(/ /g, "_"));
  const toks: { ar: string; key: string; num: boolean }[] = [], how: string[] = [];
  // The longest run of words known as a place ("Les Amicales" in "Les Amicales Mosquée"), else word by word.
  const raw = rest.split(" ");
  const pieces: string[] = [];
  for (let i = 0; i < raw.length; ) {
    let j = raw.length;
    for (; j > i + 1; j--) if (phrases.has(raw.slice(i, j).join(" ").replace(/_/g, " "))) break;
    if (j > i + 1) { pieces.push(raw.slice(i, j).join(" ")); i = j; continue; }
    const first = latinWords(raw.slice(i).join(" "))[0];
    pieces.push(first);
    i += first.split(" ").length;
  }
  for (const w of pieces) {
    const key = w.replace(/_/g, " ");
    if (SKIP.has(key)) return { ar: null, how: [...how, `unknown:${key}`] };
    if (/^\d+[a-z]?$/.test(key)) { toks.push({ ar: key, key, num: true }); how.push("number"); continue; }
    if (key in COMMON) { if (COMMON[key]) toks.push({ ar: COMMON[key], key, num: false }); how.push("common"); continue; }
    if (phrases.has(key)) { toks.push({ ar: phrases.get(key)!, key, num: false }); how.push("place"); continue; }
    // Abbreviations the table reads as words ("Admin").
    const t = SKIP.has(key) ? undefined : table[normalise(key)]?.replace(/^اي(?=ت$)/, "أي");
    if (t) { toks.push({ ar: t, key, num: false }); how.push("table"); continue; }
    return { ar: null, how: [...how, `unknown:${key}`] };
  }
  // French puts "Centre", "Souk", "Mosquée" after the name; Arabic before it: Bensergao Centre = مركز بنسركاو.
  const words = toks.filter((x) => !x.num);
  const last = words.at(-1);
  if (last && words.length > 1 && HEADS.has(last.key)) { toks.splice(toks.indexOf(last), 1); toks.unshift(last); }
  // A common noun alone is "the" one: Port = الميناء.
  if (toks.length === 1 && NOUNS.has(toks[0].key) && !toks[0].ar.startsWith("ال")) toks[0] = { ...toks[0], ar: `ال${toks[0].ar}` };
  // One spelling of أيت, whichever source gave the word.
  return { ar: toks.length ? wrap(toks.map((x) => x.ar).join(" ").replace(/(^|\s)ايت(?=\s)/g, "$1أيت")) : null, how };
}

const used = new Set<string>();
for (const l of net.lines) if (!l.taxi) for (const v of l.variants) { for (const i of v.stops) used.add(net.stops[i].n.d); used.add(v.from); used.add(v.to); }
const out: Record<string, string> = {}, missing: Record<string, number> = {};
let ok = 0;
for (const name of [...used].sort()) {
  const r = arabic(name);
  if (r.ar) { out[name] = r.ar; ok++; }
  else for (const h of r.how) if (h.startsWith("unknown:")) missing[h.slice(8)] = (missing[h.slice(8)] ?? 0) + 1;
}
writeFileSync("cities/agadir-names-ar.json", `${JSON.stringify(out, null, 1)}\n`);

// One Arabic form per place. Where the map spells a place one way and the operator another ("ليزاميكال"
// vs ALSA's "الأميكال"), the operator's form wins, in the place's own name and inside every name built on
// it ("صيدلية ليزاميكال" becomes "صيدلية الأميكال").
// Read from the map's own (raw) names: the built data already carries the replacements.
const swap = new Map<string, string>();
const raw = JSON.parse(readFileSync("data/raw/agadir/places.json", "utf8")).elements as { tags?: Record<string, string> }[];
for (const e of raw) {
  const tg = e.tags ?? {};
  const k = normalise(tg["name:fr"] ?? tg["name:en"] ?? latinOf({ d: tg.name }));
  if (tg["name:ar"] && KNOWN[k] && tg["name:ar"] !== KNOWN[k] && tg["name:ar"].length > 2) swap.set(tg["name:ar"], KNOWN[k]);
}
const placesAr: Record<string, string> = {};
for (const p of net.places) {
  if (!p.n.ar || !p.n.d) continue;
  let ar = p.n.ar;
  for (const [from, to] of swap) ar = ar.replace(new RegExp(`(^|\\s)${from}(?=\\s|$)`, "g"), `$1${to}`);
  if (ar !== p.n.ar) placesAr[p.n.d] = ar;
}
// The built data this reads already carries last run's replacements, so earlier entries are kept.
let kept: Record<string, string> = {};
try {
  kept = JSON.parse(readFileSync("cities/agadir-places-ar.json", "utf8"));
} catch {}
Object.assign(kept, placesAr);
writeFileSync("cities/agadir-places-ar.json", `${JSON.stringify(kept, null, 1)}\n`);
console.log(`${swap.size} map spellings replaced by the operator's, in ${Object.keys(placesAr).length} place names`);
console.log(`${ok} of ${used.size} stop and direction names in Arabic from sources`);
console.log("most common unknown words:", Object.entries(missing).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([w, n]) => `${w} ${n}`).join(", "));
