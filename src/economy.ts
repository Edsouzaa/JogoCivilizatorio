import { RESOURCES, TERRAINS, T, isLand, claim, snowAt, exhaust, mulberry32, type World } from "./world.ts";
import { hexDistance, hexesInRadius, forNeighbors } from "./hex.ts";
import { stepRivers } from "./navigation.ts";
import { econ, debtCap } from "./eramods.ts";
import { subsistAt, SUBSIST, type SubInfo } from "./subsistence.ts";
import { chronicle, type Ev } from "./chronicle.ts";
import { tv, tvMul, tvCut, type TechVar } from "./techvars.ts";
const LIVESTOCK = new Set(["Pasto", "Estábulo"]);
const RAW = new Set<string>(RESOURCES); // matéria-prima: recurso natural (o resto é manufaturado)
/** Vagas das construções do hex: quem trabalha nelas não vive da terra. */
export function jobsAt(w: World, e: Economy, i: number) {
  let j = 0; if (e.producers.has(i)) for (let b = 0; b < BUILDINGS.length; b++) if (e.levels[b][i]) j += e.levels[b][i] * BUILDINGS[b].workers;
  const c = w.owner[i] ? e.countries[w.owner[i] - 1] : undefined; // vaga sem gente não tira ninguém da roça
  return Math.min(j, w.pop[i] * RULES.hexLaborShare * (c ? tvMul(c.research, "productionCapacity") : 1));
}
/** Difusão (mensal): tecnologias que vizinhos e parceiros já conhecem ganham progresso parcial — nunca a tecnologia inteira. */
export const DIFFUSE = { rate: 0.01, maxKnowers: 3, cap: 0.4 }; // por vizinho que conhece, × custo, por mês; teto = cap (+ technologySpread) do custo
function diffuse(e: Economy, ci: number) {
  const c = e.countries[ci], r = c.research, near = e.contacts?.[ci] ?? [];
  if (!near.length) return;
  const speed = DIFFUSE.rate * tvMul(r, "knowledgeDiffusion") * (0.5 + (c.literacy ?? 0)), cap = DIFFUSE.cap + tv(r, "technologySpread");
  for (const t of available(r)) {
    if (t.name === r.researching) continue;
    const k = near.filter((o) => e.countries[o - 1].research.known.has(t.name)).length;
    if (!k) continue;
    r.progress.set(t.name, Math.min(t.cost * cap, (r.progress.get(t.name) ?? 0) + t.cost * speed * Math.min(DIFFUSE.maxKnowers, k)));
  }
}
/** Insumo da indústria pelas tecnologias: energia, combustível, matéria-prima (recurso natural) ou manufaturado. */
function inputCut(r: Research, gi: number) {
  const n = GOODS[gi];
  return n === "Energia elétrica" ? tvCut(r, "energyEfficiency") : n === "Combustível" ? tvCut(r, "fuelEfficiency") : RAW.has(n) ? tvCut(r, "resourceEfficiency") : tvCut(r, "inputEfficiency");
}
const addSub = (t: NonNullable<Country["sub"]>, s: SubInfo) => { t.capacity += s.capacity; t.dependants += s.dependants; t.gross += s.gross; t.self += s.self; t.surplus += s.surplus; t.deficit += s.deficit; };
import { releaseStock, storeSurplus, updateAccess, updateNodes, updateComplexity, policyOf, advantage, powerShare, type TradeNode } from "./markets.ts";
import { AIRW } from "./airwar.ts";
import type { Battle } from "./battle.ts";
import { demandOf, type Supply } from "./logistics.ts";
import { collectTaxes, record, resetBook, setPopDemand, type ClassTax, type ActiveTax } from "./budget.ts";
import { warMult, convertedOutputs, exportBlocked, stepWarEconomy } from "./wareconomy.ts";
import { stepNaval, type ShipOrder } from "./naval.ts";
import { activeMethods, combine, methodKey, INDUSTRIES as INDUSTRY_NAMES } from "./methods.ts";
import { stepFirms, privateShareOf, type FirmRun, type Ledger } from "./firms.ts";
import { stepConstruction, methodInputs, sectorMethod, CONSTRUCTION_METHODS, type Project } from "./construction.ts";
import { newResearch, research, available, techSum, ERAS, TECHS, TECH_FOR_BUILDING, ERA_RESEARCH, START_YEAR, type Research, researchStep } from "./tech.ts";
import { jobsFor, idleType, newPops, distributeIncome, computeQol, updateLoyalty, lowerClassQol, P, POP_RULES, type Pops } from "./pops.ts";
import { lawFx, newPolitics, updatePolitics, advanceLaw, lawOf, LAWS, type Politics } from "./politics.ts";
import { cityTax, adminBonus, updateStates, type State } from "./states.ts";
import type { Flag } from "./flags.ts";
import { makeName } from "./names.ts";
import { updateControl, CONTROL } from "./control.ts";
import { relation, DIPLO, stepDiplomacy } from "./diplomacy.ts";
import { payTribute, stepSubjects, type Subject } from "./subjects.ts";
import { stepClaims, type Claim } from "./claims.ts";
import { foundingCost, updateExpansion } from "./expansion.ts";
import { expireProposals, type Proposal, type Vote } from "./proposals.ts";
import { rulerOf, attrMod, CHAR, noteRuler, lawNote, note, diplomatOf, diplomatBonus, type Character, skill } from "./characters.ts";
import { homeIdentity, stepCulture, type Identity } from "./culture.ts";
import { ADMIN, hasIncentive, stepAdmin, adminCap, INCENTIVES, incFx, incCountryFx, incCountryVars, type Incentive } from "./admin.ts";
import { BUILDING_KIND } from "./pops.ts";

/** Bens do jogo: matérias-primas do mapa (mesmos índices de RESOURCES) + produtos industriais. */
export const GOODS = [...RESOURCES, "Bronze", "Tecidos", "Ferramentas", "Armas", "Papel",
  "Cerâmica", "Couro", "Bebidas", "Vidro", "Bens de luxo", "Produtos alimentícios", "Pólvora", "Máquinas", "Materiais impressos",
  "Aço", "Cimento", "Química básica", "Fertilizantes", "Medicamentos", "Combustível", "Energia elétrica", "Alumínio", "Plásticos",
  "Eletrônicos", "Baterias", "Equipamentos de energia", "Equipamentos de telecomunicações"];
const g = (n: string) => { const k = GOODS.indexOf(n); if (k < 0) throw new Error(`bem desconhecido: ${n}`); return k; };
const NG = GOODS.length;

const BASE: Record<string, number> = {
  "Grãos": 10, "Frutas e vegetais": 10, "Carne e caça": 14, "Peles": 18, "Madeira": 12, "Pedra": 10, "Fibras": 12,
  "Argila": 8, "Sal": 15, "Cobre": 30, "Estanho": 35, "Ferro": 30, "Ouro": 120, "Prata": 80, "Pedras preciosas": 150,
  "Especiarias": 60, "Cavalos": 50, "Gado": 30, "Carvão mineral": 20, "Enxofre": 25, "Petróleo": 40,
  "Bronze": 60, "Tecidos": 35, "Ferramentas": 55, "Armas": 90, "Papel": 30,
  // matérias-primas novas e manufaturados (preço ≈ insumos + trabalho, como os de cima)
  "Areia de quartzo": 10, "Salitre": 25, "Bauxita": 25, "Terras raras": 80, "Lítio": 60, "Urânio": 120, "Plantas medicinais": 30,
  "Cerâmica": 20, "Couro": 30, "Bebidas": 25, "Vidro": 30, "Bens de luxo": 250, "Produtos alimentícios": 16, "Pólvora": 70, "Máquinas": 140,
  "Materiais impressos": 45, "Aço": 75, "Cimento": 25, "Química básica": 60, "Fertilizantes": 50, "Medicamentos": 110, "Combustível": 55,
  "Energia elétrica": 30, "Alumínio": 110, "Plásticos": 80, "Eletrônicos": 220, "Baterias": 160, "Equipamentos de energia": 260,
  "Equipamentos de telecomunicações": 300,
};
export const BASE_PRICE = GOODS.map((n) => BASE[n] ?? 0);

// Consumo semanal por pessoa (era tribal/antiga). Comida pesa mais; o resto é pouco por pessoa.
const POP_DEMAND = new Float64Array(NG).fill(1 / 1500);
POP_DEMAND[0] = 0;
const FOOD = ["Grãos", "Frutas e vegetais", "Carne e caça"].map(g);
const BASIC_NEEDS = [...FOOD, g("Peles"), g("Madeira")];
for (const f of FOOD) POP_DEMAND[f] = 1 / 200;
POP_DEMAND[g("Tecidos")] = 1 / 300; POP_DEMAND[g("Ferramentas")] = 1 / 800; POP_DEMAND[g("Armas")] = 1 / 3000;
POP_DEMAND[g("Bronze")] = 1 / 4000;
// bens de consumo novos (quem não alcança fica sem; só as necessidades básicas entram na qualidade de vida)
for (const [n, d] of [["Cerâmica", 2000], ["Couro", 2500], ["Bebidas", 800], ["Bens de luxo", 20000], ["Produtos alimentícios", 600], ["Materiais impressos", 3000],
  ["Medicamentos", 3000], ["Combustível", 2000], ["Energia elétrica", 800], ["Eletrônicos", 4000], ["Plásticos", 3000], ["Equipamentos de telecomunicações", 10000]] as const) POP_DEMAND[g(n)] = 1 / d;
// insumos puros (ninguém consome em casa)
for (const n of ["Areia de quartzo", "Salitre", "Bauxita", "Terras raras", "Lítio", "Urânio", "Pólvora", "Máquinas", "Aço", "Cimento", "Química básica", "Fertilizantes", "Alumínio", "Baterias", "Equipamentos de energia"]) POP_DEMAND[g(n)] = 0;

type Building = {
  name: string; workers: number;
  for: number[];                 // recursos do hex onde pode ser construída (vazio = qualquer, se industrial)
  boosts?: number; mult?: number; // melhoria: multiplica a extratora `boosts`
  industry?: { inputs: [number, number][]; outputs: [number, number][]; admin?: number; construction?: boolean; naval?: number; commerce?: { storage: number; access: number; power: number } };
  depot?: boolean;               // depósito militar: em qualquer hex de terra do país, não produz (logistics.ts) // só em hex urbano; admin = pontos administrativos por nível; construction = setor de construção (insumos e PC pelo método da era, construction.ts)
};
/**
 * Construções. Extratora: produz o recurso do hex. Melhoria: multiplica uma extratora.
 * Indústria: só em hex de cidade; compra insumos no mercado da cidade e vende o produto nele.
 * Cada nível ocupa `workers` pessoas, que saem do manpower do país.
 */
export const BUILDINGS: Building[] = [];
const add = (b: Building) => BUILDINGS.push(b) - 1;
const res = (...names: string[]) => names.map(g);
const FARM = add({ name: "Fazenda", for: res("Grãos", "Frutas e vegetais", "Fibras", "Especiarias", "Plantas medicinais"), workers: 20 });
add({ name: "Irrigação", for: BUILDINGS[FARM].for, workers: 10, boosts: FARM, mult: 0.5 });
const PASTURE = add({ name: "Pasto", for: res("Cavalos", "Gado"), workers: 15 });
add({ name: "Estábulo", for: BUILDINGS[PASTURE].for, workers: 8, boosts: PASTURE, mult: 0.4 });
add({ name: "Acampamento de caça", for: res("Carne e caça", "Peles"), workers: 15 });
const LUMBER = add({ name: "Serraria", for: res("Madeira"), workers: 20 });
add({ name: "Trilhas de transporte", for: BUILDINGS[LUMBER].for, workers: 8, boosts: LUMBER, mult: 0.3 });
const MINE = add({ name: "Mina", for: res("Pedra", "Cobre", "Estanho", "Ferro", "Ouro", "Prata", "Pedras preciosas", "Carvão mineral", "Enxofre", "Sal", "Areia de quartzo", "Salitre", "Bauxita", "Terras raras", "Lítio", "Urânio"), workers: 30 });
add({ name: "Galerias escoradas", for: BUILDINGS[MINE].for, workers: 15, boosts: MINE, mult: 0.5 });
add({ name: "Barreiro", for: res("Argila"), workers: 12 });
add({ name: "Poço", for: res("Petróleo"), workers: 20 });
// Cadeia curta. A ordem importa: Bronze sai antes das Armas no mesmo tick.
add({ name: "Fundição de bronze", for: [], workers: 40, industry: { inputs: [[g("Cobre"), 2], [g("Estanho"), 1]], outputs: [[g("Bronze"), 2]] } });
add({ name: "Tecelagem", for: [], workers: 30, industry: { inputs: [[g("Fibras"), 2]], outputs: [[g("Tecidos"), 2]] } });
add({ name: "Ferraria", for: [], workers: 35, industry: { inputs: [[g("Ferro"), 1], [g("Madeira"), 1]], outputs: [[g("Ferramentas"), 2]] } });
add({ name: "Armeiro", for: [], workers: 35, industry: { inputs: [[g("Bronze"), 1], [g("Madeira"), 1]], outputs: [[g("Armas"), 1]] } });
add({ name: "Oficina de papel", for: [], workers: 25, industry: { inputs: [[g("Madeira"), 2]], outputs: [[g("Papel"), 2]] } });
add({ name: "Centro administrativo", for: [], workers: 30, industry: { inputs: [[g("Papel"), 1]], outputs: [], admin: ADMIN.perLevel } });
export const SECTOR = add({ name: "Setor de construção", for: [], workers: 30, industry: { inputs: [], outputs: [], construction: true } });
// Revolução Industrial: fábricas grandes, mais produção por trabalhador
add({ name: "Siderúrgica", for: [], workers: 60, industry: { inputs: [[g("Ferro"), 1], [g("Carvão mineral"), 1]], outputs: [[g("Ferramentas"), 4]] } });
add({ name: "Fábrica têxtil", for: [], workers: 50, industry: { inputs: [[g("Fibras"), 2]], outputs: [[g("Tecidos"), 5]] } });
add({ name: "Arsenal", for: [], workers: 60, industry: { inputs: [[g("Ferro"), 1], [g("Carvão mineral"), 1]], outputs: [[g("Armas"), 3]] } });
// Etapa 5 (docs/construcoes.md): na ordem de dependência — quem fabrica um insumo vem antes de quem o usa no mesmo tick
const ind = (name: string, workers: number, inputs: [string, number][], outputs: [string, number][]) =>
  add({ name, for: [], workers, industry: { inputs: inputs.map(([n, q]) => [g(n), q]), outputs: outputs.map(([n, q]) => [g(n), q]) } });
