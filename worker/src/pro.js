/**
 * Sanova API — Painel Profissional (Fase 1)
 *
 * 6 rotas, todas via JWT Supabase:
 *   POST /api/pro-register         — cria pro (qualquer user logado)
 *   GET  /api/pro-me               — cadastro do pro logado          requirePro
 *   GET  /api/pro-patients         — lista resumida de vinculados    requirePro
 *   GET  /api/pro-patient?link_id  — detalhe de 1 paciente          requirePro
 *   POST /api/link-professional    — paciente vincula via invite     JWT paciente
 *   POST /api/unlink-professional  — paciente revoga                 JWT paciente
 *
 * Resumo importante de seguranca:
 *   · Resposta de pro-patients/patient NUNCA vaza app_state bruto.
 *     So resumos pre-computados pelo Worker.
 *   · pro-patient valida que o link pertence ao pro logado E esta active.
 *   · Escrita em professionals/patient_links/storage so via service_role
 *     daqui — nao depender de RLS pra autorizacao final.
 */

import { jsonResponse, isOriginAllowed, corsHeaders } from './http.js';
import { CRITERIOS_PM, calcEstadoProtecaoMuscular, gerarInviteCode } from './clinical.js';

const SUPABASE_URL = 'https://yjycpcydqfuvojfzwfvy.supabase.co';

function svcHeaders(env) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY ausente');
  return {
    'apikey': key,
    'Authorization': 'Bearer ' + key,
    'Content-Type': 'application/json',
    'Prefer': 'return=representation',
  };
}

/**
 * Valida JWT do usuario (paciente OU pro) e retorna {id, email} ou null.
 */
async function verifyJwt(request, env) {
  const authz = request.headers.get('Authorization') || '';
  const m = authz.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const resp = await fetch(SUPABASE_URL + '/auth/v1/user', {
    headers: {
      'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
      'Authorization': 'Bearer ' + m[1].trim(),
    },
  });
  if (!resp.ok) return null;
  const u = await resp.json().catch(() => null);
  return u && u.id ? u : null;
}

// v3.10.57 (fix LGPD): reusa verifyJwt em alerts.js e no delete-my-account
export { verifyJwt };

// v3.10.55 (Fase 2 alertas): reusa svcHeaders + SUPABASE_URL + requirePro em alerts.js
export { SUPABASE_URL };
export function svcHeadersFor(env){ return svcHeaders(env); }

/**
 * Middleware: usuario logado E linha em public.professionals.
 * Retorna { user, pro } ou Response com 401/403.
 */
export
async function requirePro(request, env, origin) {
  const user = await verifyJwt(request, env);
  if (!user) {
    return { error: jsonResponse({ ok: false, error: 'auth_required' }, 401, origin, env) };
  }
  const proResp = await fetch(
    SUPABASE_URL + '/rest/v1/professionals?user_id=eq.' + encodeURIComponent(user.id) + '&select=*',
    { headers: svcHeaders(env) }
  );
  const arr = await proResp.json().catch(() => []);
  if (!Array.isArray(arr) || arr.length === 0) {
    return { error: jsonResponse({ ok: false, error: 'not_a_professional' }, 403, origin, env) };
  }
  return { user, pro: arr[0] };
}

// ─── Pacientes de demonstracao (v1.35.0) ────────────────────────────
// Profissional recem-cadastrado nao tem paciente vinculado: o painel nasceria
// vazio e ele nao veria o produto. Enquanto nao tiver nenhum vinculo proprio,
// o painel mostra os pacientes FICTICIOS da conta de demonstracao.
//
// Trava dupla, porque aqui um erro vazaria dado real pra todo profissional:
//   1. o vinculo tem que ser do profissional de demonstracao (codigo SAN-DEMO);
//   2. o paciente tem que ser uma das contas ficticias da lista abaixo.
// Um paciente real que por engano se vincule ao SAN-DEMO NAO passa na 2.
const DEMO_PRO_INVITE = 'SAN-DEMO';
const DEMO_PACIENTES = ['demo@sanova.app', 'joao.demo@sanova.app', 'carla.demo@sanova.app'];
// v1.37.1: o profissional nunca recebe o e-mail do paciente (a politica de
// privacidade promete isso). Paciente sem nome no perfil ganha rotulo neutro.
export function rotuloPaciente(nome, patientUserId) {
  const n = typeof nome === 'string' ? nome.trim() : '';
  if (n) return n;
  const curto = typeof patientUserId === 'string' ? patientUserId.slice(0, 4).toUpperCase() : '';
  return curto ? 'Paciente sem nome (' + curto + ')' : 'Paciente sem nome';
}

// v1.37.2: o profissional ve tudo da PARTE MEDICA do paciente (decisao do Bruno,
// 04/12/2026) e nada alem dela. O estado sai do banco inteiro; aqui caem os campos
// que nao sao clinicos: origem de anuncio, carimbos internos, contato, pagamento.
// Campo novo de natureza nao clinica deve entrar nestas listas.
const ESPELHO_FORA_RAIZ = /^(_meta|ownedBy|termo|consent|push|notif|device|token|auth|subscription|assinatura|pagamento|payment|billing|cupom|utm|email|cpf|telefone|phone)/i;
const ESPELHO_FORA_PERFIL = /(utm|email|cpf|telefone|phone|token|cartao|card|pagamento|payment|endereco|address)/i;
export function estadoParaEspelho(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state || null;
  const limpo = {};
  for (const k of Object.keys(state)) {
    if (ESPELHO_FORA_RAIZ.test(k)) continue;
    limpo[k] = state[k];
  }
  if (limpo.profile && typeof limpo.profile === 'object' && !Array.isArray(limpo.profile)) {
    const perfil = {};
    for (const k of Object.keys(limpo.profile)) {
      if (ESPELHO_FORA_PERFIL.test(k)) continue;
      perfil[k] = limpo.profile[k];
    }
    limpo.profile = perfil;
  }
  return limpo;
}

