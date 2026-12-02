// Dado local so pode ser adotado por quem e comprovadamente o dono.
// Regressao de 01/12/2026: conta nova herdava (e enviava pra nuvem) os
// registros de outra pessoa que tinham ficado no aparelho.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = readFileSync(join(raiz, 'index.html'), 'utf8');
const ini = html.indexOf('async function aoLogar');
const fim = html.indexOf('async function sincronizarAgora');
const aoLogar = html.slice(ini, fim);

test('aoLogar exige que o dado local seja desta conta', () => {
  assert.ok(ini > 0 && fim > ini);
  assert.match(aoLogar, /localEhMeu = !!\(localOwnedBy && localOwnedBy === user\.id\)/);
  assert.match(aoLogar, /if\(!localEhMeu\)\{/);
});

test('nao existe mais o caminho "tem local e nao tem nuvem: sobe"', () => {
  assert.doesNotMatch(aoLogar, /temLocal && !temNuvem/);
});

test('sair da conta limpa o aparelho so depois de a nuvem confirmar', () => {
  const a = html.indexOf('window.sanovaLogout = async');
  const sair = html.slice(a, a + 1500);
  assert.match(sair, /subiu = await sincronizarAgora\(\)/);
  assert.match(sair, /if\(subiu &&/);
  assert.match(sair, /removeItem\(K\)/);
});
