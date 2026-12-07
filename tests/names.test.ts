import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain .mjs build script
import { endName, fixName, nameKey } from "../scripts/names.mjs";

const known = new Set(["Dar soleil", "Iberostar", "H.R.ATLAS", "Camping Med", "Entrée Tamait", "Chouhada Med V 37", "Arrondissement Azrou1", "Prov ministére de l'education", "Centre de santé ben"].map(nameKey));
const cases: [string, string][] = [
  ["Al Mouquaquama", "Al Moukaouama"],
  ["Mouquaouama Sud Inbiaat", "Moukaouama Sud Inbiaat"],
  ["Moukawama Qi", "Moukaouama Quartier Industriel"],
  ["Av Moukaouama La Cossa", "Av. Moukaouama La Cossa"],
  ["Ecole attamayouzV", "École Attamayouz"],
  ["Ecole attamyouz", "École Attamayouz"],
  ["Avenue faissal ben abdlz", "Avenue Faissal Ben Abdelaziz"],
  ["Mouquaouama Cinema Salam", "Moukaouama Cinéma Salam"],
  ["Rue De Fez-Boutchakate", "Rue de Fez – Boutchakate"],
  ["Usine Les Enchoix", "Usine Les Enchoix"],
  ["Dar soleil v", "Dar Soleil"],
  ["Iberostarv", "Iberostar"],
  ["H.R.ATLASV", "Royal Atlas"],
  // A hotel code no stop list writes out still reads as one.
  ["H.R.TAFOUKT", "H.R. Tafoukt"],
  ["Camping Med V", "Camping Med"],
  ["Mohammed V", "Mohammed V"],
  ["Chouhada Med V 37-V", "Chouhada Mohammed V 37"],
  ["Chouhada Med 5", "Chouhada Mohammed V"],
  ["Maroc Telecom Med Vi", "Maroc Telecom Mohammed VI"],
  ["Entrée Tamait-V", "Entrée Tamait"],
  ["Kasbah Tahar Mosquee V.", "Kasbah Tahar Mosquée"],
  ["Arrondissement Azrou1v", "Arrondissement Azrou 1"],
  ["Aghroud 1 L33", "Aghroud 1"],
  ["El Houda Banques L3", "El Houda Banques"],
  ["Imam boukhari tafoukt L16", "Imam Boukhari – Tafoukt"],
  ["Iman Boukhari-Tafoukt", "Imam Boukhari – Tafoukt"],
  ["Port De Peche", "Port de Pêche"],
  ["Hotel De Ville Dcheira", "Hôtel de Ville Dcheira"],
  ["Entree Hay Assalam", "Entrée Hay Assalam"],
  ["Hop Hassan Ii", "Hôpital Hassan II"],
  ["Hassan I", "Hassan I"],
  ["Poste Inegane", "Poste Inezgane"],
  ["Arret Lala Meriem", "Lalla Meriem"],
  ["Fac De Lettres", "Faculté des Lettres"],
  ["Jihadia-Souk Inezgane", "Jihadia – Souk Inezgane"],
  ["Amm-Plas", "Amm-Plas"],
  ["Rond-point dchaira", "Rond-Point Dcheira"],
  ["Lycee Marche Verte", "Lycée Marche Verte"],
  ["Marche Des Poissons", "Marché des Poissons"],
  ["El Hajeb Marche Municipal", "El Hajeb Marché Municipal"],
  ["Cnss", "CNSS"],
  ["One", "ONE"],
  ["Patisserie SAADA", "Pâtisserie Saada"],
  ["3Eme Annexe Adminstrative", "3e Annexe Administrative"],
  ["Wifaq1", "Wifaq 1"],
  ["Tigmi N Bobker1", "Tigmi N Boubker 1"],
  ["Prov ministére de l'educationV", "Délégation de l'Éducation"],
  ["Centre de santé benV", "Bensergao – Centre de Santé"],
  ["Ben Sergaou Centre", "Bensergao Centre"],
  ["Centre D'oncologie", "Centre d'Oncologie"],
  ["L'Wafa-L'Qods", "L'Wafa – L'Qods"],
  ["Terminus CHU", "Terminus CHU"],
  ["Rue de la Foire", "Rue de la Foire"],
  ["Les Amicales Rn1-Afriquia-", "Les Amicales RN1 – Afriquia"],
  ["Crédit agricole", "Crédit Agricole"],
  ["Credit Agricole", "Crédit Agricole"],
];
test("ALSA's names, one spelling each, accents and casing a rider expects", () => {
  for (const [raw, want] of cases) assert.equal(fixName(raw, known), want, raw);
});
test("a trailing V stays when it's part of the name", () => {
  assert.equal(fixName("Mohammed V", new Set()), "Mohammed V");
  assert.equal(fixName("Camping Med V", new Set()), "Camping Mohammed V");
});

test("a direction's end drops the word Terminus; P.E. and Hassan 2 read as people say them", () => {
  assert.equal(endName("Taoukt Terminus"), "Taoukt");
  assert.equal(endName("Terminus CHU"), "CHU");
  assert.equal(endName("Kasbah Tahar Terminus"), "Kasbah Tahar");
  assert.equal(endName("Terminus"), "Terminus");
  assert.equal(fixName("P.E. Vallée des oiseaux"), "Vallée des Oiseaux");
  assert.equal(fixName("Hopital Hassan 2"), "Hôpital Hassan II");
});