export function ehPacienteDemo(email) {
  return typeof email === 'string' && DEMO_PACIENTES.includes(email.trim().toLowerCase());
}
async function _demoProId(env) {
  const r = await fetch(
    SUPABASE_URL + '/rest/v1/professionals?invite_code=eq.' + DEMO_PRO_INVITE + '&select=id',
    { headers: svcHeaders(env) }
  );
  const arr = await r.json().catch(() => []);
  return (Array.isArray(arr) && arr[0] && arr[0].id) || null;
}
async function _linksDemo(env) {
  const id = await _demoProId(env);
  if (!id) return [];
  const r = await fetch(
    SUPABASE_URL + '/rest/v1/patient_links?professional_id=eq.' + encodeURIComponent(id) + '&status=eq.active&select=*',
    { headers: svcHeaders(env) }
  );
  const arr = await r.json().catch(() => []);
  return Array.isArray(arr) ? arr : [];
}

/**
 * v1.35.0: limpa o registro de origem (qual anuncio trouxe o profissional).
 * So aceita as chaves conhecidas, texto curto e sem caractere estranho.
 */
export function limpaOrigem(o) {
  if (!o || typeof o !== 'object') return null;
  const out = {};
  for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'chegada', 'cta']) {
    const v = o[k];
    if (typeof v === 'string' && v) {
      const limpo = v.slice(0, 80).replace(/[^\w\-.:+ ]/g, '');
      if (limpo) out[k] = limpo;
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * v1.34.0: estado da licenca profissional a partir da linha de subscriptions.
 * Funcao pura. A licenca vale quando o plano e 'pro' e:
 *   - 'active'   com subscription_ends_at no futuro, ou
 *   - 'trial'    com trial_ends_at no futuro (teste gratis), ou
 *   - 'canceled' com o periodo ja pago / teste ainda correndo (vale ate o fim).
 */
export function licencaDe(sub, agoraMs) {
  const agora = typeof agoraMs === 'number' ? agoraMs : Date.now();
  const fora = { ativa: false, situacao: 'sem_licenca', ate: null, tem_assinatura_mp: false };
  if (!sub || sub.plano !== 'pro') return fora;
  const t = (v) => { const n = v ? new Date(v).getTime() : 0; return isNaN(n) ? 0 : n; };
  const fimAss = t(sub.subscription_ends_at);
  const fimTeste = t(sub.trial_ends_at);
  let fim = 0, situacao = 'expirada';
  if (sub.status === 'active') { fim = fimAss; situacao = 'ativa'; }
  else if (sub.status === 'trial') { fim = fimTeste; situacao = 'teste'; }
  else if (sub.status === 'canceled') { fim = Math.max(fimAss, fimTeste); situacao = 'cancelada'; }
  const ativa = fim > agora;
  return {
    ativa,
    situacao: ativa ? situacao : (sub.status === 'canceled' ? 'cancelada' : 'expirada'),
    ate: fim ? new Date(fim).toISOString() : null,
    tem_assinatura_mp: !!(sub.mp_preapproval_id && !/^(admin-simulated-|demo-)/.test(sub.mp_preapproval_id)),
  };
}

async function carregaLicenca(userId, env) {
  const r = await fetch(
    SUPABASE_URL + '/rest/v1/subscriptions?user_id=eq.' + encodeURIComponent(userId) + '&select=*',
    { headers: svcHeaders(env) }
  );
  const arr = await r.json().catch(() => []);
  return licencaDe(Array.isArray(arr) ? arr[0] : null);
}

/**
 * Middleware: profissional cadastrado E com licenca em dia.
 * Sem licenca responde 402 (pagamento necessario) — o painel mostra a oferta
 * do teste gratis. Dado de paciente nunca sai sem licenca valida.
 */
export async function requireProLicenciado(request, env, origin) {
  const ctx = await requirePro(request, env, origin);
  if (ctx.error) return ctx;
  const licenca = await carregaLicenca(ctx.user.id, env);
  if (!licenca.ativa) {
    return { error: jsonResponse({ ok: false, error: 'licenca_inativa', licenca }, 402, origin, env) };
  }
  return { ...ctx, licenca };
}

// ════════════════════════════════════════════════════════════════════
// POST /api/pro-register
// ════════════════════════════════════════════════════════════════════
export async function handleProRegister(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const user = await verifyJwt(request, env);
  if (!user) return jsonResponse({ ok: false, error: 'auth_required' }, 401, origin, env);

  let body;
  try { body = await request.json(); } catch { body = {}; }
  const nome = (body.nome || '').trim();
  const tipo = (body.tipo || '').trim();
  const registro = (body.registro || '').trim() || null;
  const titulo_exibido = (body.titulo_exibido || '').trim() || null;

  if (!nome || nome.length < 2 || nome.length > 100) {
    return jsonResponse({ ok: false, error: 'nome_invalido' }, 400, origin, env);
  }
  if (!['medico', 'nutricionista', 'outro'].includes(tipo)) {
    return jsonResponse({ ok: false, error: 'tipo_invalido' }, 400, origin, env);
  }

  // Idempotencia: ja existe pro pra esse user?
  const exists = await fetch(
    SUPABASE_URL + '/rest/v1/professionals?user_id=eq.' + encodeURIComponent(user.id) + '&select=*',
    { headers: svcHeaders(env) }
  );
  const existing = await exists.json().catch(() => []);
  if (Array.isArray(existing) && existing.length > 0) {
    return jsonResponse({ ok: true, pro: existing[0], created: false }, 200, origin, env);
  }

  // Gera invite_code unico (até 5 tentativas)
  let invite_code = null;
  for (let i = 0; i < 5; i++) {
    const c = gerarInviteCode();
    const check = await fetch(
      SUPABASE_URL + '/rest/v1/professionals?invite_code=eq.' + encodeURIComponent(c) + '&select=id',
      { headers: svcHeaders(env) }
    );
    const dup = await check.json().catch(() => []);
    if (!Array.isArray(dup) || dup.length === 0) { invite_code = c; break; }
  }
  if (!invite_code) {
    return jsonResponse({ ok: false, error: 'invite_code_collision' }, 500, origin, env);
  }

  const row = { user_id: user.id, nome, tipo, registro, titulo_exibido, invite_code };
  const origem = limpaOrigem(body.origem);
  if (origem) row.origem = origem;
  const insert = await fetch(SUPABASE_URL + '/rest/v1/professionals', {
    method: 'POST',
    headers: svcHeaders(env),
    body: JSON.stringify(row),
  });
  const created = await insert.json().catch(() => null);
  if (!insert.ok) {
    return jsonResponse({ ok: false, error: 'insert_failed', detail: created }, 500, origin, env);
  }
  return jsonResponse(
    { ok: true, pro: Array.isArray(created) ? created[0] : created, created: true },
    200, origin, env
  );
}

// ════════════════════════════════════════════════════════════════════
// GET /api/pro-me
// ════════════════════════════════════════════════════════════════════
export async function handleProMe(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const ctx = await requirePro(request, env, origin);
  if (ctx.error) return ctx.error;
  // v1.34.0: devolve tambem a licenca, pro painel decidir entre abrir e
  // mostrar a oferta do teste gratis. Esta rota NAO traz dado de paciente.
  const licenca = await carregaLicenca(ctx.user.id, env);
  return jsonResponse({ ok: true, pro: ctx.pro, licenca }, 200, origin, env);
}

// ════════════════════════════════════════════════════════════════════
// Helper: busca app_state + email pra um patient_user_id
// ════════════════════════════════════════════════════════════════════
async function _carregaPaciente(patient_user_id, env) {
  const stateUrl = SUPABASE_URL + '/rest/v1/app_state?user_id=eq.' +
    encodeURIComponent(patient_user_id) + '&select=*';
  const stResp = await fetch(stateUrl, { headers: svcHeaders(env) });
  const stArr = await stResp.json().catch(() => []);
  const state = (Array.isArray(stArr) && stArr[0]) ? stArr[0] : null;
  // O state JSONB vive em campo `state` (schema atual)
  const S = state && state.state ? state.state : null;

  // Email pra fallback de nome (a UI pode escolher)
  let email = null;
  try {
    const u = await fetch(SUPABASE_URL + '/auth/v1/admin/users/' + patient_user_id, {
      headers: svcHeaders(env),
    });
    if (u.ok) {
      const ud = await u.json().catch(() => null);
      email = ud && ud.email ? ud.email : null;
    }
  } catch {}

  return { S, email };
}

/**
 * Computa metricas necessarias pra calcEstadoProtecaoMuscular a partir do
 * estado S do paciente, considerando media de N dias.
 * Retorna { M, kcal, prot, sexo, prot_pct, kcal_pct, peso_delta, dias_sem_registro,
 *           ultima_dose_ha_dias, medicamento, nome }.
 */
function _resumoPaciente(S, dias) {
  const profile = (S && S.profile) || {};
  const sexo = profile.sex || 'F';
  // Snapshot guardado pelo monolito em S.metas. Se ausente (seed antigo
  // ou paciente que nunca recomputou), deriva on the fly do profile.
  const M = (S && S.metas && S.metas.meta) ? S.metas : _metasFromProfile(profile);

  const daily = (S && Array.isArray(S.daily)) ? S.daily : [];
  // Pega ultimos N dias com dado registrado
  const recentes = daily.slice(-dias);
  let kcalSoma = 0, protSoma = 0, n = 0;
  for (const d of recentes) {
    const k = Number(d.kcalConsumed || d.kcal || 0);
    const p = Number(d.protConsumed || d.prot || d.proteina || d.proteinG || 0);
    if (k > 0 || p > 0) { kcalSoma += k; protSoma += p; n++; }
  }
  const kcalMedia = n > 0 ? Math.round(kcalSoma / n) : 0;
  const protMedia = n > 0 ? Math.round(protSoma / n) : 0;

  // Peso: pega ultimo e delta 30d. O monolito usa `weight` (nao `kg`).
  const weights = (S && Array.isArray(S.weights)) ? S.weights : [];
  const w30 = weights.slice(-30);
  let peso_delta_30d = null;
  if (w30.length >= 2) {
    const w0 = Number(w30[0].weight ?? w30[0].kg);
    const wN = Number(w30[w30.length - 1].weight ?? w30[w30.length - 1].kg);
    if (!isNaN(w0) && !isNaN(wN)) {
      peso_delta_30d = Number((wN - w0).toFixed(1));
    }
  }
  const ultimoPeso = weights.length
    ? Number(weights[weights.length - 1].weight ?? weights[weights.length - 1].kg)
    : null;
  const peso_atual = (ultimoPeso != null && !isNaN(ultimoPeso)) ? ultimoPeso : null;

  // Aplicacoes (doses)
  const apps = (S && Array.isArray(S.applications)) ? S.applications : [];
  const ultima = apps.length > 0 ? apps[apps.length - 1] : null;
  let ultima_dose_ha_dias = null;
  if (ultima && ultima.date) {
    const dt = new Date(ultima.date);
    if (!isNaN(dt)) {
      ultima_dose_ha_dias = Math.floor((Date.now() - dt.getTime()) / (1000 * 60 * 60 * 24));
    }
  }

  // Dias sem registro: olha o ultimo daily com kcal ou prot
  let dias_sem_registro = 999;
  for (let i = daily.length - 1; i >= 0; i--) {
    const d = daily[i];
    if (Number(d.kcalConsumed || d.kcal || 0) > 0 ||
        Number(d.protConsumed || d.prot || d.proteinG || 0) > 0) {
      if (d.date) {
        const dt = new Date(d.date);
        if (!isNaN(dt)) {
          dias_sem_registro = Math.floor((Date.now() - dt.getTime()) / (1000 * 60 * 60 * 24));
        }
      }
      break;
    }
  }
  if (daily.length === 0) dias_sem_registro = null;

  return {
    nome: profile.name || profile.nome || null,
    sexo,
    M,
    kcal: kcalMedia,
    prot: protMedia,
    medicamento: (S && S.caneta && S.caneta.farmaco) || null,
    ultima_dose_ha_dias,
    dias_sem_registro,
    peso_atual,
    peso_delta_30d,
    prot_pct: M.pm ? Math.round((protMedia / M.pm) * 100) : 0,
    kcal_pct: M.meta ? Math.round((kcalMedia / M.meta) * 100) : 0,
  };
}

/**
 * Deriva meta de calorias + proteína a partir do profile (Mifflin BMR + fator
 * atividade + coef objetivo; Boer LBM × coef proteína). Usado pra calcular
 * estado de Protecao Muscular quando S.metas nao existe.
 */
function _metasFromProfile(profile) {
  const peso = Number(profile.weightKg || profile.peso || 0);
  const altura = Number(profile.heightCm || profile.altura || 0);
  const idade = Number(profile.age || profile.idade || 35);
  const sexo = profile.sex || 'F';
  if (peso <= 0 || altura <= 0) return {};

  const bmr = sexo === 'M'
    ? 10 * peso + 6.25 * altura - 5 * idade + 5
    : 10 * peso + 6.25 * altura - 5 * idade - 161;

  const atv = (profile.activityLevel || profile.atividade || 'Moderada').toLowerCase();
  const af = atv.startsWith('sed') ? 1.2
    : atv.startsWith('lev') ? 1.375
    : atv.startsWith('mod') ? 1.55
    : atv.startsWith('alt') ? 1.725 : 1.55;
  const tdee = bmr * af;

  const obj = (profile.objetivo || 'emagrecer').toLowerCase();
  const calMult = obj.startsWith('emagrec') ? 0.80
    : obj.startsWith('reconstr') ? 1.15 : 1.00;

  const piso = sexo === 'M' ? 1500 : 1200;
  const meta = Math.max(piso, Math.round(tdee * calMult));

  const lbm = sexo === 'M'
    ? 0.407 * peso + 0.267 * altura - 19.2
    : 0.252 * peso + 0.473 * altura - 48.3;
  const coefProt = obj.startsWith('reconstr') ? 2.0 : 1.8;
  const pm = Math.max(0, Math.round(lbm * coefProt));

  return { meta, pm, lbm: Math.round(lbm * 10) / 10, tdee: Math.round(tdee) };
}

// ════════════════════════════════════════════════════════════════════
// GET /api/pro-patients
// ════════════════════════════════════════════════════════════════════
export async function handleProPatients(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const ctx = await requireProLicenciado(request, env, origin);
  if (ctx.error) return ctx.error;

  // Lista vinculos ativos do pro
  const linksUrl = SUPABASE_URL + '/rest/v1/patient_links' +
    '?professional_id=eq.' + encodeURIComponent(ctx.pro.id) +
    '&status=eq.active&select=*';
  const linksResp = await fetch(linksUrl, { headers: svcHeaders(env) });
  let links = await linksResp.json().catch(() => []);
  if (!Array.isArray(links)) {
    return jsonResponse({ ok: false, error: 'links_query_failed' }, 500, origin, env);
  }
  // v1.35.0: sem nenhum vinculo proprio, mostra os pacientes ficticios.
  let demo = false;
  if (links.length === 0) {
    links = await _linksDemo(env);
    demo = links.length > 0;
  }

  const pacientes = [];
  for (const link of links) {
    const { S, email } = await _carregaPaciente(link.patient_user_id, env);
    if (demo && !ehPacienteDemo(email)) continue;   // trava 2: so conta ficticia
    if (!S) {
      pacientes.push({
        link_id: link.id,
        nome: rotuloPaciente(null, link.patient_user_id),
        estado_pm: 'aguardando',
        inativo: true,
        dias_sem_registro: null,
      });
      continue;
    }
    const r = _resumoPaciente(S, 7);
    const estado = calcEstadoProtecaoMuscular(r.M, r.kcal, r.prot, r.sexo, { periodo: 'semana' });
    pacientes.push({
      link_id: link.id,
      demo: demo || undefined,
      nome: rotuloPaciente(r.nome, link.patient_user_id),
      estado_pm: estado.estado,
      medicamento: r.medicamento,
      ultima_dose_ha_dias: r.ultima_dose_ha_dias,
      dias_sem_registro: r.dias_sem_registro,
      peso_delta_30d: r.peso_delta_30d,
      prot_media_7d_pct: r.prot_pct,
      kcal_media_7d_pct: r.kcal_pct,
      inativo: r.dias_sem_registro !== null && r.dias_sem_registro >= 4,
    });
  }

  // Ordenacao: risco > atencao > aguardando > protegida
  const ordemEstado = { risco: 0, atencao: 1, aguardando: 2, protegida: 3 };
  pacientes.sort((a, b) => {
    const oa = ordemEstado[a.estado_pm] ?? 9;
    const ob = ordemEstado[b.estado_pm] ?? 9;
    if (oa !== ob) return oa - ob;
    return (b.dias_sem_registro || 0) - (a.dias_sem_registro || 0);
  });

  // Agregado pro header ("faixa-resumo")
  const total = pacientes.length;
  const protegidas = pacientes.filter(p => p.estado_pm === 'protegida').length;
  const atencao = pacientes.filter(p => p.estado_pm === 'atencao').length;
  const risco = pacientes.filter(p => p.estado_pm === 'risco').length;
  const aguardando = pacientes.filter(p => p.estado_pm === 'aguardando').length;

  return jsonResponse({
    ok: true,
    pro: { nome: ctx.pro.nome, invite_code: ctx.pro.invite_code },
    resumo: { total, protegidas, atencao, risco, aguardando },
    pacientes,
  }, 200, origin, env);
}

// ════════════════════════════════════════════════════════════════════
// GET /api/pro-patient?link_id=...
// ════════════════════════════════════════════════════════════════════
export async function handleProPatient(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const ctx = await requireProLicenciado(request, env, origin);
  if (ctx.error) return ctx.error;

  const url = new URL(request.url);
  const link_id = url.searchParams.get('link_id');
  if (!link_id) {
    return jsonResponse({ ok: false, error: 'missing_link_id' }, 400, origin, env);
  }

  // VERIFICACAO DUPLA: link existe, pertence ao pro logado, esta active.
  const linkUrl = SUPABASE_URL + '/rest/v1/patient_links?id=eq.' + encodeURIComponent(link_id) + '&select=*';
  const linkResp = await fetch(linkUrl, { headers: svcHeaders(env) });
  const arr = await linkResp.json().catch(() => []);
  const link = (Array.isArray(arr) && arr[0]) || null;
  if (!link) {
    return jsonResponse({ ok: false, error: 'link_not_found' }, 404, origin, env);
  }
  if (link.professional_id !== ctx.pro.id) {
    return jsonResponse({ ok: false, error: 'forbidden' }, 403, origin, env);
  }
  if (link.status !== 'active') {
    return jsonResponse({ ok: false, error: 'link_revoked' }, 403, origin, env);
  }

  const { S, email } = await _carregaPaciente(link.patient_user_id, env);
  if (!S) {
    return jsonResponse({
      ok: true, paciente: { nome: rotuloPaciente(null, link.patient_user_id), estado_pm: 'aguardando' },
      detalhe: null, consentido_em: link.consented_at,
    }, 200, origin, env);
  }

  const r7 = _resumoPaciente(S, 7);
  const r15 = _resumoPaciente(S, 15);
  const r30 = _resumoPaciente(S, 30);
  const r60 = _resumoPaciente(S, 60);
  const e7 = calcEstadoProtecaoMuscular(r7.M, r7.kcal, r7.prot, r7.sexo, { periodo: 'semana' });
  const e15 = calcEstadoProtecaoMuscular(r15.M, r15.kcal, r15.prot, r15.sexo, { periodo: '15d' });
  const e30 = calcEstadoProtecaoMuscular(r30.M, r30.kcal, r30.prot, r30.sexo, { periodo: 'mes' });
  const e60 = calcEstadoProtecaoMuscular(r60.M, r60.kcal, r60.prot, r60.sexo, { periodo: 'mes' });

  // Serie de peso (ate 90d) — exibida em grafico no painel
  const weights = (S && Array.isArray(S.weights)) ? S.weights.slice(-90) : [];
  const aplicacoes = (S && Array.isArray(S.applications)) ? S.applications.slice(-30) : [];

  return jsonResponse({
    ok: true,
    consentido_em: link.consented_at,
    paciente: {
      nome: rotuloPaciente(r7.nome, link.patient_user_id),
      medicamento: r7.medicamento,
      ultima_dose_ha_dias: r7.ultima_dose_ha_dias,
    },
    metricas: {
      '7d':  { kcal: r7.kcal,  prot: r7.prot,  kcal_pct: r7.kcal_pct,  prot_pct: r7.prot_pct,  estado: e7 },
      '15d': { kcal: r15.kcal, prot: r15.prot, kcal_pct: r15.kcal_pct, prot_pct: r15.prot_pct, estado: e15 },
      '30d': { kcal: r30.kcal, prot: r30.prot, kcal_pct: r30.kcal_pct, prot_pct: r30.prot_pct, estado: e30 },
      '60d': { kcal: r60.kcal, prot: r60.prot, kcal_pct: r60.kcal_pct, prot_pct: r60.prot_pct, estado: e60 },
    },
    peso: { serie: weights, delta_30d: r30.peso_delta_30d },
    aplicacoes,
  }, 200, origin, env);
}

// ════════════════════════════════════════════════════════════════════
// POST /api/link-professional   (paciente vincula)
// ════════════════════════════════════════════════════════════════════
export async function handleLinkProfessional(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const user = await verifyJwt(request, env);
  if (!user) return jsonResponse({ ok: false, error: 'auth_required' }, 401, origin, env);

  let body;
  try { body = await request.json(); } catch { body = {}; }
  const invite = (body.invite_code || '').trim().toUpperCase();
  const consent_version = (body.consent_version || '').trim();
  if (!/^SAN-[A-Z0-9]{4}$/.test(invite)) {
    return jsonResponse({ ok: false, error: 'invite_invalido' }, 400, origin, env);
  }
  if (!consent_version) {
    return jsonResponse({ ok: false, error: 'consent_required' }, 400, origin, env);
  }

  // Busca o pro
  const proResp = await fetch(
    SUPABASE_URL + '/rest/v1/professionals?invite_code=eq.' + encodeURIComponent(invite) + '&select=*',
    { headers: svcHeaders(env) }
  );
  const proArr = await proResp.json().catch(() => []);
  const pro = (Array.isArray(proArr) && proArr[0]) || null;
  if (!pro) {
    return jsonResponse({ ok: false, error: 'codigo_nao_encontrado' }, 404, origin, env);
  }

  // Upsert vinculo (re-ativa caso existisse revoked)
  const linkRow = {
    professional_id: pro.id,
    patient_user_id: user.id,
    status: 'active',
    consent_version,
    consented_at: new Date().toISOString(),
    revoked_at: null,
  };
  const ins = await fetch(
    SUPABASE_URL + '/rest/v1/patient_links?on_conflict=professional_id,patient_user_id',
    {
      method: 'POST',
      headers: {
        ...svcHeaders(env),
        'Prefer': 'resolution=merge-duplicates,return=representation',
      },
      body: JSON.stringify(linkRow),
    }
  );
  const created = await ins.json().catch(() => null);
  if (!ins.ok) {
    return jsonResponse({ ok: false, error: 'insert_failed', detail: created }, 500, origin, env);
  }
  return jsonResponse({
    ok: true,
    profissional: {
      nome: pro.nome,
      titulo_exibido: pro.titulo_exibido,
      foto_url: pro.foto_url,
      logo_url: pro.logo_url,
    },
    link: Array.isArray(created) ? created[0] : created,
  }, 200, origin, env);
}

// ════════════════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════════════════
// GET /api/spectator-state?link_id=...  (v1.28.15 — Fase 1 espelho)
// Pro logado pega app_state COMPLETO da paciente vinculada (read-only).
// Usado por index.html?spectator_link=X — o pro vê EXATAMENTE o que a
// paciente ve no painel dela, em modo somente leitura.
//
// Seguranca:
// - JWT do pro logado (requirePro)
// - link.professional_id === pro.id (verificacao dupla)
// - link.status === 'active' (consentimento ativo)
// - app_state retornado intocado (sem agregacao) → frontend decide o que esconder
// ════════════════════════════════════════════════════════════════════
export async function handleSpectatorState(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const ctx = await requireProLicenciado(request, env, origin);
  if (ctx.error) return ctx.error;

  const url = new URL(request.url);
  const link_id = url.searchParams.get('link_id');
  if (!link_id) {
    return jsonResponse({ ok: false, error: 'missing_link_id' }, 400, origin, env);
  }

  // VERIFICACAO DUPLA: link existe, pertence ao pro logado, esta active.
  const linkUrl = SUPABASE_URL + '/rest/v1/patient_links?id=eq.' + encodeURIComponent(link_id) + '&select=*';
  const linkResp = await fetch(linkUrl, { headers: svcHeaders(env) });
  const arr = await linkResp.json().catch(() => []);
  const link = (Array.isArray(arr) && arr[0]) || null;
  if (!link) {
    return jsonResponse({ ok: false, error: 'link_not_found' }, 404, origin, env);
  }
  if (link.professional_id !== ctx.pro.id) {
    // v1.35.0: unica excecao e o paciente FICTICIO de demonstracao.
    const demoId = await _demoProId(env);
    if (!demoId || link.professional_id !== demoId) {
      return jsonResponse({ ok: false, error: 'forbidden' }, 403, origin, env);
    }
    const { email: emailDemo } = await _carregaPaciente(link.patient_user_id, env);
    if (!ehPacienteDemo(emailDemo)) {
      return jsonResponse({ ok: false, error: 'forbidden' }, 403, origin, env);
    }
  }
  if (link.status !== 'active') {
    return jsonResponse({ ok: false, error: 'link_revoked' }, 403, origin, env);
  }

  // Pega o app_state cru da paciente
  const stateUrl = SUPABASE_URL + '/rest/v1/app_state?user_id=eq.' +
    encodeURIComponent(link.patient_user_id) + '&select=*';
  const stResp = await fetch(stateUrl, { headers: svcHeaders(env) });
  const stArr = await stResp.json().catch(() => []);
  const row = (Array.isArray(stArr) && stArr[0]) || null;
  if (!row || !row.state) {
    return jsonResponse({
      ok: true,
      paciente_state: null,
      pro: { nome: ctx.pro.nome, titulo_exibido: ctx.pro.titulo_exibido, foto_url: ctx.pro.foto_url },
      vinculo: { link_id: link.id, consentido_em: link.consented_at, consent_version: link.consent_version },
    }, 200, origin, env);
  }

  return jsonResponse({
    ok: true,
    paciente: {
      user_id_curto: link.patient_user_id.slice(0, 8) + '...',
      nome: rotuloPaciente(row.state.profile && (row.state.profile.name || row.state.profile.nome), link.patient_user_id),
    },
    pro: { nome: ctx.pro.nome, titulo_exibido: ctx.pro.titulo_exibido, foto_url: ctx.pro.foto_url },
    vinculo: {
      link_id: link.id,
      consentido_em: link.consented_at,
      consent_version: link.consent_version,
    },
    // Quando a paciente sincronizou pela ultima vez. O espelho mostra isso no
    // banner porque o dado que o pro ve e o do SERVIDOR: registro feito
    // offline ainda-nao-sincronizado NAO aparece aqui. Sem o carimbo, o
    // medico nao distingue "sem sintomas" de "sem sincronizacao" — e tomar o
    // silencio da sync por silencio clinico e exatamente o erro que a
    // fronteira ("ausencia de alerta != ausencia de risco") existe pra evitar.
    sincronizado_em: row.updated_at || null,
    // Estado clinico do paciente, sem os campos nao clinicos (estadoParaEspelho).
    paciente_state: estadoParaEspelho(row.state),
  }, 200, origin, env);
}

// POST /api/pro-assets   (pro envia foto/logo)
//   Body: { kind: 'foto' | 'logo', data_base64: '...', content_type: 'image/jpeg' }
//   Limita pra 2MB depois de decode. Salva em bucket 'pro-assets' como
//   {pro_id}/{kind}.{ext}. Atualiza professionals.foto_url ou logo_url.
// ════════════════════════════════════════════════════════════════════

// POST /api/delete-my-account   (v1.29.1 — fix LGPD critico)
//   Auth: JWT do proprio user (nao admin token — paciente deleta a si
//   proprio). Deleta auth.users via Supabase Admin API — cascade cobre
//   app_state + patient_links + alert_events + professionals +
//   subscriptions + tudo mais que referencia auth.users.
//
//   Contexto: privacidade.html linha 113 PROMETE "removemos seus dados
//   em ate 30 dias" apos apagar. Antes desse fix, confirmarReset() so
//   limpava localStorage — dados ficavam no Supabase pra sempre.
//   Violacao real do art. 18 LGPD (direito de eliminacao).
//
//   Passo a passo:
//     1. verifyJwt -> pega user_id do requester
//     2. Chama DELETE /auth/v1/admin/users/{id} com service_role
//     3. Cascade automatico das FKs derruba tudo relacionado
//     4. Retorna { ok: true } — cliente aí sim limpa localStorage
// ════════════════════════════════════════════════════════════════════
export async function handleDeleteMyAccount(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const user = await verifyJwt(request, env);
  if (!user) {
    return jsonResponse({ ok: false, error: 'not_authenticated' }, 401, origin, env);
  }
  // Trilha minima no log — id truncado, nunca email/dados pessoais
  // (mas registra a acao pra auditoria)
  try { console.log('[delete-my-account] user=' + String(user.id).slice(0, 8) + '... iniciando'); } catch {}

  const delUrl = SUPABASE_URL + '/auth/v1/admin/users/' + encodeURIComponent(user.id);
  const r = await fetch(delUrl, {
    method: 'DELETE',
    headers: svcHeaders(env),
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => '');
    return jsonResponse({
      ok: false,
      error: 'delete_falhou',
      status: r.status,
      detail: detail.slice(0, 200),
    }, 500, origin, env);
  }
  try { console.log('[delete-my-account] user=' + String(user.id).slice(0, 8) + '... deletado'); } catch {}
  return jsonResponse({ ok: true }, 200, origin, env);
}

// GET /api/export-my-data   (v1.29.2 — LGPD art. 18 portabilidade)
//   Auth: JWT do proprio user. Devolve TUDO que o Sanova guarda sobre
//   ele, em JSON legivel por maquina e por humano, com Content-Disposition
//   pra baixar como arquivo.
//
//   Cobre as 6 tabelas que referenciam auth.users:
//     app_state, subscriptions, patient_links, alert_events,
//     professionals, professional_alert_prefs
//
//   Nao vaza dado de terceiro: patient_links traz so os vinculos DELE;
//   se ele for profissional, traz os vinculos dele como pro mas SEM o
//   app_state dos pacientes (isso vive no /api/spectator-state, que exige
//   validacao de vinculo ativo a cada leitura).
// ════════════════════════════════════════════════════════════════════
export async function handleExportMyData(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const user = await verifyJwt(request, env);
  if (!user) {
    return jsonResponse({ ok: false, error: 'not_authenticated' }, 401, origin, env);
  }
  try { console.log('[export-my-data] user=' + String(user.id).slice(0, 8) + '...'); } catch {}

  const uid = encodeURIComponent(user.id);
  async function q(path) {
    try {
      const r = await fetch(SUPABASE_URL + '/rest/v1/' + path, { headers: svcHeaders(env) });
      if (!r.ok) return { _erro: 'consulta_falhou', status: r.status };
      return await r.json().catch(() => []);
    } catch (e) {
      return { _erro: String((e && e.message) || e).slice(0, 120) };
    }
  }

  // Se o user for profissional, precisa do pro.id pra buscar as prefs
  const profs = await q('professionals?user_id=eq.' + uid + '&select=*');
  const proId = Array.isArray(profs) && profs[0] ? profs[0].id : null;

  const [estado, assinaturas, vinculosComoPaciente, alertasSobreMim] = await Promise.all([
    q('app_state?user_id=eq.' + uid + '&select=*'),
    q('subscriptions?user_id=eq.' + uid + '&select=*'),
    q('patient_links?patient_user_id=eq.' + uid + '&select=*'),
    q('alert_events?patient_user_id=eq.' + uid + '&select=*&order=triggered_at.desc'),
  ]);

  let vinculosComoProfissional = null;
  let prefsDeAlerta = null;
  if (proId) {
    [vinculosComoProfissional, prefsDeAlerta] = await Promise.all([
      q('patient_links?professional_id=eq.' + encodeURIComponent(proId) + '&select=id,patient_user_id,status,consent_version,consented_at,revoked_at'),
      q('professional_alert_prefs?professional_id=eq.' + encodeURIComponent(proId) + '&select=*'),
    ]);
  }

  const pacote = {
    _sobre_este_arquivo: {
      descricao: 'Exportacao completa dos seus dados no Sanova, conforme art. 18 da LGPD (direito de portabilidade).',
      gerado_em: new Date().toISOString(),
      formato: 'JSON',
      observacao: 'Se voce apagar sua conta (Mais > Perfil > Apagar todos os dados), tudo isto e removido dos nossos servidores.',
    },
    conta: {
      id: user.id,
      email: user.email || null,
      criada_em: user.created_at || null,
      ultimo_login: user.last_sign_in_at || null,
    },
    dados_de_saude: Array.isArray(estado) && estado[0] ? estado[0].state : null,
    assinaturas,
    profissionais_vinculados_a_mim: vinculosComoPaciente,
    alertas_gerados_sobre_mim: alertasSobreMim,
    meu_cadastro_profissional: Array.isArray(profs) && profs[0] ? profs[0] : null,
    meus_pacientes_vinculados: vinculosComoProfissional,
    minhas_preferencias_de_alerta: prefsDeAlerta,
  };

  const nome = 'sanova-meus-dados-' + new Date().toISOString().slice(0, 10) + '.json';
  return new Response(JSON.stringify(pacote, null, 2), {
    status: 200,
    headers: {
      ...corsHeaders(origin, env),
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="' + nome + '"',
      'Cache-Control': 'no-store',
    },
  });
}

export async function handleProAssets(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const ctx = await requirePro(request, env, origin);
  if (ctx.error) return ctx.error;

  let body;
  try { body = await request.json(); } catch { body = {}; }
  const kind = body.kind === 'logo' ? 'logo' : 'foto';
  const contentType = body.content_type || 'image/jpeg';
  const dataB64 = (body.data_base64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!dataB64) return jsonResponse({ ok: false, error: 'no_data' }, 400, origin, env);
  if (!/^image\/(jpeg|png|webp)$/.test(contentType)) {
    return jsonResponse({ ok: false, error: 'tipo_nao_suportado', detail: 'jpeg/png/webp' }, 400, origin, env);
  }

  // Decode + limite 2MB
  let bytes;
  try {
    const bin = atob(dataB64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch {
    return jsonResponse({ ok: false, error: 'base64_invalido' }, 400, origin, env);
  }
  if (bytes.length > 2 * 1024 * 1024) {
    return jsonResponse({ ok: false, error: 'arquivo_grande', detail: 'max 2MB' }, 400, origin, env);
  }

  const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
  const objectPath = ctx.pro.id + '/' + kind + '.' + ext;

  // Upload via Storage API (service_role). upsert=true sobrescreve.
  const upUrl = SUPABASE_URL + '/storage/v1/object/pro-assets/' + objectPath;
  const upResp = await fetch(upUrl, {
    method: 'POST',
    headers: {
      'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
      'Authorization': 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY,
      'Content-Type': contentType,
      'x-upsert': 'true',
      'cache-control': 'public, max-age=3600',
    },
    body: bytes,
  });
  if (!upResp.ok) {
    const t = await upResp.text().catch(() => '');
    return jsonResponse({ ok: false, error: 'upload_failed', status: upResp.status, detail: t.slice(0, 200) }, 500, origin, env);
  }

  // URL pública (bucket é public)
  const publicUrl = SUPABASE_URL + '/storage/v1/object/public/pro-assets/' + objectPath + '?v=' + Date.now();
  const patch = {};
  patch[kind + '_url'] = publicUrl;
  const patchResp = await fetch(SUPABASE_URL + '/rest/v1/professionals?id=eq.' + encodeURIComponent(ctx.pro.id), {
    method: 'PATCH',
    headers: svcHeaders(env),
    body: JSON.stringify(patch),
  });
  if (!patchResp.ok) {
    return jsonResponse({ ok: false, error: 'patch_failed' }, 500, origin, env);
  }

  return jsonResponse({ ok: true, kind, url: publicUrl }, 200, origin, env);
}

// ════════════════════════════════════════════════════════════════════
// GET /api/my-professionals   (paciente lista pros vinculados ativos)
// ════════════════════════════════════════════════════════════════════
export async function handleMyProfessionals(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const user = await verifyJwt(request, env);
  if (!user) return jsonResponse({ ok: false, error: 'auth_required' }, 401, origin, env);

  // Join via 2 queries (RLS bloqueia paciente de ler professionals direto)
  const linksUrl = SUPABASE_URL + '/rest/v1/patient_links?patient_user_id=eq.' +
    encodeURIComponent(user.id) + '&status=eq.active&select=id,professional_id,consented_at,consent_version';
  const linksResp = await fetch(linksUrl, { headers: svcHeaders(env) });
  const links = await linksResp.json().catch(() => []);
  if (!Array.isArray(links) || links.length === 0) {
    return jsonResponse({ ok: true, professionals: [] }, 200, origin, env);
  }

  const proIds = links.map(l => l.professional_id);
  const inList = '(' + proIds.map(id => '"' + id + '"').join(',') + ')';
  const prosUrl = SUPABASE_URL + '/rest/v1/professionals?id=in.' + encodeURIComponent(inList) +
    '&select=id,nome,tipo,registro,titulo_exibido,foto_url,logo_url';
  const prosResp = await fetch(prosUrl, { headers: svcHeaders(env) });
  const pros = await prosResp.json().catch(() => []);

  // Merge: pra cada link, anexa o pro
  const proMap = {};
  if (Array.isArray(pros)) pros.forEach(p => { proMap[p.id] = p; });
  const result = links.map(l => ({
    link_id: l.id,
    consented_at: l.consented_at,
    consent_version: l.consent_version,
    pro: proMap[l.professional_id] || null,
  })).filter(r => r.pro);

  return jsonResponse({ ok: true, professionals: result }, 200, origin, env);
}

// ════════════════════════════════════════════════════════════════════
// POST /api/unlink-professional   (paciente revoga)
// ════════════════════════════════════════════════════════════════════
export async function handleUnlinkProfessional(request, env, origin) {
  if (!isOriginAllowed(origin, env)) {
    return jsonResponse({ ok: false, error: 'origin_not_allowed' }, 403, origin, env);
  }
  const user = await verifyJwt(request, env);
  if (!user) return jsonResponse({ ok: false, error: 'auth_required' }, 401, origin, env);

  // v1.28.4: aceita ?link_id=... pra revogar 1 vinculo especifico (paciente
  // pode ter varios pros). Sem link_id, revoga todos os ativos.
  let body;
  try { body = await request.json(); } catch { body = {}; }
  const linkId = (body.link_id || '').trim();

  const patch = {
    status: 'revoked',
    revoked_at: new Date().toISOString(),
  };
  let url;
  if (linkId) {
    url = SUPABASE_URL + '/rest/v1/patient_links?id=eq.' + encodeURIComponent(linkId) +
      '&patient_user_id=eq.' + encodeURIComponent(user.id) + '&status=eq.active';
  } else {
    url = SUPABASE_URL + '/rest/v1/patient_links?patient_user_id=eq.' +
      encodeURIComponent(user.id) + '&status=eq.active';
  }
  const r = await fetch(url, {
    method: 'PATCH',
    headers: svcHeaders(env),
    body: JSON.stringify(patch),
  });
  if (!r.ok) {
    return jsonResponse({ ok: false, error: 'update_failed' }, 500, origin, env);
  }
  return jsonResponse({ ok: true }, 200, origin, env);
}

export { CRITERIOS_PM };