ind("Olaria", 20, [["Argila", 2]], [["Cerâmica", 2]]);
ind("Oficina de ferramentas", 25, [["Madeira", 1], ["Pedra", 1]], [["Ferramentas", 1]]);
ind("Curtume", 20, [["Peles", 2]], [["Couro", 2]]);
ind("Oficina de bebidas", 20, [["Grãos", 2], ["Frutas e vegetais", 1]], [["Bebidas", 3]]);
ind("Oficina de vidro", 30, [["Areia de quartzo", 2], ["Madeira", 1]], [["Vidro", 2]]);
ind("Oficina de joias", 15, [["Ouro", 0.5], ["Prata", 0.5], ["Pedras preciosas", 0.5]], [["Bens de luxo", 1]]);
ind("Oficina de pergaminho", 20, [["Peles", 2]], [["Papel", 2]]);
ind("Moinho", 20, [["Grãos", 3]], [["Produtos alimentícios", 3]]);
ind("Manufatura de tecidos", 40, [["Fibras", 3]], [["Tecidos", 4]]);
ind("Fábrica de pólvora", 35, [["Enxofre", 1], ["Salitre", 1], ["Madeira", 1]], [["Pólvora", 2]]);
ind("Tipografia", 25, [["Papel", 2]], [["Materiais impressos", 2]]);
ind("Aciaria", 50, [["Ferro", 2], ["Carvão mineral", 1]], [["Aço", 2]]);
ind("Oficina de máquinas simples", 40, [["Ferro", 1], ["Ferramentas", 1]], [["Máquinas", 1]]);
ind("Fábrica de máquinas", 70, [["Aço", 2], ["Ferramentas", 1]], [["Máquinas", 3]]);
ind("Fábrica de cimento", 40, [["Pedra", 2], ["Argila", 1], ["Carvão mineral", 0.5]], [["Cimento", 3]]);
ind("Usina termelétrica", 40, [["Carvão mineral", 2]], [["Energia elétrica", 6]]);
ind("Usina nuclear", 80, [["Urânio", 0.2]], [["Energia elétrica", 20]]);
ind("Fábrica química", 60, [["Enxofre", 1], ["Sal", 1]], [["Química básica", 2]]);
ind("Fábrica de fertilizantes", 50, [["Química básica", 1], ["Salitre", 1]], [["Fertilizantes", 3]]);
ind("Fábrica de medicamentos", 50, [["Plantas medicinais", 2], ["Química básica", 1]], [["Medicamentos", 2]]);
ind("Refinaria", 60, [["Petróleo", 2]], [["Combustível", 3]]);
ind("Fundição de alumínio", 60, [["Bauxita", 2], ["Energia elétrica", 3]], [["Alumínio", 1]]);
ind("Fábrica de plásticos", 60, [["Petróleo", 1], ["Química básica", 1]], [["Plásticos", 2]]);
ind("Fábrica de eletrônicos", 80, [["Areia de quartzo", 2], ["Terras raras", 0.5], ["Plásticos", 0.5]], [["Eletrônicos", 1]]);
ind("Fábrica de baterias", 70, [["Lítio", 1], ["Química básica", 0.5], ["Alumínio", 0.2]], [["Baterias", 1]]);
ind("Fábrica de equipamentos de energia", 80, [["Areia de quartzo", 1], ["Aço", 1], ["Terras raras", 0.3]], [["Equipamentos de energia", 1]]);
ind("Fábrica de telecomunicações", 70, [["Vidro", 1], ["Eletrônicos", 0.5]], [["Equipamentos de telecomunicações", 1]]);
// Etapa 6: estaleiros (naval.ts) — indústria em hex colado no mar; naval = pontos navais por nível
const yard = (name: string, workers: number, inputs: [string, number][], naval: number) =>
  add({ name, for: [], workers, industry: { inputs: inputs.map(([n, q]) => [g(n), q]), outputs: [], naval } });
yard("Doca", 30, [["Madeira", 2], ["Tecidos", 0.5]], 3);
yard("Estaleiro", 50, [["Madeira", 2], ["Tecidos", 1], ["Ferro", 0.5], ["Ferramentas", 0.5]], 6);
yard("Arsenal naval", 80, [["Aço", 2], ["Máquinas", 0.5], ["Combustível", 0.5]], 12);
// Depósito de suprimentos (logistics.ts): vira fonte de suprimento do exército e soma capacidade de transporte
add({ name: "Depósito de suprimentos", for: [], workers: 10, depot: true });
// estruturas comerciais (markets.ts): estoque, acesso ao mercado nacional e poder comercial no nó
const shop = (name: string, workers: number, storage: number, access: number, power: number) => add({ name, for: [], workers, industry: { inputs: [], outputs: [], commerce: { storage, access, power } } });
shop("Posto comercial", 15, 20, 0.03, 1);
shop("Mercado local", 20, 40, 0.05, 1);
shop("Entreposto comercial", 25, 80, 0.03, 2);
shop("Companhia comercial", 40, 50, 0.02, 6);
shop("Centro comercial", 40, 120, 0.08, 4);
shop("Bolsa de comércio", 30, 0, 0.05, 5);
shop("Centro logístico comercial", 40, 200, 0.1, 2);
setPopDemand((gi) => POP_DEMAND[gi]); // budget.ts: tributo sobre consumo
const NB = BUILDINGS.length;
/** Insumos de 1 nível da indústria b nesta cidade (o setor de construção usa o método da era do país). */
const industryInputs = (e: Economy, b: number, city: City) => (b === SECTOR ? methodInputs(e, city.country) : BUILDINGS[b].industry!.inputs);
const INDUSTRIES = BUILDINGS.map((_, b) => b).filter((b) => BUILDINGS[b].industry);
for (const b of INDUSTRIES) INDUSTRY_NAMES.add(BUILDINGS[b].name); // methods.ts: indústria sem métodos próprios ganha os genéricos
for (const [name] of TECH_FOR_BUILDING) if (!BUILDINGS.some((b) => b.name === name)) throw new Error(`tecnologia libera construção inexistente: ${name}`);
for (const t of TECHS) for (const [name] of t.bonus ?? []) if (!BUILDINGS.some((b) => b.name === name)) throw new Error(`bônus para construção inexistente: ${name}`);

const JOBS = ERAS.map((_, era) => BUILDINGS.map((b) => jobsFor(b.name, era))); // [era][construção]

/** Tecnologia que a construção b exige, se exigir alguma. */
export const techFor = (b: number) => TECH_FOR_BUILDING.get(BUILDINGS[b].name);

/**
 * Crescimento natural (uma vez por mês): cada hex cresce pela sobra de comida no mercado da cidade dele, até o teto do hex.
 * Comida = oferta ÷ consumo dos 3 alimentos depois do comércio. Abaixo de foodMin não cresce (a fome é events.ts);
 * em foodFull ou mais cresce a taxa cheia. Tecnologias (Agricultura, medicina...) somam à taxa.
 */
export function growPopulation(w: World, e: Economy) {
  const rate = e.cities.map((k, ci) => {
    const m = k.market; let have = 0, need = 0;
    for (const f of FOOD) { have += m.supply[f]; need += m.pop * POP_DEMAND[f]; }
    const ratio = need > 0 ? have / need : 0, c = e.countries[k.country - 1];
    const food = Math.max(0, Math.min(1, (ratio - GROWTH.foodMin) / (GROWTH.foodFull - GROWTH.foodMin)));
    return (food * GROWTH.yearly * (1 + techSum(c.research, "growth") + lawFx(c.politics, "growth", c.control) + incFx(e, ci, "growth")) * (e.plague?.[ci] ? 0 : 1)) / 13; // 13 meses de 4 semanas
  });
  for (const i of e.owned) {
    const k = e.market[i];
    if (!isLand(w.terrain[i])) continue;
    let r = k ? rate[k - 1] : 0;
    if (!k) { // sem cidade: só a comida da própria terra (subsistência) conta
      const c = e.countries[w.owner[i] - 1], sub = subsistAt(w, e, i, c, POP_DEMAND[FOOD[0]], jobsAt(w, e, i), BUILDINGS);
      const ratio = w.pop[i] > 0 ? sub.gross / (w.pop[i] * POP_DEMAND[FOOD[0]] * 3) : 1; // comida da terra ÷ o que a gente come (pressão alta: cai)
      r = (Math.max(0, Math.min(1, (ratio - GROWTH.foodMin) / (GROWTH.foodFull - GROWTH.foodMin))) * GROWTH.yearly * (1 + techSum(c.research, "growth") + lawFx(c.politics, "growth", c.control))) / 13;
    }
    if (!r) continue;
    const cap = popCap(w, e, i);
    if (w.pop[i] < cap) w.pop[i] = Math.min(cap, w.pop[i] * (1 + r) + GROWTH.seed * r / GROWTH.yearly);
  }
}
export const GROWTH = {
  yearly: 0.01,  // crescimento por ano com comida farta (antes das tecnologias)
  foodMin: 0.8,  // comida ÷ consumo abaixo disto: não cresce
  foodFull: 1.2, // acima disto: cresce a taxa cheia
  seed: 0.5,     // pessoas por ano que chegam a um hex quase vazio com comida (família que se muda)
};

export const MIN_PRICE = 0.5, MAX_PRICE = 1.75; // -50% a +75% do preço base

/** Fator de preço pela oferta e demanda: falta empurra para +75%, sobra para -50%. */
export function priceFactor(supply: number, demand: number) {
  if (supply <= 0 && demand <= 0) return 1;
  return Math.min(MAX_PRICE, Math.max(MIN_PRICE, 1 + (demand - supply) / Math.max(supply, demand)));
}

