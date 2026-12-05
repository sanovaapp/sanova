// O sintoma do check-in precisa chegar ao resumo, a Jornada e ao PDF.
// Regressao de 05/12/2026: o check-in gravava 'symptom' e os leitores liam
// 'symptoms', que ninguem gravava.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'index.html'), 'utf8');
const a = html.indexOf('var SINTOMA_NOMES');
const b = html.indexOf('// Intensidade escolhida no check-in em andamento');
assert.ok(a > 0 && b > a);
const api = new Function(html.slice(a, b) + '; return { sintomasDoDia, sintomasTexto };')();

test('le o formato antigo (texto) e o novo (lista), ignorando OK', () => {
  assert.deepEqual(api.sintomasDoDia({ symptom: 'nausea,fadiga' }), ['nausea', 'fadiga']);
  assert.deepEqual(api.sintomasDoDia({ symptoms: ['refluxo'] }), ['refluxo']);
  assert.deepEqual(api.sintomasDoDia({ symptom: 'OK' }), []);
  assert.deepEqual(api.sintomasDoDia(null), []);
});

test('texto sai com acento e com a intensidade', () => {
  assert.equal(api.sintomasTexto({ symptoms: ['nausea', 'fadiga'], symptomLevels: { nausea: 'moderada' } }), 'Náusea (moderada), Fadiga');
  assert.equal(api.sintomasTexto({ symptoms: ['outro'], customSymptom: 'Azia' }), 'Azia');
});

test('check-in grava a lista e a intensidade; leitores usam o helper', () => {
  assert.match(html, /symptoms: ciSint\.length \? ciSint\.slice\(\)/);
  assert.match(html, /symptomLevels: ciSint\.length \?/);
  assert.doesNotMatch(html, /dh\.symptoms && dh\.symptoms\.length/);
  assert.doesNotMatch(html, /Array\.isArray\(d\.symptoms\)\)\{\s*d\.symptoms\.forEach/);
});

test('"Como estou?" nao fala de deficit com o dia ainda aberto', () => {
  assert.match(html, /var _diaAberto = new Date\(\)\.getHours\(\) < 21 && kcalPct < 70;/);
  assert.match(html, /var deficit = \(saldo && !_diaAberto\) \? saldo\.deficit : null;/);
});
