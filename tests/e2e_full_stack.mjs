import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const API_PORT = 18080;
const IA_PORT = 18090;

function reqJson(port, method, reqPath, body = null, userIdOrOpts = 'usr_vp') {
  const opts =
    typeof userIdOrOpts === 'string'
      ? { userId: userIdOrOpts }
      : userIdOrOpts || {};
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = {
      Accept: 'application/json',
    };
    if (opts.token) {
      headers.Authorization = `Bearer ${opts.token}`;
    } else if (opts.userId !== undefined && opts.userId !== '') {
      headers['X-User-Id'] = opts.userId;
    }
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {}
          resolve({ status: res.statusCode, json, raw });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitHealthy(port, healthPath) {
  const start = Date.now();
  while (Date.now() - start < 15000) {
    try {
      const r = await reqJson(port, 'GET', healthPath);
      if (r.status === 200) return r.json;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Service on port ${port}${healthPath} failed to start`);
}

console.log('=== [FASE 5 QA V2] INICIANDO HOMOLOGAÇÃO E2E IAM GOOGLE + MULTI-ESPAÇO + NO-CODE ===');

const tmpDbDir = path.join(ROOT, 'tests', '.tmp_e2e');
fs.rmSync(tmpDbDir, { recursive: true, force: true });
fs.mkdirSync(tmpDbDir, { recursive: true });

const isWin = process.platform === 'win32';

function resolvePythonBin() {
  if (process.env.IA_PYTHON_BIN) return process.env.IA_PYTHON_BIN;
  const venvBin = isWin
    ? path.join(ROOT, 'services', 'ia-permatrack', '.venv', 'Scripts', 'python.exe')
    : path.join(ROOT, 'services', 'ia-permatrack', '.venv', 'bin', 'python');
  if (fs.existsSync(venvBin)) return venvBin;
  return isWin ? 'python' : 'python3';
}

function resolveGoBin() {
  if (process.env.PERMAPLAN_API_BIN) return process.env.PERMAPLAN_API_BIN;
  const binName = isWin ? 'permaplan-api.exe' : 'permaplan-api';
  const localBin = path.join(ROOT, 'apps', 'api-go', 'bin', binName);
  if (fs.existsSync(localBin)) return localBin;
  throw new Error(`Binary not found: ${localBin}. Build apps/api-go or set PERMAPLAN_API_BIN.`);
}

const pyExe = resolvePythonBin();
const goExe = resolveGoBin();

const iaProc = spawn(
  pyExe,
  ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(IA_PORT)],
  {
    cwd: path.join(ROOT, 'services', 'ia-permatrack'),
    env: {
      ...process.env,
      PORT: String(IA_PORT),
      TELEMETRY_LOG_DIR: tmpDbDir,
      IA_FORCE_DETERMINISTIC: 'true',
      GOOGLE_GENAI_USE_VERTEXAI: 'false',
      GOOGLE_CLOUD_PROJECT: '',
      GEMINI_API_KEY: '',
      GOOGLE_API_KEY: '',
    },
    stdio: 'ignore',
  }
);

const goProc = spawn(goExe, [], {
  cwd: path.join(ROOT, 'apps', 'api-go'),
  env: {
    ...process.env,
    PORT: String(API_PORT),
    SQLITE_PATH: path.join(tmpDbDir, 'e2e_permaplan.db'),
    IA_SERVICE_URL: `http://127.0.0.1:${IA_PORT}`,
    AUTH_MODE: 'development',
    AUTH_ALLOW_HEADER_SWITCH: 'true',
  },
  stdio: 'ignore',
});

try {
  // 1. Healthchecks
  const iaHealth = await waitHealthy(IA_PORT, '/v1/health');
  assert.equal(iaHealth.ok, true);
  const apiHealth = await waitHealthy(API_PORT, '/api/health');
  assert.equal(apiHealth.ok, true);
  assert.equal(apiHealth.engine, 'go-1.26');
  console.log('✓ [1/10] Healthcheck Go (:18080) + Python IA (:18090) OK');

  // 2. Main Admins Globais Imutáveis (apenas Vinicius Pinheiro e Guilherme Pandur)
  const meVp = await reqJson(API_PORT, 'GET', '/api/me', null, 'usr_vp');
  const meGp = await reqJson(API_PORT, 'GET', '/api/me', null, 'usr_gp');
  const meCb = await reqJson(API_PORT, 'GET', '/api/me', null, 'usr_cb');
  assert.equal(meVp.json.user.is_main_admin, true);
  assert.equal(meGp.json.user.is_main_admin, true);
  assert.equal(meCb.json.user.is_main_admin, false);

  const cbGlobalAdmin = await reqJson(API_PORT, 'GET', '/api/admin/users', null, 'usr_cb');
  assert.equal(cbGlobalAdmin.status, 403, 'Somente Vinicius e Guilherme acessam /api/admin/users');

  const tamperVp = await reqJson(
    API_PORT,
    'PATCH',
    '/api/admin/users/usr_vp',
    { role: 'viewer', active: false },
    'usr_gp'
  );
  assert.equal(tamperVp.status, 403, 'Main Admins globais são imutáveis');

  // Áreas (Setores) + Grupos Multidisciplinares (Campanha XPTO: Marketing + Dados & IA + Comercial)
  const adminAll = await reqJson(API_PORT, 'GET', '/api/admin/users', null, 'usr_vp');
  assert.equal(adminAll.status, 200);
  assert.ok(Array.isArray(adminAll.json.areas) && adminAll.json.areas.length >= 10, 'Áreas canônicas devem vir em /api/admin/users');
  const mktArea = adminAll.json.areas.find((a) => a.name === 'Marketing');
  assert.ok(mktArea, 'Área Marketing deve existir');
  const assignMkt = await reqJson(API_PORT, 'POST', `/api/admin/areas/${mktArea.id}/assign`, { user_ids: ['usr_ms'] }, 'usr_vp');
  assert.equal(assignMkt.status, 200);

  const createGrp = await reqJson(
    API_PORT,
    'POST',
    '/api/admin/groups',
    {
      name: 'Campanha XPTO',
      description: 'Squad multidisciplinar Marketing + Dados & IA + Comercial',
      color: '#6467C1',
      user_ids: ['usr_ms', 'usr_yr', 'usr_land'],
    },
    'usr_vp'
  );
  assert.equal(createGrp.status, 201, `Create group failed: ${createGrp.raw}`);
  assert.equal(createGrp.json.group.member_count, 3);
  assert.equal(createGrp.json.group.area_breakdown['Marketing'], 1);
  assert.equal(createGrp.json.group.area_breakdown['Dados & IA'], 1);
  assert.equal(createGrp.json.group.area_breakdown['Comercial'], 1);

  console.log('✓ [2/10] Governança Main Admins + Áreas + Grupos Multidisciplinares (Campanha XPTO) OK');

  // 3. Criação de Espaços (COM e FIN) + Pré-Delegação de Co-Owner + 7 Status & 3 Prioridades Padrão
  const createCom = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces',
    {
      key: 'COM',
      name: 'Comercial',
      description: 'Pipeline B2B & Expansão Comercial',
      owner_email: 'larissa@grupopermaneo.com.br',
      owner_name: 'Larissa',
    },
    'usr_vp'
  );
  assert.ok(createCom.status === 200 || createCom.status === 201, `Create COM failed: ${createCom.raw}`);

  const createFin = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces',
    {
      key: 'FIN',
      name: 'Financeiro',
      description: 'Controladoria, FP&A & Conciliação',
      owner_email: 'victoria@grupopermaneo.com.br',
      owner_name: 'Victoria',
    },
    'usr_gp'
  );
  assert.ok(createFin.status === 200 || createFin.status === 201);

  const comSchema = await reqJson(API_PORT, 'GET', '/api/spaces/COM/schema', null, 'usr_vp');
  assert.equal(comSchema.status, 200);
  const stKeys = comSchema.json.statuses.map((s) => s.key);
  assert.deepEqual(
    stKeys,
    ['BACKLOG', 'ANALISE', 'DESENVOLVIMENTO', 'TESTE', 'HOMOLOGACAO', 'DONE', 'BLOCKED'],
    'Espaço novo deve nascer exatamente com os 7 Status Padrão na ordem oficial'
  );
  assert.equal(comSchema.json.statuses[0].color.toUpperCase(), '#FFFFFF');
  assert.equal(comSchema.json.statuses[1].color.toUpperCase(), '#3B82F6');
  assert.equal(comSchema.json.statuses[2].color.toUpperCase(), '#EAB308');
  assert.equal(comSchema.json.statuses[3].color.toUpperCase(), '#EA580C');
  assert.equal(comSchema.json.statuses[4].color.toUpperCase(), '#EA580C');
  assert.equal(comSchema.json.statuses[5].color.toUpperCase(), '#22A06B');
  assert.equal(comSchema.json.statuses[6].color.toUpperCase(), '#DC4C4C');

  const prioKeys = comSchema.json.priorities.map((p) => p.key);
  assert.deepEqual(prioKeys, ['low', 'medium', 'high'], 'Espaço novo deve nascer com Baixa, Média e Alta');
  console.log('✓ [3/10] Criação de Espaços (COM/FIN) + Pré-Delegação Co-Owner + 7 Status & 3 Prioridades Padrão OK');

  // 4. Login Google Corporativo + Isolamento Estrito entre Espaços + Proteção contra Co-Owner alterar Main Admin
  const larissaAuth = await reqJson(
    API_PORT,
    'POST',
    '/api/auth/google',
    { email: 'larissa@grupopermaneo.com.br', name: 'Larissa Comercial' },
    ''
  );
  assert.equal(larissaAuth.status, 200);
  const larissaToken = larissaAuth.json.token;
  assert.ok(larissaToken.startsWith('pms_'));

  const larissaSpaces = await reqJson(API_PORT, 'GET', '/api/spaces', null, { token: larissaToken });
  assert.equal(larissaSpaces.status, 200);
  assert.deepEqual(
    larissaSpaces.json.spaces.map((s) => s.key),
    ['COM'],
    'Larissa deve enxergar exclusivamente seu espaço delegado COM'
  );
  assert.equal(larissaSpaces.json.spaces[0].my_role, 'space_admin');

  const larissaFinAttempt = await reqJson(API_PORT, 'GET', '/api/spaces/FIN/items', null, { token: larissaToken });
  assert.equal(larissaFinAttempt.status, 403, 'Larissa não tem acesso ao espaço FIN');

  const larissaCreateSpace = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces',
    { key: 'MKT', name: 'Marketing' },
    { token: larissaToken }
  );
  assert.equal(larissaCreateSpace.status, 403, 'Co-Owner de espaço não pode criar novos espaços');

  const larissaTouchMainAdmin = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces/COM/members',
    { email: 'vinicius.pinheiro@grupopermaneo.com.br', space_role: 'user' },
    { token: larissaToken }
  );
  assert.equal(larissaTouchMainAdmin.status, 403, 'Co-Owner é bloqueado de alterar Main Admin');

  const larissaDelegateCoOwner = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces/COM/members',
    { email: 'outro.gestor@grupopermaneo.com.br', space_role: 'space_admin' },
    { token: larissaToken }
  );
  assert.equal(larissaDelegateCoOwner.status, 403, 'Somente Vinicius e Guilherme delegam Admins de Espaço');

  // Novo usuário Google corporativo sem espaço delegado entra autenticado mas vê 0 espaços
  const novoUserAuth = await reqJson(
    API_PORT,
    'POST',
    '/api/auth/google',
    { email: 'novo.colaborador@grupopermaneo.com.br', name: 'Novo Colaborador' },
    ''
  );
  assert.equal(novoUserAuth.status, 200);
  const novoSpaces = await reqJson(API_PORT, 'GET', '/api/spaces', null, { token: novoUserAuth.json.token });
  assert.equal(novoSpaces.json.spaces.length, 0, 'Novo usuário sem delegação deve ver 0 espaços');
  console.log('✓ [4/10] Login Google Corporativo + Isolamento Zero-Trust entre Espaços + Travas 403 OK');

  // 5. Diferença User vs Editor dentro do Espaço + Data Início Padrão = Dia de Criação + Deleção de Padrões
  const addEditor = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces/COM/members',
    { email: 'editor.com@grupopermaneo.com.br', name: 'Editor Comercial', space_role: 'editor' },
    { token: larissaToken }
  );
  assert.ok(addEditor.status === 200 || addEditor.status === 201);

  const addUser = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces/COM/members',
    { email: 'analista.com@grupopermaneo.com.br', name: 'Analista Comercial', space_role: 'user' },
    { token: larissaToken }
  );
  assert.ok(addUser.status === 200 || addUser.status === 201);

  const editorToken = (
    await reqJson(API_PORT, 'POST', '/api/auth/google', { email: 'editor.com@grupopermaneo.com.br' }, '')
  ).json.token;
  const userToken = (
    await reqJson(API_PORT, 'POST', '/api/auth/google', { email: 'analista.com@grupopermaneo.com.br' }, '')
  ).json.token;

  // User cria card (sem start_date -> deve assumir dia de criação!), altera status/prazo/prioridade e comenta
  const createdCard = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces/COM/items',
    { title: 'Proposta Comercial Enterprise Q1', item_type: 'Task', status: 'TESTE', priority: 'low' },
    { token: userToken }
  );
  assert.ok(createdCard.status === 200 || createdCard.status === 201, `User create card failed: ${createdCard.raw}`);
  const cardObj = createdCard.json.item || createdCard.json;
  assert.match(cardObj.start_date, /^\d{4}-\d{2}-\d{2}$/, 'start_date deve nascer preenchido com YYYY-MM-DD de hoje');

  const userComment = await reqJson(
    API_PORT,
    'POST',
    `/api/items/${cardObj.id}/comments`,
    { body: 'Follow-up enviado ao cliente com cronograma atualizado.' },
    { token: userToken }
  );
  assert.ok(userComment.status === 200 || userComment.status === 201);

  // User recebe 403 ao tentar personalizar status ou prioridades
  const userStatusTry = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces/COM/statuses',
    { key: 'EXTRA', label: 'Extra', color: '#3B82F6', sla_behavior: 'active' },
    { token: userToken }
  );
  assert.equal(userStatusTry.status, 403, 'User não pode personalizar status do espaço');

  // Editor cria prioridade customizada e apaga tanto status padrão ('TESTE') quanto prioridade padrão ('low') migrando o card!
  const newPrio = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces/COM/priorities',
    { key: 'urgente_com', label: 'Urgente Comercial', color: '#DC4C4C' },
    { token: editorToken }
  );
  assert.ok(newPrio.status === 200 || newPrio.status === 201);

  const testeStatus = comSchema.json.statuses.find((s) => s.key === 'TESTE');
  const lowPrio = comSchema.json.priorities.find((p) => p.key === 'low');

  const delDefaultStatus = await reqJson(
    API_PORT,
    'DELETE',
    `/api/spaces/COM/statuses/${testeStatus.id}`,
    null,
    { token: editorToken }
  );
  assert.equal(delDefaultStatus.status, 200, 'Editor deve poder apagar inclusive status padrão');

  const delDefaultPrio = await reqJson(
    API_PORT,
    'DELETE',
    `/api/spaces/COM/priorities/${lowPrio.id}`,
    null,
    { token: editorToken }
  );
  assert.equal(delDefaultPrio.status, 200, 'Editor deve poder apagar inclusive prioridade padrão');

  const migratedCard = await reqJson(API_PORT, 'GET', `/api/items/${cardObj.id}`, null, { token: userToken });
  assert.equal(migratedCard.status, 200);
  assert.equal(migratedCard.json.item.status, 'BACKLOG', 'Card na etapa apagada deve migrar para a 1ª etapa restante');
  assert.equal(migratedCard.json.item.priority, 'medium', 'Card na prioridade apagada deve migrar para a 1ª prioridade restante');

  const editorManageMembers = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces/COM/members',
    { email: 'alguem@grupopermaneo.com.br', space_role: 'user' },
    { token: editorToken }
  );
  assert.equal(editorManageMembers.status, 403, 'Editor não gerencia membros do espaço');
  console.log('✓ [5/10] Matriz User vs Editor + start_date=hoje + Exclusão Segura de Status/Prioridades Padrão OK');

  // 6. Árvore 3 Níveis + Roll-up HORAS_ALOCADAS + Overview
  const overview = await reqJson(API_PORT, 'GET', '/api/spaces/PDTI/overview', null, 'usr_vp');
  assert.equal(overview.status, 200);
  assert.ok(overview.json.total_items >= 10);

  const itemsRes = await reqJson(API_PORT, 'GET', '/api/spaces/PDTI/items', null, 'usr_vp');
  assert.equal(itemsRes.status, 200);
  const epic246 = itemsRes.json.tree_items.find((x) => x.code === 'PDTI-246');
  assert.ok(epic246 && epic246.children.length > 0);
  const sumChildren = Number(
    epic246.children.reduce((s, c) => s + c.allocated_hours, 0).toFixed(2)
  );
  assert.equal(epic246.allocated_hours, sumChildren);
  console.log(`✓ [6/10] Paridade Árvore 3 Níveis + Roll-up HORAS_ALOCADAS (${epic246.allocated_hours}h) + Overview OK`);

  // 7. Campo Customizado No-Code + Trava 422 Block/Standby sem justificativa
  const newField = await reqJson(
    API_PORT,
    'POST',
    '/api/spaces/PDTI/custom-fields',
    {
      field_key: 'squad_destino',
      label: 'Squad Destino',
      field_type: 'enum',
      required: false,
      options: ['DataOps', 'IAOps', 'DevOps'],
      show_in_grid: true,
      show_in_ticket: true,
    },
    'usr_la'
  );
  assert.ok(newField.status === 200 || newField.status === 201);

  const leafItem = itemsRes.json.flat_items.find((x) => x.level === 2) || itemsRes.json.flat_items[0];
  const blockFail = await reqJson(
    API_PORT,
    'PATCH',
    `/api/items/${leafItem.id}`,
    { status: 'BLOCKED', note: '' },
    'usr_vn'
  );
  assert.equal(blockFail.status, 422, 'Mover para Block/Standby sem justificativa escrita deve retornar 422');
  console.log('✓ [7/10] Motor No-Code (+Coluna Grid) e Trava 422 Block/Standby OK');

  // 8. Stream Real-Time SSE sem F5
  const ssePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SSE timeout')), 4000);
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port: API_PORT,
        path: '/api/events',
        headers: { 'X-User-Id': 'usr_vp' },
      },
      (res) => {
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          if (buf.includes('"item_updated"')) {
            clearTimeout(timer);
            req.destroy();
            resolve(true);
          }
        });
      }
    );
  });

  await new Promise((r) => setTimeout(r, 150));
  const dragOk = await reqJson(
    API_PORT,
    'PATCH',
    `/api/items/${leafItem.id}`,
    {
      status: 'DESENVOLVIMENTO',
      note: 'Avançando card para Desenvolvimento via E2E V2',
      custom_values: { ...leafItem.custom_values, squad_destino: 'IAOps' },
    },
    'usr_vn'
  );
  assert.equal(dragOk.status, 200);
  await ssePromise;
  console.log('✓ [8/10] Broadcast SSE em Tempo Real sem F5 OK');

  // 9. Ponte Go <-> Python IA PermaTrack & Copiloto
  const genDrafts = await reqJson(
    API_PORT,
    'POST',
    '/api/permatrack/generate-drafts',
    {
      space_key: 'PDTI',
      assignee_id: leafItem.assignee_id || 'usr_vn',
      target_date: '2026-12-08',
    },
    'usr_vp'
  );
  assert.equal(genDrafts.status, 200);
  assert.ok((genDrafts.json.worklogs || []).length > 0);

  const copilot = await reqJson(
    API_PORT,
    'POST',
    '/api/copilot/ask',
    {
      space_key: 'PDTI',
      question: 'Quais tickets estão em Block/Standby ou atenção de SLA no PDTI?',
    },
    'usr_vp'
  );
  assert.equal(copilot.status, 200);
  assert.ok(copilot.json.answer_markdown.length > 20);
  assert.ok(fs.existsSync(path.join(tmpDbDir, 'interacoes.jsonl')));
  console.log('✓ [9/10] Ponte Go <-> Python IA PermaTrack + Copiloto + Telemetria iaops_comum OK');

  // 10. Auditoria UX & Design System Feedz + Grupo Permaneo (Zero Neon)
  const cssContent = fs.readFileSync(
    path.join(ROOT, 'apps', 'web', 'src', 'styles', 'permaneo.css'),
    'utf8'
  ).toLowerCase();
  for (const token of ['#051235', '#6467c1', '#f5f7fb', '#3b82f6', '#22a06b', '#dc4c4c', 'inter', 'raleway']) {
    assert.ok(cssContent.includes(token), `Token obrigatório Grupo Permaneo + Feedz ausente: ${token}`);
  }
  for (const banned of ['#a8d166', '#d99d5e', '#bada82']) {
    assert.ok(!cssContent.includes(banned), `Token neon proibido encontrado no CSS: ${banned}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'apps', 'web', 'dist', 'index.html')));
  assert.ok(fs.existsSync(path.join(ROOT, 'apps', 'web', 'public', 'brand', 'logo.svg')));
  console.log('✓ [10/10] Design System Feedz + Grupo Permaneo (Zero Neon) & Bundle Produção Frontend OK');

  console.log('\n🎉 HOMOLOGAÇÃO E2E V2 COMPLETA: 10/10 SUÍTES INTEGRADAS APROVADAS COM ZERO DESVIOS!');
} finally {
  iaProc.kill('SIGTERM');
  goProc.kill('SIGTERM');
  if (isWin) {
    try { execSync(`taskkill /PID ${iaProc.pid} /T /F`, { stdio: 'ignore' }); } catch {}
    try { execSync(`taskkill /PID ${goProc.pid} /T /F`, { stdio: 'ignore' }); } catch {}
  } else {
    try { iaProc.kill('SIGKILL'); } catch {}
    try { goProc.kill('SIGKILL'); } catch {}
  }
  fs.rmSync(tmpDbDir, { recursive: true, force: true });
}