export const RULES = {
  outputPerLevel: 5,        // unidades por semana por nível de extratora; indústria = receita × nível
  buildCost: 100,           // custo do nível n = buildCost * n
  upkeepPerLevel: 0.5,      // por semana, por nível de qualquer construção
  interestYear: 0.05,       // juros anuais da dívida
  bankruptDebtToGdp: 2,     // dívida > 2× PIB anual = falência
  bankruptPenalty: 0.75,    // produção ×0.75 enquanto falido
  bankruptWeeks: 52,
  manpowerShare: 0.5,       // fração da população que pode ser mobilizada (trabalho ou exército); tribal = quase todos
  subsistence: 0.8,         // comida que cada hex produz sozinho, em fração do que a população dele come × fertilidade
  hexLaborShare: 0.5,       // fração da população do hex que trabalha nas construções dele
  hexOverstaff: 2,          // vagas do hex até 2× a metade do teto de população (gente vem das redondezas)
  startSettlers: 2,
  settlerCost: 200,         // dinheiro para treinar colonos
  settlerPop: 20,           // pessoas que saem da capital para virar colonos
  minCityDistance: 2,       // hexágonos entre cidades (2 = um hex livre entre elas)
  settlerSupplyRange: 6,    // colonos a mais que isto de uma cidade do país ficam sem suprimentos
  settlerAttrition: 0.05,   // fração das pessoas dos colonos que morre por semana sem suprimentos
  settleClaimRadius: 1,     // território que uma cidade nova reivindica (cresce com o tamanho)
  manpowerRegen: 0.02,      // fração do teto de manpower recuperada por semana
  radicalPenalty: 0.3,      // produção × (1 − isto × fração de radicais)
  radicalLegitimacy: 0.3,   // legitimidade − isto × fração de radicais
  migrationMinQol: 5,       // diferença mínima de QV da classe baixa para alguém emigrar
  migrationMonth: 0.003,    // fração máxima da população rural que emigra por mês (com 50 pontos de diferença)
  foreignShare: 0.25,       // fração da sobra que vai para parceiros comerciais por semana
  foreignRange: 25,         // cidades a até esta distância de uma cidade do parceiro comerciam (portos: o dobro)
  tariff: 0.1,              // quem importa cobra esta fração do valor importado
  portTradeBonus: 1.5,      // cidade em rio navegável exporta esta vezes mais
  taxBaseEfficiency: 0.5,   // arrecadação = imposto × (isto + legitimidade): legitimidade 0,5 arrecada 100%
  migrationWeek: 0.0005,    // fração da população rural que vai para a cidade do mercado por semana
  cityGrowthPct: 0.1,       // a cidade ganha +1 hex de território a cada 10% de gente a mais (growCities; tecnologia cityGrowth reduz)
  cityRadius: 5,            // território e centros urbanos da cidade: até 5 hexes do centro
  urbanCost: 40,            // centro urbano novo (ação do jogador): isto × tamanho da cidade em dinheiro
  aiUrbanPop: 700, aiUrbanReserve: 3, // IA: um centro a cada 700 pessoas da cidade, com 3× o preço em caixa
  cityGrowthPop: 300,       // a IA estima a cidade cheia por isto × tamanho (painel)
  cityReachBase: 4,         // alcance do mercado da cidade em hexes (+1 a cada 3 de tamanho); além é só território do país
  oceanTradeNoNav: 0.2,     // comércio exterior além-mar sem Navegação: só isto passa (oceano profundo)
  harborCost: 120,          // porto nível n custa isto × n
  harborTrade: 0.25,        // cada nível: +25% do que a cidade troca
  roadCost: 80,             // estrada nível n custa isto × n
  roadTrade: 0.1,           // cada nível: +10% do que a cidade manda/recebe no comércio terrestre (mais barato levar)
  roadControl: 0.05,        // cada nível: +5% de controle máximo na região da cidade
  popCapRural: 600,         // teto de população de um hex rural (× fertilidade do terreno)
  popCapUrban: 2500,        // teto de um centro urbano...
  popCapPerEra: 0.25,       // ...que sobe isto por era (saneamento, técnicas)
  urbanExtract: 0.5,        // centro urbano tira só metade dos recursos naturais...
  urbanIndustry: 1.25,      // ...mas a indústria rende mais
  maxCitySize: 91,          // raio 5 em volta do centro (1 + 6 + 12 + 18 + 24 + 30)
  researchBase: 3,          // pontos de pesquisa por semana de qualquer país (tribo média ≈ 3,5 da tabela; atrasadas só pela "vontade")
  researchPerPop: 1000,     // pontos por semana = √(população ÷ isto): 4 mil pessoas dão 2, 100 mil dão 10 (país grande pesquisa mais, sem disparar)
  // letrados: o alvo vem das tecnologias de ensino; anda devagar até ele; pesquisa × (1 + literacyResearch × letrados)
  literacyTechs: [["Escrita", 0.05], ["Universidades", 0.1], ["Imprensa", 0.15], ["Iluminismo", 0.15], ["Telégrafo", 0.1], ["Rádio", 0.1], ["Computadores", 0.15], ["Internet", 0.15]] as [string, number][],
  literacyYear: 0.01,       // quanto a fração anda por ano até o alvo
  literacyResearch: 1.5,
  diffusion: 0.15,          // +pesquisa por vizinho/parceiro que já conhece a tecnologia...
  diffusionMax: 0.6,        // ...até isto
};

export type Market = {
  supply: Float64Array; demand: Float64Array; price: Float64Array; pop: number;
  used: Float64Array;  // consumido por indústrias neste tick
  need: Float64Array;  // consumo da população + insumos a plena carga (para o comércio)
  trade: Float64Array; // > 0 importado de outras cidades do país, < 0 exportado
  stock?: Float64Array;    // estoque guardado (markets.ts): o que encalhou, até a capacidade
  released?: Float64Array; // quanto do estoque voltou à venda nesta semana (não conta como produção)
  self?: Float64Array;     // comida de subsistência comida pela própria família (subsistence.ts): está na oferta, mas fora do PIB
};
export type City = {
  name: string; country: number; hex: number; size: number; urban: number[]; market: Market;
  port: boolean; // cidade em rio navegável: exporta mais no comércio
  river?: number; // rio navegável da cidade (w.rivers, base 1): quem tem a foz pode fechá-lo (navigation.ts)
  blockaded?: boolean; // frota inimiga na zona marítima colada: sem comércio exterior, metade do interno, sem porto
  state?: number;       // id do estado da cidade (states.ts)
  flag?: Flag;          // bandeira própria (sem ela, a do país)
  identity?: Identity;  // cultura, língua e religião da população (culture.ts)
  founded?: number;     // semana em que foi fundada (capacidade de expansão)
  isolated?: boolean;   // sem ligação por terra (nem porto) com a capital: controle menor
  harbor?: number;      // nível do porto (0 = sem porto): mais comércio, até o máximo da era
  coast?: boolean;      // algum centro urbano encosta no mar (pode ter porto)
  road?: number;        // nível da estrada que liga a cidade ao resto do país (0 = trilha)
  bombed?: number;      // bombardeio estratégico: produção menor até esta semana (airwar.ts)
  access?: number;      // acesso ao mercado nacional 0..1 (markets.ts)
  bombHit?: number;     // dano do último bombardeio (airwar.ts: bombardeio × interceptação)
  node?: string;        // nó comercial (markets.ts)
  popMark?: number;     // população da cidade no último hex ganho (ou na fundação): base do próximo crescimento
  navalWeek?: number;   // pontos navais dos estaleiros da cidade nesta semana (naval.ts)
  picked?: number[];    // centros urbanos comprados, na ordem (o resto do tamanho vem dos hexes mais perto)
};
export type Country = {
  treasury: number; debt: number; tax: number;
  gdpWeek: number; income: number; upkeep: number; interest: number;
  bankruptWeeks: number; pop: number;
  manpower: number; // pessoas livres para trabalhar em novas construções (e, no futuro, para o exército)
  gdpHistory: number[]; // PIB anual, um ponto por mês
  history?: Record<string, number[]>; // séries da aba Gráficos (history.ts)
  research: Research;
  pops: Pops;           // população por tipo de POP, renda e qualidade de vida
  politics: Politics;   // grupos, governo, legitimidade e leis
  radicals: number;     // fração da população com lealdade baixa
  migration: number;    // saldo migratório do último mês (+ chegou, − saiu)
  subsistence: number;  // valor da comida de subsistência comida em casa na semana (renda em espécie de quem vive da terra)
  diplomat?: number;    // personagem no cargo de diplomata (characters.ts)
  heirWaiting?: number; // herdeiro criança esperando a maioridade (há regente)
  incLiteracy?: number; incSkill?: number; incCulture?: number; // marcas permanentes dos incentivos (admin.ts)
  mods?: { name: string; vars: Partial<Record<TechVar, number>>; until: number }[]; // efeitos de eventos com prazo (choices.ts)
  subSold?: number;     // valor do excedente de subsistência vendido na semana
  sub?: { capacity: number; dependants: number; gross: number; self: number; surplus: number; deficit: number }; // totais da subsistência (subsistence.ts)
  bonus: Float64Array;  // +fração de produção por construção, vinda das tecnologias
  researchWeek: number; // pontos de pesquisa na última semana
  admin?: number;       // pontos administrativos guardados (admin.ts)
  primaryCulture?: number; acceptedCultures?: number[]; officialLanguage?: number; stateReligion?: number; // culture.ts
  investPool?: number;  // fundo de investimento privado (sim.ts → ai.ts privateInvest)
  investWeek?: number;  // quanto entrou na última semana
  cpWeek?: number;      // pontos de construção da última semana (base + setores; construction.ts)
  cpUsed?: number;      // quanto deles as obras usaram
  sectorMethod?: number; // método dos setores de construção na semana (construction.ts)
  warEconomy?: number;   // 0 paz, 1 guerra, 2 guerra total (wareconomy.ts)
  conversion?: boolean;  // indústria convertida para a guerra
  warSubsidy?: number;   // subsídio militar pago na última semana (firms.ts)
  insolvencies?: number; // níveis privados fechados por insolvência (firms.ts)
  upkeepPaid?: number;   // fração da manutenção paga na última semana (sem crédito, fica atrasada; eramods.ts)
  classTax?: ClassTax[];  // imposto por classe social (budget.ts); sem = o da lei de Impostos
  taxes?: ActiveTax[];    // tributos específicos ativos
  taxByClass?: number[];  // cobrado de cada classe na última semana
  specificTaxWeek?: number; sectorTaxWeek?: Record<string, number>; // tributos específicos da semana (casas / construções)
  taxNext?: number;       // cobrado nesta semana: entra no tesouro na próxima
  taxEff?: number;        // fração do devido que o Estado consegue cobrar
  book?: Record<string, number>; bookLast?: Record<string, number>; // receitas (+) e despesas (−) por categoria: semana atual e anterior
  attritionTotal?: number; // soldados perdidos por atrito (logistics.ts), fora das batalhas
  tradePolicy?: Record<string, string>; // política por mercadoria (markets.ts POLICIES)
  complexity?: number;  // Complexidade da Economia 0..1000 (markets.ts)
  tariffRate?: number;  // tarifa de importação (sem = RULES.tariff)
  ownersTake?: number;   // da renda dos donos, quanto foi ao tesouro (estatais) ou ao fundo na última semana (firms.ts)
  ruler?: number;       // id do governante (characters.ts)
  tributeWeek?: number; // tributo da semana: + recebido (soberano), − pago (súdito)
  glory?: number;       // prestígio de guerras (diplomacy.ts), se apaga devagar
  culturePenalty?: number; // pontos de lealdade perdidos por gente de cultura não aceita
  adminWeek?: number;   // produzidos na última semana
  literacy?: number;    // 0..1: fração dos letrados (sabem ler, escrever e contar); acelera a pesquisa
  control?: number;     // controle médio (pela população) na última semana
  drive: number;        // 0,3–1: vontade de sair da era tribal (tribos isoladas ficam paradas mais tempo)
  exports: number; imports: number; tariffs: number; // comércio exterior na última semana (valor) e tarifas cobradas
  infamy: number;       // reputação de agressor (ver INFAMY)
};

function updateBonus(c: Country) {
  c.bonus.fill(0);
  for (const t of TECHS) if (c.research.known.has(t.name))
    for (const [name, add] of t.bonus ?? []) c.bonus[BUILDINGS.findIndex((b) => b.name === name)] += add;
}

/** levels[b][i] = nível da construção b no hex i. market[i] = cidade (1-based) cujo mercado atende o hex. */
/**
 * Unidade no mapa (regras em war.ts): divisão do exército ou grupo de colonos.
 * strength = soldados (ou pessoas, nos colonos); org = organização 0..1.
 */
