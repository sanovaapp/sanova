// O profissional nunca recebe o e-mail do paciente (promessa da politica).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { rotuloPaciente } from '../src/pro.js';

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'pro.js'), 'utf8');

test('rotulo usa o nome do perfil quando existe', () => {
  assert.equal(rotuloPaciente('  Ana  ', 'abcd1234-0000'), 'Ana');
});
test('sem nome, rotulo neutro com trecho do id, nunca e-mail', () => {
  assert.equal(rotuloPaciente(null, 'abcd1234-0000'), 'Paciente sem nome (ABCD)');
  assert.equal(rotuloPaciente('', null), 'Paciente sem nome');
});
test('nenhuma resposta ao profissional usa e-mail como nome nem devolve o campo email', () => {
  assert.doesNotMatch(src, /nome:\s*[^,\n]*\bemail\b/);
  const ini = src.indexOf('export async function handleSpectatorState');
  assert.ok(ini > 0);
  const corpo = src.slice(ini, ini + 5000);
  assert.doesNotMatch(corpo, /^\s*email,\s*$/m);
});
