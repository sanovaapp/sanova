// Uma data de inicio e uma conta de semana para o app inteiro (pedido do Bruno, 05/12/2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'index.html'), 'utf8');
const a = html.indexOf('function inicioTratamento(){');
const b = html.indexOf('// Semanas COMPLETAS (base 0)');
assert.ok(a > 0 && b > a);
const monta = (S, hojeIso) => new Function('S', 'hoje', html.slice(a, b) + '; return { inicioTratamento, semanaTratamentoEm };')(S, () => hojeIso);

test('inicio: Perfil vence, depois medicacao, depois a primeira dose', () => {
  assert.equal(monta({ profile: { startDate: '2026-11-01' }, caneta: { inicio: '2026-11-20' } }, '2026-12-05').inicioTratamento(), '2026-11-01');
  assert.equal(monta({ profile: {}, caneta: { inicio: '2026-11-20' } }, '2026-12-05').inicioTratamento(), '2026-11-20');
  assert.equal(monta({ profile: {}, caneta: {}, applications: [{ date: '2026-12-03' }, { date: '2026-11-26' }] }, '2026-12-05').inicioTratamento(), '2026-11-26');
  assert.equal(monta({ profile: {}, caneta: {} }, '2026-12-05').inicioTratamento(), null);
});

test('semana 1 no primeiro dia, vira no 8o dia', () => {
  const S = { profile: { startDate: '2026-12-01' }, caneta: {} };
  assert.equal(monta(S, '2026-12-01').semanaTratamentoEm(), 1);
  assert.equal(monta(S, '2026-12-07').semanaTratamentoEm(), 1);
  assert.equal(monta(S, '2026-12-08').semanaTratamentoEm(), 2);
  assert.equal(monta(S, '2026-12-05').semanaTratamentoEm('2026-12-20'), 3);
});

test('nenhuma tela faz a propria conta de semana', () => {
  assert.doesNotMatch(html, /semanasTrat=Math\.max\(1,Math\.ceil\(diffMs/);
  assert.doesNotMatch(html, /Math\.floor\(\(seg - inicio\)/);
  assert.match(html, /function calcSemanas\(\)\{var n=semanaTratamentoEm\(null\)/);
});

test('proxima dose conta dias de calendario', () => {
  assert.doesNotMatch(html, /var diff=Math\.ceil\(\(pr\.getTime\(\)-agoraBR\(\)\.getTime\(\)\)/);
  assert.doesNotMatch(html, /\?'amanhã':'em 7 dias'\)\+'<\/div>'/);
});

test('PDF: adesao sobre dias de uso, macros da refeicao, sem sinais fora do alfabeto do PDF', () => {
  assert.match(html, /totalCarbo:Math\.round/);
  assert.match(html, /r\.totalCarbo \|\| r\.carbo/);
  assert.match(html, /if\(_dias >= 1 && _dias < totalDias\) totalDias = _dias;/);
  assert.doesNotMatch(html, /doc\.text\('[^']*[≥−]/);
});

test('exercicio: duracao informada e gasto proporcional; forca separada de aerobico', () => {
  assert.match(html, /function pedirDuracaoExerc\(op, cb\)/);
  assert.doesNotMatch(html, /calcDeficitExerc\(op\.v, 60\)/);
  assert.match(html, /function treinosDaSemana\(\)/);
  assert.match(html, /var treinos=treinosDaSemana\(\)\.forca/);
  assert.doesNotMatch(html, /registrado!'/);
});

test('proteina: uma faixa so e o mesmo texto do Perfil', () => {
  assert.doesNotMatch(html, /id="kPIdeal"/);
  assert.match(html, /'a partir de ' \+ _pMinObj\.toFixed\(1\)\.replace\('\.', ','\) \+ ' g\/kg de massa magra'/);
});

test('dose e peso saem com virgula decimal', () => {
  assert.doesNotMatch(html, /S\.caneta\.dose\s*\+\s*' mg'/);
  assert.doesNotMatch(html, /\brd\([^;\n]{1,40},\s*1\)\s*\+\s*' kg/);
});

test('saudacao unica e dias ate a dose iguais em todas as telas', () => {
  assert.equal((html.match(/'Bom dia':h<18\?'Boa tarde'/g) || []).length, 1);
  assert.doesNotMatch(html, /Bom tarde/);
  assert.doesNotMatch(html, /Math\.ceil\(\(proxDt-now\)\/86400000\)/);
});