export type Division = {
  id: number; kind: "army" | "settler" | "fleet" | "air"; country: number; hex: number; strength: number; org: number;
  target: number | null; progress: number; // destino e avanço (0..1) até o próximo hex
  equip: number;                           // 0,5..1: quanto de Armas o país conseguiu dar
  siege?: number;                          // semanas cercando a cidade onde está
  unit?: string;                           // tipo de tropa (units.ts); sem = Lanceiros
  mix?: Record<string, number>;            // regimento: fração dos soldados de cada tipo (soma 1); unit = o tipo mais numeroso
  size?: number;                           // regimento: quantas divisões juntou (teto de reforço = isto × tamanho da divisão)
  morale?: number;                         // 0..1: vontade de lutar (battle.ts); separada da organização
  entrench?: number;                       // pontos de entrincheiramento parado (battle.ts)
  fatigue?: number;                        // 0..1: cansaço da marcha (logistics.ts)
  supply?: Supply;                         // abastecimento da semana (logistics.ts)
  stock?: { food: number; ammo: number; fuel: number }; // estoque do exército em semanas
  mission?: string;                        // frota (seawar.ts NAVAL_MISSIONS) ou esquadrão (airwar.ts AIR_MISSIONS)
  ready?: number;                          // esquadrão: prontidão da semana (combustível × tempo)
  priority?: number;                       // prioridade de abastecimento 1..6 (logistics.ts PRIORITIES); sem = automática
  general?: number;                        // id do personagem que comanda (characters.ts)
  supplied?: boolean;                      // exército: tinha suprimento na última semana (war.ts)
  path?: { target: number; steps: number[] }; // caminho calculado (vai no save: o lockstep precisa dele igual em todos)
};
/** Números de uma guerra, por país participante. */
export type WarStats = { start: number; dead: Record<number, number>; civil: Record<number, number>; cost: Record<number, number>; attrition?: Record<number, number> }; // dead = baixas de batalha; attrition = atrito (separado)
export type Economy = {
  week: number; levels: Uint8Array[]; producers: Set<number>;
  countries: Country[]; cities: City[];
  market: Uint16Array; urban: Uint8Array; owned: Int32Array;
  version: number; // muda a cada refresh ou ocupação: hora de redesenhar o mapa
  divisions: Division[]; nextDivision: number;
  wars: Set<string>;    // pares de países em guerra, "a-b" com a < b
  pacts: Set<string>;   // pares com acordo comercial, mesmo formato
  states: State[]; nextState: number;
  humans: number[];     // países com jogador (fora da IA)
  aiWarStart: Record<string, number>; // semana em que cada guerra da IA começou (para a paz)
  warStats?: Record<string, WarStats>; // por guerra ("a-b"): baixas, custo, desde quando
  control: Float32Array; // 0..1: quanto o governo administra o hex (control.ts)
  contacts?: number[][]; // por país: vizinhos de fronteira e parceiros comerciais (recalculado todo mês)
  characters?: Character[]; nextCharacter?: number; // personagens (characters.ts)
  obituaries?: { name: string; country: number; age: number }[]; // governantes que morreram nesta semana (aviso)
  proposals?: Proposal[]; nextProposal?: number; votes?: Vote[]; // propostas esperando jogador (proposals.ts)
  influence?: Uint16Array;            // área de influência: país que influencia cada hex livre (expansion.ts)
  outposts?: { country: number; hex: number }[]; // postos avançados (acampamentos)
  construction?: Project[]; nextProject?: number; // filas de obras (construction.ts)
  battles?: Battle[]; nextBattle?: number;        // batalhas terrestres (battle.ts)
  chronicle?: Ev[]; nextEvent?: number;          // crônica: acontecimentos registrados uma vez (chronicle.ts)
  hexCity?: Record<number, number>;               // hex → centro da cidade escolhida à mão (como no Civilization); o resto é automático
  tradeNodes?: TradeNode[];                       // nós comerciais e poder de cada país (markets.ts)
  naval?: ShipOrder[]; nextNaval?: number;        // fila de navios (naval.ts)
  methods?: Map<string, number[]>;   // método escolhido por edifício ("hex:b" → índice por categoria; methods.ts)
  ledgers?: Map<string, Ledger>;     // conta financeira de cada edifício ("hex:b"; firms.ts)
  closedRivers?: Record<number, number>; // rio navegável → país que o fechou ao comércio dos outros
  claims?: Claim[];                   // reivindicações sobre cidades (claims.ts)
  subjects?: Record<number, Subject>; // súdito → ligação com o soberano (subjects.ts)
  freed?: number[];                   // súditos que se soltaram neste mês (aviso)
  relations?: Record<string, number>; // "a-b" → −100..100 (diplomacy.ts); ausente = 0
  choices?: Record<number, { id: number; week: number }>; // evento esperando a escolha do jogador (choices.ts)
  incentives?: Incentive[]; // incentivos ativos (admin.ts)
  famine?: boolean[];    // por cidade: passando fome (events.ts)
  plague?: number[];     // por cidade: semanas de peste que restam
  news?: { kind: "fome" | "peste"; city: number }[]; // começaram nesta semana (para avisar)
  exhausted: number[];   // hexes cuja jazida acabou nesta semana (para avisar o jogador)
  occupier: Uint16Array; // país que ocupa o hex (0 = ninguém); hex ocupado não produz para o dono
};

/** Armas consumidas por semana por divisão (vão para a demanda do mercado da capital). */
export const ARMS_PER_DIVISION = 0.5;

const newMarket = (): Market => ({
  supply: new Float64Array(NG), demand: new Float64Array(NG), price: new Float64Array(NG).fill(1), pop: 0,
  used: new Float64Array(NG), need: new Float64Array(NG), trade: new Float64Array(NG),
});

/** Construções possíveis num hex com este recurso; indústrias só se o hex for urbano. */
export const buildingsFor = (resource: number, urban: boolean, resource2 = 0) =>
  BUILDINGS.map((_, b) => b).filter((b) => (BUILDINGS[b].depot ? true : BUILDINGS[b].industry ? urban : BUILDINGS[b].for.includes(resource) || (!!resource2 && BUILDINGS[b].for.includes(resource2))));
/** Produto que a construção b tira do hex i (o primeiro recurso, ou o segundo se ela for dele). */
export const outputOf = (w: World, b: number, i: number) => (BUILDINGS[b].for.includes(w.resource[i]) ? w.resource[i] : w.resource2[i]);
const extractorFor = (resource: number) => BUILDINGS.findIndex((b) => !b.industry && b.boosts === undefined && b.for.includes(resource));

/** Recalcula hexes urbanos, a que mercado cada hex pertence e a lista de hexes com dono. */
export function refresh(w: World, e: Economy) {
  const N = w.W * w.H;
  e.version++;
  e.urban.fill(0); e.market.fill(0);
  const owned: number[] = [];
  for (let i = 0; i < N; i++) if (w.owner[i]) owned.push(i);
  e.owned = Int32Array.from(owned);
  let queue: number[] = [];
  e.cities.forEach((c, k) => {
    const ok = (j: number) => w.owner[j] === c.country && isLand(w.terrain[j]);
    c.urban = [...new Set([c.hex, ...(c.picked ?? []).filter(ok), ...hexesInRadius(c.hex, 5, w.W, w.H).filter(ok)])].slice(0, c.size);
    for (const j of c.urban) e.urban[j] = 1;
    c.port = c.urban.some((j) => w.navigable[j] > 0);
    c.river = c.urban.map((j) => w.riverOf?.[j] ?? 0).find((r) => r > 0);
    c.coast = c.urban.some((j) => { let s = false; forNeighbors(j % w.W, (j / w.W) | 0, w.W, w.H, (n) => { if (w.terrain[n] === T.OCEAN) s = true; }); return s; });
    e.market[c.hex] = k + 1; queue.push(c.hex);
  });
  // hexes escolhidos à mão para uma cidade (do mesmo país) ficam com ela antes da distribuição automática
  const byHex = new Map(e.cities.map((c, k) => [c.hex, k]));
  for (const [h, center] of Object.entries(e.hexCity ?? {})) {
    const k = byHex.get(center), i = +h;
    if (k !== undefined && w.owner[i] === e.cities[k].country && !e.market[i]) e.market[i] = k + 1;
  }
  // cada hex do país compra/vende no mercado da cidade mais próxima (por caminho dentro do país), até o alcance dela;
  // além disso é só território do país: tem gente, mas não pertence a nenhuma cidade (sem mercado nem imposto)
  for (let step = 1; queue.length; step++) {
    const next: number[] = [];
    for (const i of queue) {
      const kc = e.cities[e.market[i] - 1], reach = cityReach(kc.size) + Math.floor(tv(e.countries[kc.country - 1].research, "urbanPlanning"));
      if (step > reach) continue;
      forNeighbors(i % w.W, (i / w.W) | 0, w.W, w.H, (j) => {
        if (!e.market[j] && w.owner[j] === w.owner[i]) { e.market[j] = e.market[i]; next.push(j); }
      });
    }
    queue = next;
  }
}

export function createEconomy(w: World): Economy {
  const N = w.W * w.H;
  const e: Economy = {
    week: 0, levels: Array.from({ length: NB }, () => new Uint8Array(N)), producers: new Set(),
    countries: w.countries.map((_, k) => ({
      drive: 0.3 + 0.7 * (((Math.imul(w.seed + 1, 2654435761) ^ Math.imul(k + 1, 40503)) >>> 0) % 1000) / 1000, // determinístico (lockstep)
      treasury: 500, debt: 0, tax: 0.15, gdpWeek: 0, income: 0, upkeep: 0, interest: 0, bankruptWeeks: 0, pop: 0,
      manpower: 0, gdpHistory: [],
      research: newResearch(), pops: newPops(), politics: newPolitics(), radicals: 0, migration: 0, subsistence: 0, exports: 0, imports: 0, tariffs: 0, infamy: 0, bonus: new Float64Array(NB), researchWeek: 0,
    })),
    cities: w.countries.map((c, k) => ({ name: c.lang === undefined ? `Capital ${k + 1}` : makeName(c.lang, w.seed * 53 + k), country: k + 1, hex: c.capital, size: 1, urban: [], market: newMarket(), port: false })),
    market: new Uint16Array(N), urban: new Uint8Array(N), owned: new Int32Array(0), version: 0,
    divisions: [], nextDivision: 1, wars: new Set(), pacts: new Set(), states: [], nextState: 1, humans: [], aiWarStart: {}, occupier: new Uint16Array(N), exhausted: [], control: new Float32Array(N),
  };
  refresh(w, e);
  for (const i of e.owned) {
    const c = e.countries[w.owner[i] - 1];
    c.pop += w.pop[i];
    const ex = w.resource[i] ? extractorFor(w.resource[i]) : -1;
    if (ex >= 0) { e.levels[ex][i] = 1; e.producers.add(i); } // começa com extratora nível 1
  }
  updateControl(w, e, true);
  for (const city of e.cities) city.identity = homeIdentity(w, e, city.country);
  for (const c of e.countries) c.manpower += c.pop * RULES.manpowerShare;
  e.cities.forEach((city) => { for (let k = 0; k < RULES.startSettlers; k++) spawnSettlers(e, city.country, city.hex); });
  return e;
}

/** Raio de território de uma cidade pelo tamanho: 1, 2 a partir do tamanho 2, 3 a partir do 4. */
/** Quanta gente cabe no hex: rural pela fertilidade; centro urbano bem mais, crescendo com a era. */
export const popCap = (w: World, e: Economy, i: number) => {
  const r = w.owner[i] ? e.countries[w.owner[i] - 1].research : null, era = r?.era ?? 0, tech = r ? 1 + techSum(r, "popCap") : 1;
  return tech * (e.urban[i] ? RULES.popCapUrban * (1 + RULES.popCapPerEra * era) * (1 + (r ? techSum(r, "urbanCap") : 0)) : RULES.popCapRural * Math.max(0.1, TERRAINS[w.terrain[i]].fertility));
};

/** Cidade com saída para água (rio navegável ou mar com porto): troca mais e mais longe. */
/** Porto fluvial aberto: o rio não foi fechado por outro país (disputa de navegação). */
export const riverOpen = (e: Economy, c: City) => c.port && !(c.river && (e.closedRivers?.[c.river] ?? c.country) !== c.country);
const onWater = (e: Economy, c: City) => riverOpen(e, c) || (c.harbor ?? 0) > 0;
const portMult = (e: Economy, c: City) => (riverOpen(e, c) ? RULES.portTradeBonus : 1) * (1 + RULES.harborTrade * (c.harbor ?? 0));
/** Porto máximo pela era: 1 até a Clássica, +1 a cada duas eras (até 5). */
export const maxHarbor = (e: Economy, country: number) => Math.min(5, 1 + Math.floor(e.countries[country - 1].research.era / 2));

/** Melhora o porto da cidade k em 1 nível (precisa encostar no mar ou num rio navegável). */
export function buildHarbor(e: Economy, k: number): string | null {
  const city = e.cities[k];
  if (!city) return "Cidade inválida";
  if (!city.coast && !city.port) return "A cidade não encosta no mar nem num rio navegável";
  const lv = (city.harbor ?? 0) + 1, c = e.countries[city.country - 1];
  if (lv > maxHarbor(e, city.country)) return `Porto no máximo da era (${maxHarbor(e, city.country)})`;
  const cost = RULES.harborCost * lv;
  if (c.treasury < cost) return `Faltam ${Math.ceil(cost - c.treasury)} de dinheiro`;
  c.treasury -= cost; city.harbor = lv;
  return null;
}

/** Estrada máxima pela era: 1 na Tribal, até 5. */
export const maxRoad = (e: Economy, country: number) => Math.min(5, e.countries[country - 1].research.era + 1);

/** Melhora a estrada da cidade k em 1 nível. */
export function buildRoad(e: Economy, k: number): string | null {
  const city = e.cities[k];
  if (!city) return "Cidade inválida";
  const lv = (city.road ?? 0) + 1, c = e.countries[city.country - 1];
  if (lv > maxRoad(e, city.country)) return `Estrada no máximo da era (${maxRoad(e, city.country)})`;
  const cost = RULES.roadCost * lv;
  if (c.treasury < cost) return `Faltam ${Math.ceil(cost - c.treasury)} de dinheiro`;
  c.treasury -= cost; city.road = lv;
  return null;
}

