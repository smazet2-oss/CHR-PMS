'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const PORT = 3999;
const base = `http://127.0.0.1:${PORT}`;
let proc;
test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrpms-'));
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT, DATA_DIR: dir, PASS_STEPHANIE: 'a', PASS_FLORIANE: 'b' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/sante'); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
});
test.after(() => proc.kill());

async function login(l, p, ip) {
  const r = await fetch(base + '/login', { method: 'POST', headers: ip ? { 'x-forwarded-for': ip } : {}, body: new URLSearchParams({ login: l, pass: p }), redirect: 'manual' });
  return { status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}

test('page protégée sans connexion', async () => {
  const r = await fetch(base + '/', { redirect: 'manual' });
  assert.strictEqual(r.status, 303);
  assert.strictEqual(r.headers.get('location'), '/login');
});
test('mauvais mot de passe refusé, compte sans mot de passe désactivé', async () => {
  assert.strictEqual((await login('floriane', 'x')).status, 401);
  assert.strictEqual((await login('yasmine', '')).status, 401);
  assert.strictEqual((await login('yasmine', 'x')).status, 401);
});
test('connexion, identité et partage d’un document', async () => {
  const s = await login('stephanie', 'a'); const f = await login('floriane', 'b');
  assert.strictEqual(s.status, 303);
  const me = await (await fetch(base + '/api/me', { headers: { cookie: f.cookie } })).json();
  assert.strictEqual(me.nom, 'Floriane'); assert.strictEqual(me.proprio, false); assert.ok(Array.isArray(me.comptes));
  const put = await fetch(base + '/api/doc?path=session/test', { method: 'PUT', headers: { cookie: f.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ v: [1, 2] }) });
  assert.strictEqual(put.status, 200);
  const got = await (await fetch(base + '/api/doc?path=session/test', { headers: { cookie: s.cookie } })).json();
  assert.deepStrictEqual(got, { exists: true, data: { v: [1, 2] } });
  const page = await (await fetch(base + '/', { headers: { cookie: s.cookie } })).text();
  assert.ok(page.includes('<script src="/shim.js"></script>'));
});
test('identifiant avec accent, majuscules et espaces accepté', async () => {
  assert.strictEqual((await login(' Stéphanie ', ' a ')).status, 303);
});
test('« admin » ouvre le compte de la formatrice', async () => {
  const r = await login('admin', 'a'); assert.strictEqual(r.status, 303);
  const me = await (await fetch(base + '/api/me', { headers: { cookie: r.cookie } })).json();
  assert.strictEqual(me.proprio, true);
});
test('administration : créer, désactiver, réactiver, supprimer un compte', async () => {
  const s = await login('stephanie', 'a');
  const h = { cookie: s.cookie, 'content-type': 'application/json', 'x-chr': '1' };
  let r = await fetch(base + '/api/admin/comptes', { method: 'POST', headers: h, body: JSON.stringify({ nom: 'Inès', login: 'Inès', pass: 'secret1' }) });
  assert.strictEqual(r.status, 201); assert.strictEqual((await r.json()).login, 'ines');
  assert.strictEqual((await login('ines', 'secret1')).status, 303);
  r = await fetch(base + '/api/admin/comptes/ines', { method: 'PATCH', headers: h, body: JSON.stringify({ actif: false }) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await login('ines', 'secret1')).status, 401);
  await fetch(base + '/api/admin/comptes/ines', { method: 'PATCH', headers: h, body: JSON.stringify({ actif: true, pass: 'autre12' }) });
  assert.strictEqual((await login('ines', 'secret1')).status, 401);
  assert.strictEqual((await login('ines', 'autre12')).status, 303);
  r = await fetch(base + '/api/admin/comptes/ines', { method: 'DELETE', headers: h });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await login('ines', 'autre12')).status, 401);
});
test('administration interdite aux apprenantes et sans en-tête', async () => {
  const f = await login('floriane', 'b');
  const r = await fetch(base + '/api/admin/comptes', { headers: { cookie: f.cookie } });
  assert.strictEqual(r.status, 403);
  const s = await login('stephanie', 'a');
  const r2 = await fetch(base + '/api/admin/comptes', { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json' }, body: '{}' });
  assert.strictEqual(r2.status, 403);
  const r3 = await fetch(base + '/api/admin/comptes/stephanie', { method: 'PATCH', headers: { cookie: s.cookie, 'content-type': 'application/json', 'x-chr': '1' }, body: JSON.stringify({ actif: false }) });
  assert.strictEqual(r3.status, 400);
});
test('chemin de document invalide refusé', async () => {
  const s = await login('stephanie', 'a');
  const r = await fetch(base + '/api/doc?path=../../etc', { headers: { cookie: s.cookie } });
  assert.strictEqual(r.status, 400);
});
test('examens : liste réservée à la formatrice, copie privée, séance commune fermée à la candidate', async () => {
  const s = await login('stephanie', 'a'), f = await login('floriane', 'b');
  const put = (c, p, v) => fetch(base + '/api/doc?path=' + encodeURIComponent(p), { method: 'PUT', headers: { cookie: c.cookie, 'content-type': 'application/json' }, body: JSON.stringify(v) });
  const get = (c, p) => fetch(base + '/api/doc?path=' + encodeURIComponent(p), { headers: { cookie: c.cookie } });
  assert.strictEqual((await put(f, 'session/examens', { v: { liste: {} } })).status, 403);
  assert.strictEqual((await put(s, 'session/examens', { v: { liste: { floriane: { nom: 'Floriane', depuis: 1 } } } })).status, 200);
  assert.strictEqual((await put(f, 'session/mode', { v: { m: 'normal' } })).status, 403);
  assert.strictEqual((await put(f, 'exam-floriane/mode', { v: { m: 'examen' } })).status, 200);
  assert.strictEqual((await get(s, 'exam-floriane/mode')).status, 200);
  assert.strictEqual((await get(f, 'exam-soukayna/mode')).status, 403);
  assert.strictEqual((await put(s, 'session/examens', { v: { liste: {} } })).status, 200);
  assert.strictEqual((await put(f, 'session/mode', { v: { m: 'normal' } })).status, 200);
});
test('journal des manipulations : chacune le sien, la formatrice lit tout', async () => {
  const s = await login('stephanie', 'a'), f = await login('floriane', 'b');
  const put = (c, p, v) => fetch(base + '/api/doc?path=' + encodeURIComponent(p), { method: 'PUT', headers: { cookie: c.cookie, 'content-type': 'application/json' }, body: JSON.stringify(v) });
  const get = (c, p) => fetch(base + '/api/doc?path=' + encodeURIComponent(p), { headers: { cookie: c.cookie } });
  assert.strictEqual((await put(f, 'journal/floriane', { v: [{ a: 'test' }] })).status, 200);
  assert.strictEqual((await get(f, 'journal/floriane')).status, 200);
  assert.strictEqual((await get(s, 'journal/floriane')).status, 200);
  assert.strictEqual((await get(f, 'journal/soukayna')).status, 403);
  assert.strictEqual((await put(f, 'journal/soukayna', { v: [] })).status, 403);
  assert.strictEqual((await get(f, 'journal/formatrice')).status, 403);
});
test('gestionnaire : droits de formatrice dans le PMS, sans administration', async () => {
  const s = await login('stephanie', 'a', '10.9.9.1');
  const H = { cookie: s.cookie, 'content-type': 'application/json', 'x-chr': '1' };
  assert.strictEqual((await fetch(base + '/api/admin/comptes', { method: 'POST', headers: H, body: JSON.stringify({ login: 'gest', nom: 'Gest', pass: 'secret1', role: 'gestionnaire' }) })).status, 201);
  const g = await login('gest', 'secret1', '10.9.9.2');
  const me = await (await fetch(base + '/api/me', { headers: { cookie: g.cookie } })).json();
  assert.strictEqual(me.proprio, true); assert.strictEqual(me.admin, false);
  assert.strictEqual((await fetch(base + '/api/admin/comptes', { headers: { cookie: g.cookie } })).status, 403);
  const put = (c, p, v) => fetch(base + '/api/doc?path=' + encodeURIComponent(p), { method: 'PUT', headers: { cookie: c.cookie, 'content-type': 'application/json' }, body: JSON.stringify(v) });
  assert.strictEqual((await put(g, 'session/examens', { v: { liste: {} } })).status, 200);
  assert.strictEqual((await fetch(base + '/api/doc?path=journal/floriane', { headers: { cookie: g.cookie } })).status, 200);
  assert.strictEqual((await fetch(base + '/api/admin/comptes/gest', { method: 'PATCH', headers: H, body: JSON.stringify({ role: 'apprenti' }) })).status, 200);
  const g2 = await login('gest', 'secret1', '10.9.9.2');
  const me2 = await (await fetch(base + '/api/me', { headers: { cookie: g2.cookie } })).json();
  assert.strictEqual(me2.proprio, false);
});
