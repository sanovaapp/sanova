// O espelho do profissional leva a parte medica e nada alem dela.
import test from 'node:test';
import assert from 'node:assert/strict';
import { estadoParaEspelho } from '../src/pro.js';

test('campos clinicos passam inteiros', () => {
  const s = { profile: { nome: 'Ana', age: 40, weightKg: 80 }, caneta: { farmaco: 'Tirzepatida' }, daily: [{ date: '2026-12-01', symptoms: ['nausea'], notes: 'ok' }], weights: [{ weight: 80 }], applications: [] };
  const r = estadoParaEspelho(s);
  assert.deepEqual(r.daily, s.daily);
  assert.deepEqual(r.caneta, s.caneta);
  assert.equal(r.profile.nome, 'Ana');
});

test('origem de anuncio, carimbos internos, contato e pagamento ficam de fora', () => {
  const s = { ownedBy: 'u1', _meta: { x: 1 }, subscription: { status: 'active' }, profile: { nome: 'Ana', utmFirstTouch: { utm_source: 'ig' }, email: 'a@b.c', telefone: '27', cpf: '1' } };
  const r = estadoParaEspelho(s);
  assert.equal(r.ownedBy, undefined);
  assert.equal(r._meta, undefined);
  assert.equal(r.subscription, undefined);
  assert.deepEqual(Object.keys(r.profile), ['nome']);
});

test('nao altera o estado original e tolera vazio', () => {
  const s = { ownedBy: 'u1', profile: { email: 'a@b.c', nome: 'Ana' } };
  estadoParaEspelho(s);
  assert.equal(s.ownedBy, 'u1');
  assert.equal(s.profile.email, 'a@b.c');
  assert.equal(estadoParaEspelho(null), null);
});