/** Custo do próximo centro urbano da cidade. */
/** Alcance da cidade (hexes de caminho dentro do país): até aqui o campo compra e vende no mercado dela. */
export const cityReach = (size: number) => RULES.cityReachBase + Math.floor(size / 3);

/** Gente a mais (fração) para a cidade ganhar +1 hex de território: menos com tecnologia (cityGrowth) e incentivo urbano. */
export const territoryGoal = (e: Economy, k: number) => { const city = e.cities[k];
  return RULES.cityGrowthPct * tvCut(e.countries[city.country - 1].research, "cityGrowth") * (1 - incFx(e, k, "urban")); };
/** Melhor hex livre para o território da cidade crescer (como no Civilization): colado no país, até 5 do centro. */
export function nextTerritory(w: World, e: Economy, city: City) {
  let best = -1, bs = -Infinity;
  const cx = city.hex % w.W, cy = (city.hex / w.W) | 0;
  for (const j of hexesInRadius(city.hex, RULES.cityRadius, w.W, w.H)) {
    if (w.owner[j] || !isLand(w.terrain[j])) continue;
    let touches = false;
    forNeighbors(j % w.W, (j / w.W) | 0, w.W, w.H, (n) => { if (w.owner[n] === city.country) touches = true; });
    if (!touches) continue;
    const sc = TERRAINS[w.terrain[j]].fertility + (w.resource[j] ? 0.5 : 0) + (w.river[j] ? 0.3 : 0) - 0.15 * hexDistance(j % w.W, (j / w.W) | 0, cx, cy, w.W);
    if (sc > bs) { bs = sc; best = j; }
  }
  return best;
}
/** Hexes do país que podem virar centro urbano da cidade: vizinhos de um centro dela, até 5 do centro. */
export function urbanOptions(w: World, e: Economy, city: City) {
  const out = new Set<number>();
  for (const u of city.urban) forNeighbors(u % w.W, (u / w.W) | 0, w.W, w.H, (j) => {
    if (hexDistance(j % w.W, (j / w.W) | 0, city.hex % w.W, (city.hex / w.W) | 0, w.W) <= RULES.cityRadius && w.owner[j] === city.country && !e.urban[j] && isLand(w.terrain[j]) && !e.occupier[j]) out.add(j);
  });
  return [...out];
}
export const urbanCost = (city: City) => RULES.urbanCost * city.size;
/** Ação do jogador: transforma um hex vizinho em centro urbano da cidade k (dinheiro: obras, ruas, mercado). */
export function addUrban(w: World, e: Economy, k: number, hex: number): string | null {
  const city = e.cities[k];
  if (!city) return "Cidade inválida";
  if (city.size >= RULES.maxCitySize) return "Cidade no tamanho máximo";
  if (!urbanOptions(w, e, city).includes(hex)) return "Precisa ser hex do país, vizinho de um centro urbano da cidade e até 5 do centro";
  const c = e.countries[city.country - 1], cost = urbanCost(city);
  if (c.treasury < cost) return `Faltam ${Math.ceil(cost - c.treasury)} de dinheiro`;
  c.treasury -= cost; city.size++; city.picked = [...(city.picked ?? []), hex]; e.urban[hex] = 1;
  refresh(w, e);
  return null;
}

/**
 * Uma vez por mês, como no Civilization: a cidade ganha +1 hex de TERRITÓRIO (um só) quando a população dela
 * cresceu territoryGoal desde a fundação ou o último hex. Centro urbano não cresce sozinho: é ação do jogador
 * (addUrban, dinheiro); a IA faz o mesmo quando a cidade tem gente bastante e o caixa sobra.
 */
export function growCities(w: World, e: Economy) {
  let changed = false;
  e.cities.forEach((city, k) => {
    if (!city.market.pop) return;
    city.popMark ??= city.market.pop; // fundação (ou save antigo): marca a população de partida
    if (city.market.pop < city.popMark * (1 + territoryGoal(e, k))) return;
    const j = nextTerritory(w, e, city);
    if (j < 0) return; // sem terra livre por perto: espera (a marca não anda)
    claim(w, city.country, j, 0); // o hex e o mar colado nele
    city.popMark = city.market.pop; changed = true;
  });
  if (changed) refresh(w, e);
  e.countries.forEach((c, ci) => { // IA: centro urbano novo quando a cidade tem gente bastante e o caixa sobra
    if (e.humans.includes(ci + 1)) return;
    for (const [k, city] of e.cities.entries()) {
      if (city.country !== ci + 1 || city.size >= RULES.maxCitySize || c.treasury < urbanCost(city) * RULES.aiUrbanReserve) continue;
      if (city.market.pop < RULES.aiUrbanPop * city.size) continue;
      const opts = urbanOptions(w, e, city).sort((a, b) => w.pop[b] - w.pop[a]);
      if (opts.length) addUrban(w, e, k, opts[0]);
    }
  });
}

export const borderRadius = (size: number) => Math.min(5, 1 + Math.floor(size / 2));

export function buildCost(e: Economy, b: number, i: number) { return RULES.buildCost * (e.levels[b][i] + 1); }

/** Constrói (ou melhora) a construção b no hex i. O que faltar no tesouro vira dívida. Retorna erro ou null. */
/** Pode construir mais um nível de b no hex i? `queued` = níveis já na fila (construction.ts). Retorna erro ou null. */
export function canBuild(w: World, e: Economy, i: number, b: number, queued = 0): string | null {
  const def = BUILDINGS[b];
  if (!w.owner[i]) return "Hex sem dono";
  if (!def) return "Construção inválida";
  if (def.depot ? !isLand(w.terrain[i]) : def.industry ? !e.urban[i] : !def.for.includes(w.resource[i]) && !(w.resource2[i] && def.for.includes(w.resource2[i]))) return def.depot ? "Depósito só em terra" : def.industry ? "Indústria só em hex de cidade" : "Construção não serve para este recurso";
  if (def.boosts !== undefined && !e.levels[def.boosts][i] && !queued) return `Precisa de ${BUILDINGS[def.boosts].name} antes`;
  if (def.industry?.naval) { let sea = false; forNeighbors(i % w.W, (i / w.W) | 0, w.W, w.H, (j) => { if (w.terrain[j] === T.OCEAN) sea = true; }); if (!sea) return "Estaleiro só em hex de cidade colado no mar"; }
  if (e.levels[b][i] + queued >= 255) return "Nível máximo";
  const c = e.countries[w.owner[i] - 1], tech = techFor(b);
  if (tech && !c.research.known.has(tech)) return `Precisa pesquisar ${tech}`;
  // limite físico do hex: as vagas de todas as construções dele cabem no que a terra sustenta (teto de população)
  let workers = def.workers * (queued + 1);
  for (let k = 0; k < NB; k++) workers += e.levels[k][i] * BUILDINGS[k].workers;
  if (workers > popCap(w, e, i) * RULES.hexLaborShare * RULES.hexOverstaff) return "O hex não comporta mais um nível (vagas acima do que a terra sustenta)";
  return null;
}

/** Constrói (ou melhora) a construção b no hex i, na hora. `free` = obra da fila, já paga aos poucos (construction.ts).
 * Sem `free`, cobra do tesouro e o que faltar vira dívida. Retorna erro ou null. */
export function build(w: World, e: Economy, i: number, b: number, free = false): string | null {
  const err = canBuild(w, e, i, b);
  if (err) return err;
  const c = e.countries[w.owner[i] - 1];
  if (!free) {
    c.treasury -= buildCost(e, b, i);
    if (c.treasury < 0) { c.debt += -c.treasury; c.treasury = 0; }
  }
  e.producers.add(i);
  e.levels[b][i]++;
  return null;
}

const spawnSettlers = (e: Economy, country: number, hex: number) =>
  e.divisions.push({ id: e.nextDivision++, kind: "settler", country, hex, strength: RULES.settlerPop, org: 1, target: null, progress: 0, equip: 1 });

/** Quantos grupos de colonos o país tem. */
export const settlersOf = (e: Economy, country: number) => e.divisions.filter((d) => d.kind === "settler" && d.country === country).length;

/** O grupo de colonos `unit` funda uma cidade onde está, e deixa de existir. */
/** `later`: quem chama faz o refresh (a IA funda várias de uma vez e recalcula uma vez só). */
export function foundCity(w: World, e: Economy, unit: number, later = false): string | null {
  const s = e.divisions.find((d) => d.id === unit && d.kind === "settler");
  if (!s) return "Selecione um grupo de colonos";
  const i = s.hex, country = s.country;
  if (!isLand(w.terrain[i])) return "Precisa ser em terra";
  if (w.owner[i] && w.owner[i] !== country) return "Território de outro país";
  const col = i % w.W, row = (i / w.W) | 0;
  const dist = (h: number) => hexDistance(col, row, h % w.W, (h / w.W) | 0, w.W);
  if (e.cities.some((k) => dist(k.hex) < RULES.minCityDistance)) return `Muito perto de outra cidade (mínimo ${RULES.minCityDistance})`;
  const fc = foundingCost(w, e, country, i, RESOURCES), c = e.countries[country - 1];
  if (c.treasury < fc.cost) return `Fundar aqui custa ${fc.cost} (${fc.claim}, distância ${Math.round(fc.distance)})`;
  c.treasury -= fc.cost;
  e.divisions = e.divisions.filter((d) => d !== s);
  if (!w.owner[i]) w.owner[i] = country;
  claim(w, country, i, RULES.settleClaimRadius);
  e.cities.push({ name: cityName(w, e, country), country, hex: i, size: 1, urban: [], market: newMarket(), port: false, identity: homeIdentity(w, e, country), founded: e.week });
  { const r = rulerOf(e, country); if (r) { (r.founded ??= []).push(e.cities.at(-1)!.name); noteRuler(e, country, `fundou a cidade de ${e.cities.at(-1)!.name}`); } chronicle(e, "fundação", `fundação de ${e.cities.at(-1)!.name} (§${country}§)`, [country], r ? [r.id] : [], 2); }
  if (!later) refresh(w, e);
  return null;
}

/** Treina um grupo de colonos: custa dinheiro e gente da capital. */
export function trainSettlers(w: World, e: Economy, country: number): string | null {
  const c = e.countries[country - 1], capital = e.cities.find((k) => k.country === country);
  if (!capital) return "Sem cidades";
  if (w.pop[capital.hex] < RULES.settlerPop * 2) return "Capital pequena demais";
  if (c.treasury < RULES.settlerCost) return `Precisa de ${RULES.settlerCost} no tesouro`;
  c.treasury -= RULES.settlerCost;
  w.pop[capital.hex] -= RULES.settlerPop; c.pop -= RULES.settlerPop;
  spawnSettlers(e, country, capital.hex);
  return null;
}

/** Passa 1 de tamanho da cidade `from` para a cidade `to` (índices em e.cities), do mesmo país. */
export function transferSize(w: World, e: Economy, from: number, to: number): string | null {
  const a = e.cities[from], b = e.cities[to];
  if (!a || !b || a === b) return "Cidade inválida";
  if (a.country !== b.country) return "Só entre cidades do mesmo país";
  if (a.size <= 1) return "A cidade precisa manter tamanho 1";
  if (b.size >= RULES.maxCitySize) return "Cidade de destino no tamanho máximo";
  a.size--; b.size++;
  refresh(w, e);
  return null;
}

/**
 * Comércio entre as cidades de cada país: quem tem sobra (oferta − já usado − necessidade) manda
 * a fração da lei de Economia (tradeShare) dela para quem tem falta, dividida pela falta de cada um. `trade[gi]` > 0 = importou.
 */
// shortcut: instantâneo, sem custo por distância e só dentro do país; trocar quando entrarem rotas, nós e comércio exterior.
/**
 * Infâmia: reputação de agressor. Sobe ao declarar guerra, tomar território e descobrir armas temidas;
 * cai devagar com o tempo. Com noPacts ninguém fecha acordo; com pactsBreak os acordos caem e a IA pode se
 * juntar contra o país (ai.ts).
 */
export const INFAMY = { declareWar: 10, perHexTaken: 0.5, decayWeek: 0.2, noPacts: 25, pactsBreak: 50, coalition: 50 };

export const pactKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
export const hasPact = (e: Economy, a: number, b: number) => a !== b && e.pacts.has(pactKey(a, b));

