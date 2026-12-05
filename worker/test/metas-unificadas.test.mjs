// Meta calorica: um numero so, igual na anamnese e no app, sem subir com o
// exercicio do dia (decisao do Dr. Bruno em 04/12/2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'index.html'), 'utf8');
const pega = (ini, fim) => { const a = html.indexOf(ini); assert.ok(a > 0, ini); return html.slice(a, html.indexOf(fim, a)); };

const OBJETIVOS = { emagrecer: { calMult: 0.80 }, manter: { calMult: 1.00 }, reconstruir: { calMult: 1.15 } };
const metaCaloricaDe = new Function('OBJETIVOS', pega('function metaCaloricaDe', '\nfunction calcMetrics(') + '; return metaCaloricaDe;')(OBJETIVOS);

test('emagrecer = 80% do gasto, com piso por sexo', () => {
  assert.equal(metaCaloricaDe(1836, 'F', 'emagrecer').meta, 1469);
  assert.equal(metaCaloricaDe(1400, 'F', 'emagrecer').meta, 1200);
  assert.equal(metaCaloricaDe(1400, 'F', 'emagrecer').pisoAplicado, true);
  assert.equal(metaCaloricaDe(1700, 'M', 'emagrecer').meta, 1500);
  assert.equal(metaCaloricaDe(2000, 'F', 'manter').meta, 2000);
});

test('a meta do app nao soma o exercicio do dia', () => {
  const corpo = pega('function calcMetrics(){', '\nfunction ultimoPeso');
  assert.match(corpo, /metaCaloricaDe\(tdee, S\.profile\.sex, objKey\)/);
  assert.doesNotMatch(corpo, /getDinamico \* calMult/);
});

test('a anamnese usa a mesma conta (nada de GET - 500)', () => {
  const corpo = pega('function calcMetricsAna(){', '\nfunction anaProgresso');
  assert.match(corpo, /metaCaloricaDe\(tdee,sex,_objAna\)\.meta/);
  assert.doesNotMatch(corpo, /tdee-500/);
});

test('saldo do dia usa o mesmo gasto para hoje e para o passado', () => {
  const corpo = pega('function saldoDoDia', 'function classificarComposicao');
  assert.match(corpo, /var gasto = Math\.round\(M\.tdee \+ exercExtra\)/);
  assert.doesNotMatch(corpo, /gasto = Math\.round\(M\.meta\)/);
});

test('alarme de catabolismo espera 21h ou dia completo, e 3 dias na semana', () => {
  assert.match(html, /var janelaEspera = horaLocal < 21 && kcalPct < 70;/);
  assert.match(html, /diasCompletosSem < 3/);
});

test('agua: sedentario nao ganha 200 ml escondidos; a conta fecha com o texto', () => {
  const f = new Function('var WBX={Sedentário:0,Leve:200,Moderada:400,Alta:700};' + pega('function aguaAjusteAtividade', '\n') + '; return aguaAjusteAtividade;')();
  assert.equal(f('Sedentário'), 0);
  assert.equal(f('Leve'), 200);
  assert.equal(f('Alta'), 700);
  assert.equal(f(undefined), 200);
  assert.doesNotMatch(html, /WBX\[[^\]]+\]\|\|200/);
});
