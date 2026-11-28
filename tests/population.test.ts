import assert from "node:assert/strict";
import { generateWorld } from "../src/world.ts";
import { createEconomy, jobsAt, BUILDINGS, RULES } from "../src/economy.ts";
import { advanceWeek } from "../src/sim.ts";
import { runAI } from "../src/ai.ts";
import { subsistAt } from "../src/subsistence.ts";

// regressão: no começo do jogo a população não pode desabar (antes: fome permanente em cidades de mineração e polares,
// vagas vazias tirando gente da roça, guarnição em casa morrendo de fome e sendo reposta com gente do povo)
const w = generateWorld(800, 320, 7), e = createEconomy(w);
e.humans = [1];
for (let k = 0; k < 8; k++) advanceWeek(w, e);
const start = e.countries.map((c) => c.pop);
for (let k = 0; k < 52 * 10; k++) { advanceWeek(w, e); if (e.week % 4 === 0) for (let c = 2; c <= e.countries.length; c++) runAI(w, e, c); }
const ratio = e.countries.map((c, i) => c.pop / Math.max(1, start[i]));
assert.ok(e.countries.reduce((s, c) => s + c.pop, 0) > start.reduce((s, v) => s + v, 0), "população total cresce");
e.countries.forEach((c, i) => { if (start[i] >= 500) assert.ok(ratio[i] > 0.7, `país ${i + 1}: ${Math.round(start[i])} → ${Math.round(c.pop)}`); });
assert.ok((e.famine ?? []).filter(Boolean).length <= e.cities.length / 5, "fome não é a regra");
// vaga sem gente não tira ninguém da roça: no máximo a parte da gente do hex que trabalha
for (const i of [...e.producers].slice(0, 200)) assert.ok(jobsAt(w, e, i) <= w.pop[i] * RULES.hexLaborShare * 1.5 + 1e-9);
// abaixo da capacidade, quem vive da terra se sustenta (mesmo em terra pobre)
const poor = [...e.owned].find((i) => w.pop[i] > 5 && !e.urban[i])!;
const c = e.countries[w.owner[poor] - 1], s = subsistAt(w, e, poor, c, 1 / 200, 0, BUILDINGS);
if (s.pressure < 0.5) assert.ok(s.gross >= s.dependants * (1 / 200) * 3 * 0.45, "terra sobrando: come quase tudo da roça (tempo ruim pode cortar até metade)");
console.log(`population ok (${ratio.map((r) => `${Math.round(r * 100)}%`).join(" ")})`);