/** Acordo comercial: os dois países precisam estar em paz. Retorna erro ou null. */
export function proposePact(e: Economy, a: number, b: number): string | null {
  if (a === b || !a || !b) return "Escolha outro país";
  if (e.wars.has(pactKey(a, b))) return "Não dá para comerciar com quem está em guerra com você";
  if (hasPact(e, a, b)) return "Já existe acordo";
  const bad = [a, b].find((x) => e.countries[x - 1].infamy >= INFAMY.noPacts);
  if (bad) return `Recusado: infâmia alta (${Math.round(e.countries[bad - 1].infamy)} ≥ ${INFAMY.noPacts})`;
  const puppet = [a, b].find((x) => e.subjects?.[x]?.kind === "Fantoche" && e.subjects[x].overlord !== (x === a ? b : a));
  if (puppet) return "Fantoche não assina acordos sem o soberano";
  if (relation(e, a, b) < DIPLO.pactMin - diplomatBonus(e, a) - diplomatBonus(e, b)) return `Recusado: relações ruins demais (${Math.round(relation(e, a, b))})`;
  e.pacts.add(pactKey(a, b));
  const ra = rulerOf(e, a), rb = rulerOf(e, b);
  chronicle(e, "tratado", `acordo comercial entre §${a}§ e §${b}§`, [a, b], [ra?.id, rb?.id, e.countries[a - 1].diplomat, e.countries[b - 1].diplomat].filter((x): x is number => x !== undefined), 2);
  for (const k of [a, b]) { const d = diplomatOf(e, k); if (d) note(d, e.week, `negociou o acordo comercial entre §${a}§ e §${b}§`); }
  noteRuler(e, a, `assinou um acordo comercial com §${b}§`); noteRuler(e, b, `assinou um acordo comercial com §${a}§`);
  return null;
}
export const cancelPact = (e: Economy, a: number, b: number) => { e.pacts.delete(pactKey(a, b)); };

/**
 * Comércio exterior: em cada acordo, as cidades de fronteira (a até foreignRange de uma cidade do parceiro;
 * portos o dobro) trocam sobra por falta, como o comércio interno, mas só foreignShare da sobra.
 * O importador cobra tariff sobre o valor importado.
 */
// shortcut: distância em linha reta e todos os acordos iguais; trocar por rotas/nós e tarifas por lei quando houver.
function foreignTrade(w: World, e: Economy) {
  for (const c of e.countries) { c.exports = 0; c.imports = 0; c.tariffs = 0; }
  for (const key of e.pacts) {
    const [a, b] = key.split("-").map(Number);
    const near = (city: City, other: number) => e.cities.some((k) => k.country === other &&
      hexDistance(city.hex % w.W, (city.hex / w.W) | 0, k.hex % w.W, (k.hex / w.W) | 0, w.W) <= RULES.foreignRange * (onWater(e, city) || onWater(e, k) ? 2 : 1));
    const pool = e.cities.filter((k) => !k.blockaded && ((k.country === a && near(k, b)) || (k.country === b && near(k, a))));
    if (!pool.some((k) => k.country === a) || !pool.some((k) => k.country === b)) continue;
    // além-mar (continentes diferentes): sem Navegação o navio não cruza o oceano profundo e quase nada passa
    const cont = (k: number) => w.continent?.[e.cities.find((x) => x.country === k)?.hex ?? 0] ?? 0;
    const overseas = cont(a) !== cont(b) || !cont(a);
    for (let gi = 1; gi < NG; gi++) {
      const net = pool.map((k) => k.market.supply[gi] - k.market.used[gi] - k.market.pop * POP_DEMAND[gi]);
      // cada país só exporta para o outro: sobra de um lado, falta do outro
      for (const [from, to] of [[a, b], [b, a]]) {
        if (exportBlocked(e, from, gi)) continue; // economia de guerra: bem estratégico não sai
        const cf = e.countries[from - 1], ct = e.countries[to - 1], pf = policyOf(cf, gi), pt = policyOf(ct, gi);
        if (pf === "Proibir exportação" || pt === "Proibir importação") continue; // política do jogador por mercadoria
        // o que o exportador põe à venda: prioridade à exportação vende até o que o povo comeria; reservar guarda 20% a mais
        const avail = (k: City, i: number) => pf === "Prioridade à exportação" ? k.market.supply[gi] - k.market.used[gi] : pf === "Reservar consumo interno" ? k.market.supply[gi] - k.market.used[gi] - 1.2 * k.market.pop * POP_DEMAND[gi] : net[i];
        let offer = 0, lack = 0;
        // vantagem comercial (eficiência) e parte do poder comercial nos nós em comum decidem quanto do excedente sai
        const adv = advantage(e, from, econ(cf, "trade"), techSum(cf.research, "trade")), share = 0.5 + powerShare(e, from, to);
        const fs = Math.min(1, RULES.foreignShare * adv * share * tvMul(cf.research, "shippingCapacity") * tvMul(cf.research, "exportCapacity"));
        pool.forEach((k, i) => { const v = k.country === from ? avail(k, i) : 0; if (k.country === from && v > 0) offer += v * Math.min(1, fs * portMult(e, k)); if (k.country === to && net[i] < 0) lack -= net[i] * tvMul(ct.research, "importCapacity"); });
        // pouca frota capaz de cruzar o oceano profundo: além-mar sem Navegação só passa uma fração
        const moved = Math.min(offer, lack) * (overseas && !e.countries[from - 1].research.known.has("Navegação") ? RULES.oceanTradeNoNav : 1);
        if (moved <= 0) continue;
        const value = moved * BASE_PRICE[gi];
        pool.forEach((k, i) => {
          let d = 0;
          if (k.country === from && avail(k, i) > 0) d = -avail(k, i) * Math.min(1, fs * portMult(e, k)) * (moved / offer);
          if (k.country === to && net[i] < 0) d = -net[i] * (moved / lack);
          k.market.supply[gi] += d; k.market.trade[gi] += d; net[i] += d;
        });
        e.countries[from - 1].exports += value;
        e.countries[to - 1].imports += value;
        e.countries[to - 1].tariffs += value * (e.countries[to - 1].tariffRate ?? RULES.tariff);
      }
    }
  }
}

function trade(e: Economy, need: (m: Market, gi: number) => number) {
  const byCountry = new Map<number, City[]>();
  for (const c of e.cities) {
    if (!byCountry.has(c.country)) byCountry.set(c.country, []);
    byCountry.get(c.country)!.push(c);
  }
  for (const [country, cs] of byCountry) {
    if (cs.length < 2) continue;
    const ms = cs.map((c) => c.market), port = cs.map((c) => (c.blockaded ? 0.5 : portMult(e, c)) * (1 + RULES.roadTrade * (c.road ?? 0)) * (c.access ?? 1) * tvMul(e.countries[c.country - 1].research, "transportCapacity") * tvMul(e.countries[c.country - 1].research, "railCapacity")); // acesso ao mercado nacional (markets.ts)
    const c0 = e.countries[country - 1];
    const share = lawOf(c0.politics, "Economia").tradeShare! * (1 + techSum(c0.research, "trade")) * econ(c0, "trade"); // lei de Economia + tecnologia + era
    for (let gi = 1; gi < NG; gi++) {
      let offer = 0, lack = 0;
      const net = ms.map((m) => m.supply[gi] - m.used[gi] - need(m, gi));
      net.forEach((n, k) => { if (n > 0) offer += n * Math.min(1, share * port[k]); else lack -= n; });
      const moved = Math.min(offer, lack);
      if (moved <= 0) continue;
      ms.forEach((m, k) => {
        const d = net[k] > 0 ? -net[k] * Math.min(1, share * port[k]) * (moved / offer) : -net[k] * (moved / lack);
        m.supply[gi] += d; m.trade[gi] += d;
      });
    }
  }
}

/**
 * Completa a população por tipo (os empregados já foram contados nas construções): clérigos, burocratas,
 * acadêmicos e, por último, quem sobra vive de subsistência. Depois divide a renda e calcula a qualidade de vida.
 */
function updatePops(e: Economy, c: Country, country: number) {
  const n = c.pops.count, r = c.research;
  const add = (t: number, v: number) => { n[t] += v; };
  add(P["Clérigos"], c.pop * POP_RULES.clergyShare);
  for (const d of e.divisions) if (d.country === country && (d.kind === "army" || d.kind === "air")) add(P["Soldados"], d.strength);
  for (const d of e.divisions) if (d.country === country && d.kind === "fleet") add(P["Marinheiros"], d.strength);
  if (r.era >= 1) { add(P["Burocratas"], c.pop * POP_RULES.bureaucratShare / 2); add(P["Escriturários"], c.pop * POP_RULES.bureaucratShare / 2); }
  if (r.known.has("Escrita")) add(P["Acadêmicos"], c.pop * POP_RULES.academicShare);
  const counted = n.reduce((s, v) => s + v, 0);
  if (counted > c.pop) { const k = c.pop / counted; for (let t = 0; t < n.length; t++) n[t] *= k; } // empregos além da população
  else add(idleType(r.known.has("Agricultura")), c.pop - counted);
  // custo semanal das necessidades de 1 pessoa, pelos preços da capital
  const cap = e.cities.find((k) => k.country === country)?.market;
  if (!cap) return; // país sem cidades: sem mercado para medir qualidade de vida
  let needCost = 0; // só necessidades básicas: comida, peles e madeira (QV 25 = básicas cobertas)
  for (const gi of BASIC_NEEDS) needCost += POP_DEMAND[gi] * BASE_PRICE[gi] * cap.price[gi];
  distributeIncome(c.pops, c.gdpWeek + c.subsistence, c.subsistence + (c.subSold ?? 0), needCost, c.ownersTake ?? 0, c.subsistence); // PIB já sem o autoconsumo; o excedente vendido é renda (tributável) de quem vive da terra
  c.taxNext = collectTaxes(e, c, country, c.taxEff ?? 0, cap.price); // impostos saem da renda; o Estado recebe na semana que vem
  computeQol(c.pops, needCost); // qualidade de vida pela renda que sobrou
}

/**
 * Migração entre países (mensal): a população rural de cada país vai para as cidades do país onde a classe
 * baixa tem a melhor qualidade de vida, se a diferença passar de migrationMinQol. A população total se conserva.
 */
// shortcut: qualquer distância e para um único destino; trocar por vizinhos/rotas quando houver fronteiras e comércio exterior.
export function migrate(w: World, e: Economy) {
  const qol = e.countries.map((c) => lowerClassQol(c.pops));
  const open = e.countries.map((c) => (1 + lawFx(c.politics, "immigration")) * tvMul(c.research, "migrationAttraction")); // lei de Imigração: 0 = fronteiras fechadas
  const dest = e.countries.map((_, a) => {
    let best = -1;
    e.countries.forEach((_, b) => { if (b !== a && open[b] > 0 && (best < 0 || qol[b] > qol[best])) best = b; });
    return best;
  });
  const rate = e.countries.map((_, a) => {
    const diff = dest[a] < 0 ? 0 : qol[dest[a]] - qol[a];
    return diff < RULES.migrationMinQol ? 0 : RULES.migrationMonth * Math.min(1, diff / 50) * Math.min(1.5, open[dest[a]]);
  });
  const inflow = new Float64Array(e.countries.length), outflow = new Float64Array(e.countries.length);
  for (const i of e.owned) {
    const a = w.owner[i] - 1;
    if (!rate[a] || e.urban[i]) continue;
    const moved = w.pop[i] * rate[a] * tvCut(e.countries[a].research, "migrationControl");
    w.pop[i] -= moved; outflow[a] += moved; inflow[dest[a]] += moved;
  }
  e.countries.forEach((c, b) => {
    c.migration = inflow[b] - outflow[b];
    if (!inflow[b]) return;
    const urban = e.cities.filter((k) => k.country === b + 1).flatMap((k) => k.urban);
    for (const j of urban) w.pop[j] += inflow[b] / urban.length;
  });
}

/** Países que se encostam (fronteira) ou têm acordo comercial, por país (índice 0 = país 1). */
export function contactsOf(w: World, e: Economy) {
  const sets = e.countries.map(() => new Set<number>());
  for (const i of e.owned) {
    const a = w.owner[i];
    forNeighbors(i % w.W, (i / w.W) | 0, w.W, w.H, (j) => { const b = w.owner[j]; if (b && b !== a) sets[a - 1].add(b); });
  }
  for (const k of e.pacts) { const [a, b] = k.split("-").map(Number); sets[a - 1].add(b); sets[b - 1].add(a); }
  return sets.map((s) => [...s].sort((x, y) => x - y));
}

/** Nome para a próxima cidade do país, na língua dele. */
export const cityName = (w: World, e: Economy, country: number) => {
  const lang = w.countries[country - 1].lang;
  return lang === undefined ? `Cidade ${e.cities.length + 1}` : makeName(lang, w.seed * 53 + e.cities.length * 7 + country);
};

/** País que ficou sem cidades perde as tropas (não há de onde abastecer, pagar nem para onde recuar). */
export function dropHomeless(e: Economy) {
  const alive = new Set(e.cities.map((k) => k.country));
  e.divisions = e.divisions.filter((d) => alive.has(d.country));
}

/** Avança uma semana. Cada cidade é um mercado; o país soma os mercados das suas cidades. */
export function tick(w: World, e: Economy) {
  e.exhausted = []; e.freed = [];
  dropHomeless(e);
  if (e.week % 4 === 0) { updateExpansion(w, e, borderRadius); updateControl(w, e); e.contacts = contactsOf(w, e); stepRivers(w, e); updateAccess(w, e); updateNodes(w, e); updateComplexity(w, e); stepDiplomacy(e); e.freed = stepSubjects(e); expireProposals(e); }
  if (e.week % 52 === 26) stepClaims(w, e);
  if (e.week % 52 === 0) stepCulture(w, e).forEach((p, ci) => (e.countries[ci].culturePenalty = p));
  const ctrlCity = new Float64Array(e.cities.length), ctrlCountry = new Float64Array(e.countries.length); // soma de pop × controle
  for (const k of e.cities) { const m = k.market; m.supply.fill(0); m.demand.fill(0); m.used.fill(0); m.trade.fill(0); m.pop = 0; (m.self ??= new Float64Array(NG)).fill(0); }
  releaseStock(e); // estoque volta à venda (markets.ts)
  for (const c of e.countries) { c.upkeep = 0; c.pop = 0; c.subsistence = 0; c.subSold = 0; c.sub = { capacity: 0, dependants: 0, gross: 0, self: 0, surplus: 0, deficit: 0 }; c.pops.count.fill(0); c.adminWeek = 0; c.cpWeek = 0; resetBook(c); }

  for (const i of e.owned) {
    const k = e.market[i];
    if (!k) { // território sem cidade: a gente conta no país (vive da terra, fora do mercado e do imposto)
      if (!isLand(w.terrain[i])) continue;
      const c = e.countries[w.owner[i] - 1];
      c.pop += w.pop[i]; ctrlCountry[w.owner[i] - 1] += w.pop[i] * e.control[i];
      if (w.pop[i] > 0) addSub(c.sub!, subsistAt(w, e, i, c, POP_DEMAND[FOOD[0]], jobsAt(w, e, i), BUILDINGS, econ(c, "foodLoss") / 4));
      continue;
    }
    const city = e.cities[k - 1], c = e.countries[w.owner[i] - 1];
    const sub = subsistAt(w, e, i, c, POP_DEMAND[FOOD[0]], jobsAt(w, e, i), BUILDINGS, econ(c, "foodLoss") / 4);
    if (!e.urban[i] && w.pop[i] > 1) { // cidades atraem a população em volta, enquanto houver lugar; terra apertada empurra mais gente
      const to = city.urban[(e.week + i) % city.urban.length];
      const moved = Math.min(w.pop[i] * RULES.migrationWeek * tvMul(c.research, "socialMobility") * (1 + 2 * Math.max(0, sub.pressure - 1)), Math.max(0, popCap(w, e, to) - w.pop[to]));
      w.pop[i] -= moved; w.pop[to] += moved;
    }
    city.market.pop += w.pop[i]; ctrlCity[k - 1] += w.pop[i] * e.control[i];
    c.pop += w.pop[i]; ctrlCountry[w.owner[i] - 1] += w.pop[i] * e.control[i];
    if (e.occupier[i]) continue; // ocupado: a população continua, mas não produz para o dono
    // subsistência (subsistence.ts): quem não trabalha nas construções vive da terra; a família come primeiro, parte do excedente vai ao mercado
    addSub(c.sub!, sub);
    const m = city.market, need = POP_DEMAND[FOOD[0]];
    FOOD.forEach((f, n) => {
      const got = sub.perGood[n], eat = Math.min(got, sub.dependants * need);
      m.supply[f] += eat + (got - eat) * SUBSIST.sell; m.self![f] += eat; c.subsistence += eat * BASE_PRICE[f] * m.price[f]; c.subSold! += (got - eat) * SUBSIST.sell * BASE_PRICE[f] * m.price[f];
    });
    if (sub.extra) { const x = g(sub.extra[0]); m.supply[x] += sub.extra[1] * SUBSIST.sell; c.subSold! += sub.extra[1] * SUBSIST.sell * BASE_PRICE[x] * m.price[x]; }
  }

  // throughput[cidade][b] = soma de nível × ocupação das indústrias b no mercado da cidade;
  // outMul = o mesmo × (1 + bônus dos métodos); mIn = insumos extras dos métodos. `runs` guarda o que cada edifício fez (firms.ts)
  const throughput = e.cities.map(() => new Float64Array(NB)), outMul = e.cities.map(() => new Float64Array(NB));
  const mIn = e.cities.map(() => new Map<number, Map<number, number>>()); // cidade → indústria → bem → qtd
  const runs: FirmRun[] = [], pending: FirmRun[] = []; // pending: extratoras com bônus de método esperando insumo
  for (const i of e.producers) {
    const k = e.market[i];
    if (!k || e.occupier[i]) continue;
    const m = e.cities[k - 1].market, c = e.countries[w.owner[i] - 1], known = c.research.known, org = lawOf(c.politics, "Economia").defaultOrg;
    let mult = 1, required = 0, mined = 0; // mined: produção do 1º recurso (gasta a jazida)
    const out = new Map<number, number>(); // produto → produção base
    const here: FirmRun[] = [];
    for (let b = 0; b < NB; b++) {
      const lv = e.levels[b][i];
      if (!lv) continue;
      const def = BUILDINGS[b], key = methodKey(i, b), fx = combine(activeMethods(e, key, def.name, known, org));
      const farm = BUILDING_KIND[def.name] === "farm", r0 = c.research;
      const crew = (farm ? tvCut(r0, "mechanization") : def.industry ? tvCut(r0, "automation") : 1) / tvMul(r0, "laborProductivity"); // tecnologias: menos gente para operar
      const run: FirmRun = { key, hex: i, b, city: k - 1, country: w.owner[i], lv, workers: lv * def.workers * fx.workers * crew, outs: [], ins: [], fx, q: 0 };
      here.push(run); runs.push(run);
      required += run.workers;
      if (def.industry || def.depot) continue; // depósito não produz
      if (def.boosts === undefined) {
        const g = outputOf(w, b, i), q = lv * RULES.outputPerLevel * (1 + c.bonus[b]) * (LIVESTOCK.has(def.name) ? tvMul(r0, "livestock") : farm ? tvMul(r0, "agriculture") : tvMul(r0, "extraction")) * (g !== w.resource[i] ? tvMul(r0, "resourceDiscovery") : 1);
        out.set(g, (out.get(g) ?? 0) + q); run.q = q; run.outs.push([g, q]);
        if (g === w.resource[i]) mined += q;
      } else mult += lv * def.mult!;
    }
    const staffing = required ? Math.min(1, (w.pop[i] * RULES.hexLaborShare * tvMul(c.research, "productionCapacity")) / required) : 0; // hex vazio não opera tudo
    const penalty = ((e.cities[k - 1].bombed ?? -1) >= e.week ? 1 - (e.cities[k - 1].bombHit ?? AIRW.bombing) : 1) * (c.bankruptWeeks > 0 ? RULES.bankruptPenalty : 1) * (1 - RULES.radicalPenalty * c.radicals * tvCut(c.research, "lawEnforcement")) * (0.5 + 0.5 * (c.upkeepPaid ?? 1)); // sem manutenção paga, produz menos
    const natural = (1 + incFx(e, k - 1, here.some((r) => BUILDING_KIND[BUILDINGS[r.b].name] === "farm") ? "farm" : "extract")) * (e.urban[i] ? RULES.urbanExtract : 1) * (1 - CONTROL.market + CONTROL.market * e.control[i]); // incentivos de agricultura/extração/isenção; pouco controle: parte some no caminho
    const f = mult * staffing * penalty * natural;
    for (const [gi, q] of out) m.supply[gi] += q * f;
    for (const r of here) {
      r.workers *= staffing; r.outs = r.outs.map(([gi, q]) => [gi, q * f]);
      c.upkeep += r.lv * RULES.upkeepPerLevel * r.fx.upkeep * (1 - privateShareOf(e, r.key, r.lv)); // parte privada paga a própria manutenção (firms.ts)
      const def = BUILDINGS[r.b];
      if (def.industry || def.boosts !== undefined) continue;
      // bônus dos métodos e subprodutos: só saem se os insumos extras chegarem (depois do comércio)
      r.bonus = r.outs.map(([gi, q]) => [gi, q * r.fx.out] as [number, number]).filter(([, q]) => q > 0);
      for (const [gn, q] of r.fx.extra) r.bonus.push([g(gn), r.lv * q * f]);
      r.need = [...r.fx.inputs].map(([gn, q]) => [g(gn), r.lv * q * staffing] as [number, number]);
      if (r.bonus.length) pending.push(r);
    }
    if (mined && w.reserve[i] !== Infinity) { // jazida: cada semana de extração gasta a reserva
      w.reserve[i] -= (mined / RULES.outputPerLevel) * staffing * tvCut(c.research, "resourceDepletion");
      if (w.reserve[i] <= 0) {
        for (let b = 0; b < NB; b++) if (!BUILDINGS[b].industry && outputOf(w, b, i) === w.resource[i]) e.levels[b][i] = 0; // a mina fecha (a lavoura de cima continua)
        exhaust(w, i); e.exhausted.push(i);
      }
    }
    for (const r of here) for (const [t, share] of JOBS[c.research.era][r.b]) c.pops.count[t] += r.workers * share; // quem trabalha aqui, por tipo de POP
    for (const r of here) if (BUILDINGS[r.b].industry) {
      const thr = r.lv * staffing * penalty * (1 + c.bonus[r.b]) * RULES.urbanIndustry * warMult(e, r.country, r.b) * econ(c, "industry"); // economia de guerra; produtividade da era
      r.q = thr; throughput[k - 1][r.b] += thr; outMul[k - 1][r.b] += thr * (1 + r.fx.out);
      const mm = mIn[k - 1].get(r.b) ?? new Map<number, number>();
      for (const [gn, q] of r.fx.inputs) mm.set(g(gn), (mm.get(g(gn)) ?? 0) + q * thr);
      mIn[k - 1].set(r.b, mm);
    }
  }

  // o que cada mercado quer: consumo da população + insumos das indústrias a plena carga (+ extras dos métodos)
  e.cities.forEach((city, k) => {
    const m = city.market;
    for (let gi = 1; gi < NG; gi++) m.need[gi] = m.pop * POP_DEMAND[gi];
    for (const b of INDUSTRIES) {
      for (const [gi, q] of industryInputs(e, b, city)) m.need[gi] += q * throughput[k][b];
      for (const [gi, q] of mIn[k].get(b) ?? []) m.need[gi] += q;
    }
  });
  for (const r of pending) for (const [gi, q] of r.need!) e.cities[r.city].market.need[gi] += q;
  trade(e, (m, gi) => m.need[gi]); // matéria-prima vai para onde falta, antes de virar produto

  for (const r of pending) { // extratoras: insumos dos métodos → bônus de produção na mesma proporção
    const m = e.cities[r.city].market;
    let eff = 1;
    for (const [gi, q] of r.need!) { m.demand[gi] += q; if (q > 0) eff = Math.min(eff, Math.max(0, m.supply[gi] - m.used[gi]) / q); }
    for (const [gi, q] of r.need!) { m.used[gi] += q * eff; r.ins.push([gi, q * eff]); }
    for (const [gi, q] of r.bonus!) { m.supply[gi] += q * eff; r.outs.push([gi, q * eff]); }
  }

  const industryEff = e.cities.map(() => new Float64Array(NB));
  e.cities.forEach((city, k) => {
    const m = city.market;
    for (const b of INDUSTRIES) { // na ordem de BUILDINGS: o bronze feito aqui já serve ao armeiro
      const thr = throughput[k][b];
      if (!thr) continue;
      const outputs = convertedOutputs(e, city.country, b) ?? BUILDINGS[b].industry!.outputs, inputs: [number, number][] = industryInputs(e, b, city).map(([gi, q]) => [gi, q * thr * inputCut(e.countries[city.country - 1].research, gi)]);
      for (const [gi, q] of mIn[k].get(b) ?? []) inputs.push([gi, q]);
      let eff = 1;
      for (const [gi, q] of inputs) { m.demand[gi] += q; if (q > 0) eff = Math.min(eff, Math.max(0, m.supply[gi] - m.used[gi]) / q); }
      for (const [gi, q] of inputs) m.used[gi] += q * eff;
      const om = outMul[k][b] * (1 + incFx(e, k, "industry") + (e.countries[city.country - 1].incSkill ?? 0)); // produção com o bônus dos métodos, incentivo e qualificação
      for (const [go, q] of outputs) m.supply[go] += q * om * eff;
      industryEff[k][b] = eff;
      const adm = BUILDINGS[b].industry!.admin;
      if (adm) { const c = e.countries[city.country - 1]; c.adminWeek = (c.adminWeek ?? 0) + adm * om * eff * econ(c, "admin"); }
      const nav = BUILDINGS[b].industry!.naval;
      if (nav) city.navalWeek = (city.navalWeek ?? 0) + nav * om * eff * tvMul(e.countries[city.country - 1].research, "productionSpeed"); // naval.ts
      if (b === SECTOR) { const c = e.countries[city.country - 1]; c.cpWeek = (c.cpWeek ?? 0) + CONSTRUCTION_METHODS[sectorMethod(e, city.country)].cp * om * eff; }
    }
  });
  for (const r of runs) if (BUILDINGS[r.b].industry) { // conta de cada indústria: a parte dela no que a cidade fez
    const eff = industryEff[r.city][r.b], city = e.cities[r.city], tot = throughput[r.city][r.b], mm = mIn[r.city].get(r.b);
    for (const [go, q] of convertedOutputs(e, city.country, r.b) ?? BUILDINGS[r.b].industry!.outputs) r.outs.push([go, q * r.q * (1 + r.fx.out) * eff]);
    for (const [gi, q] of industryInputs(e, r.b, city)) r.ins.push([gi, q * r.q * eff]);
    if (mm && tot) for (const [gi, q] of mm) r.ins.push([gi, (q * r.q * eff) / tot]); // extras da cidade divididos pelo peso de cada uma
  }
  trade(e, (m, gi) => m.pop * POP_DEMAND[gi]); // produtos prontos circulam
  foreignTrade(w, e);

  const ARMS = g("Armas"); // exércitos compram armas no mercado da capital
  for (const d of e.divisions) if (d.kind === "army") { const m = e.cities.find((k) => k.country === d.country)?.market; if (!m) continue; m.demand[ARMS] += ARMS_PER_DIVISION * tvCut(e.countries[d.country - 1].research, "armyEquipment"); for (const [gi, q] of demandOf(e, d)) m.demand[gi] += q; } // armas e suprimentos do exército (logistics.ts)
  const FUEL = g("Combustível");
  for (const d of e.divisions) if (d.kind === "air") { const m = e.cities.find((k) => k.country === d.country)?.market; if (m) m.demand[FUEL] += AIRW.fuel * tvCut(e.countries[d.country - 1].research, "fuelEfficiency"); } // aviões queimam combustível

  e.cities.forEach((city) => {
    const m = city.market;
    for (let gi = 1; gi < NG; gi++) {
      m.demand[gi] += m.pop * POP_DEMAND[gi];
      m.price[gi] = priceFactor(m.supply[gi], m.demand[gi]);
    }
  });
  storeSurplus(e); // encalhe vai para o estoque (markets.ts)

  stepWarEconomy(e, (k) => [...e.wars].some((key) => key.split("-").includes(String(k)))); // preço tabelado na guerra total; custo político
  for (const c of e.countries) c.tributeWeek = 0;
  e.countries.forEach((c, ci) => {
    let gdp = 0, taxed = 0, nominal = 0; // taxed = PIB × imposto de cada cidade (na Federação, o do estado dela)
    e.cities.forEach((city, k) => {
      if (city.country !== ci + 1) return;
      const m = city.market;
      let g = 0;
      for (let gi = 1; gi < NG; gi++) g += (m.supply[gi] - (m.released?.[gi] ?? 0) - (m.self?.[gi] ?? 0)) * BASE_PRICE[gi] * m.price[gi]; // estoque que volta não é produção nova; o que a família come em casa não é mercado
      const exempt = hasIncentive(e, k, "Isenção fiscal") ? 0 : 1;
      gdp += g; nominal += g * cityTax(e, k); taxed += g * cityTax(e, k) * exempt * (1 + incFx(e, k, "tax")) * (m.pop ? Math.min(1, ctrlCity[k] / m.pop + (1 - ctrlCity[k] / m.pop) * tv(e.countries[city.country - 1].research, "censusAccuracy")) : 1); // só arrecada onde controla
    });
    c.gdpWeek = gdp;
    c.investWeek = gdp * (lawOf(c.politics, "Economia").invest ?? 0) * econ(c, "privateInvest") * econ(c, "monetization"); // o dinheiro é dos donos, não do tesouro
    c.investPool = (c.investPool ?? 0) + c.investWeek;
    c.tax = gdp ? nominal / gdp : lawOf(c.politics, "Impostos").tax!; // imposto médio
    // governo legítimo arrecada mais; no Centralizado, estados melhoram a administração
    const ruler = rulerOf(e, ci + 1);
    // fração do imposto devido que o Estado consegue cobrar: era, legitimidade, administração, governante, controle e isenções (cobrança em budget.ts)
    c.taxEff = Math.min(1, econ(c, "tax") * (RULES.taxBaseEfficiency + c.politics.legitimacy) * (1 + adminBonus(e, ci + 1)) * (1 + (ruler ? CHAR.admTax * attrMod(skill(ruler, "adm")) : 0)) * (nominal > 0 ? taxed / nominal : 1));
    c.income = c.taxNext ?? 0; // cobrado da renda das classes na semana passada (budget.ts collectTaxes)
    const specificIn = (c.specificTaxWeek ?? 0) + Object.values(c.sectorTaxWeek ?? {}).reduce((s, v) => s + v, 0);
    record(c, "Impostos por classe", c.income - specificIn); record(c, "Tributos específicos", specificIn); record(c, "Tarifas", c.tariffs);
    c.interest = (c.debt * RULES.interestYear) / 52;
    // manutenção em dinheiro: só a parte monetizada (o resto é trabalho e material da comunidade), × o custo relativo da era
    c.upkeep *= econ(c, "upkeep") * econ(c, "monetization");
    c.treasury += c.income + c.tariffs - c.interest;
    const room = Math.max(0, c.treasury) + Math.max(0, debtCap(c) - c.debt); // sem crédito, o que não cabe no tesouro fica sem pagar
    const paid = Math.min(c.upkeep, room);
    record(c, "Manutenção de construções", -paid); record(c, "Juros", -c.interest);
    c.upkeepPaid = c.upkeep > 0 ? paid / c.upkeep : 1; // manutenção atrasada: as construções rendem menos na semana que vem
    c.treasury -= paid;
    if (c.treasury < 0) { c.debt += -c.treasury; c.treasury = 0; }
    else if (c.debt > 0) { const pay = Math.min(c.debt, c.treasury * 0.5); c.debt -= pay; c.treasury -= pay; }
    if (c.bankruptWeeks > 0) c.bankruptWeeks--;
    else if (c.debt > RULES.bankruptDebtToGdp * gdp * 52 && c.debt > 0) {
      c.bankruptWeeks = RULES.bankruptWeeks; // calote: perde metade da dívida, ganha penalidade de produção
      c.debt /= 2;
    }
    if (e.week % 4 === 0) { c.gdpHistory.push(gdp * 52); if (c.gdpHistory.length > 600) c.gdpHistory.shift(); }
    updatePops(e, c, ci + 1);
    c.control = c.pop ? ctrlCountry[ci] / c.pop : 1;
    const cap = c.pop * c.control * Math.max(0.05, RULES.manpowerShare + techSum(c.research, "manpower") + lawFx(c.politics, "manpower", c.control) + incCountryFx(e, ci + 1, "manpower")) - c.pops.count[P["Soldados"]];
    c.manpower = Math.min(cap, c.manpower + cap * RULES.manpowerRegen * tvMul(c.research, "armyMobilization"));
    updatePolitics(c.politics, c.pops, c.research.era);
    { const lv: Record<string, number> = {}; for (const cat of Object.keys(LAWS)) for (const [k, v] of Object.entries(lawOf(c.politics, cat).vars ?? {})) lv[k] = (lv[k] ?? 0) + v!;
      c.mods = (c.mods ?? []).filter((m) => m.until > e.week); // efeitos de eventos com prazo
      for (const m of c.mods) for (const [k, v] of Object.entries(m.vars)) lv[k] = (lv[k] ?? 0) + v!;
      for (const [k, v] of Object.entries(incCountryVars(e, ci + 1))) lv[k] = (lv[k] ?? 0) + v;
      for (const k of Object.keys(lv)) lv[k] = Math.round(lv[k] * 1e4) / 1e4; // arredonda: não troca o objeto (e o cache) por ruído
      const key = JSON.stringify(lv); if (key !== JSON.stringify(c.research.extra ?? {})) c.research.extra = lv; } // leis, incentivos e eventos usam as mesmas variáveis das tecnologias
    c.radicals = updateLoyalty(c.pops, c.politics.legitimacy, techSum(c.research, "unrest") + lawFx(c.politics, "unrest", c.control) + (c.culturePenalty ?? 0) * (1 - (c.incCulture ?? 0)) * tvCut(c.research, "socialCohesion") + incCountryFx(e, ci + 1, "unrest") - tv(c.research, "publicOrder"));
    c.politics.legitimacy = Math.min(1, c.politics.legitimacy + incCountryFx(e, ci + 1, "legitimacy")); // templos, combate à corrupção // + leis + minorias não aceitas
    c.politics.legitimacy = Math.max(0, c.politics.legitimacy - updateStates(e, ci + 1)); // estados insatisfeitos
    c.politics.legitimacy = Math.max(0, Math.min(1, c.politics.legitimacy - RULES.radicalLegitimacy * c.radicals * tvCut(c.research, "judicialEfficiency") + tv(c.research, "legitimacy")));
    const ideas = Math.min(0.3, 0.1 * (e.incentives ?? []).filter((x) => x.kind === "Impor ideias" && e.cities[x.city]?.country === ci + 1).length);
    const law = advanceLaw(c.politics, mulberry32(w.seed * 7 + e.week * 131 + ci), ideas + tv(c.research, "politicalParticipation"), tvMul(c.research, "governanceEfficiency"), tv(c.research, "politicalOrganization"));
    if (law) lawNote(e, ci + 1, law, "aprovada");
    // ERA_RESEARCH[era] / ERA_RESEARCH[0]: cada era pesquisa na escala da tabela de custos
    const litTarget = RULES.literacyTechs.reduce((s, [t, v]) => s + (c.research.known.has(t) ? v : 0), 0.01) + (c.incLiteracy ?? 0) + tv(c.research, "literacy"); // + campanhas de alfabetização (ficam) + tecnologias de ensino
    c.literacy = (c.literacy ?? 0.01) + Math.sign(litTarget - (c.literacy ?? 0.01)) * Math.min(Math.abs(litTarget - (c.literacy ?? 0.01)), RULES.literacyYear * tvMul(c.research, "educationAccess") / 52);
    c.researchWeek = (1 + RULES.literacyResearch * tvMul(c.research, "educationQuality") * c.literacy + lawFx(c.politics, "research", c.control) + incCountryFx(e, ci + 1, "research")) * (RULES.researchBase * tvMul(c.research, "scientificMethod") + Math.sqrt(c.pop / RULES.researchPerPop) + c.pops.count[P["Acadêmicos"]] * POP_RULES.researchPerAcademic * tvMul(c.research, "researchCapacity")) * ERA_RESEARCH[c.research.era] / ERA_RESEARCH[0];
    if (c.research.era === 0) { // comércio puxa a tribo para fora do isolamento, mas não garante
      let partners = 0;
      for (const key of e.pacts) if (key.split("-").includes(String(ci + 1))) partners++;
      c.researchWeek *= Math.min(1, c.drive + 0.15 * partners);
    }
    // difusão: cada vizinho/parceiro que já sabe o que estamos pesquisando dá +DIFFUSION (até o teto)
    if (!c.research.researching) c.research.researching = available(c.research).sort((a, b) => a.cost - b.cost)[0]?.name ?? null;
    const knowers = (e.contacts?.[ci] ?? []).filter((o) => c.research.researching && e.countries[o - 1].research.known.has(c.research.researching)).length;
    c.researchWeek *= (1 + Math.min(RULES.diffusionMax, RULES.diffusion * knowers)) * (knowers ? 1 : tvMul(c.research, "innovation")); // ninguém em volta sabe: inovação própria
    if (e.week % 4 === 0) diffuse(e, ci);
    const learned = researchStep(c.research, c.researchWeek); // principal + paralelas (tech.ts)
    if (learned.length) { updateBonus(c); for (const t of learned) c.infamy += t.infamy ?? 0; }
    c.infamy = Math.max(0, c.infamy - INFAMY.decayWeek);
    if (c.infamy >= INFAMY.pactsBreak) for (const k of [...e.pacts]) if (k.split("-").map(Number).includes(ci + 1)) e.pacts.delete(k); // ninguém quer negócio
  });

  if (e.week % 4 === 0) { migrate(w, e); growPopulation(w, e); growCities(w, e); }

  stepAdmin(e);
  payTribute(e);
  stepFirms(w, e, runs);
  stepConstruction(w, e);
  stepNaval(w, e);
  e.week++;
}

export function dateLabel(week: number) {
  const year = START_YEAR + Math.floor(week / 52), w = (week % 52) + 1;
  return `${year < 0 ? `${-year} a.C.` : `${year + 1} d.C.`} · semana ${w}`; // não existe ano 0
}

