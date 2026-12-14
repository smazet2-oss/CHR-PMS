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
test('sauvegardes : téléchargement sans mots de passe, réservées à la formatrice, automatiques avant réinitialisation et écrasement', async () => {
  const s = await login('stephanie', 'a', '10.8.8.1'), f = await login('floriane', 'b', '10.8.8.2');
  const put = (c, p, v) => fetch(base + '/api/doc?path=' + encodeURIComponent(p), { method: 'PUT', headers: { cookie: c.cookie, 'content-type': 'application/json' }, body: JSON.stringify(v) });
  assert.strictEqual((await put(f, 'session/reservations', { v: [{ id: 'R1' }, { id: 'R2' }] })).status, 200);
  // téléchargement manuel
  const r = await fetch(base + '/api/admin/sauvegarde', { headers: { cookie: s.cookie } });
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /attachment; filename="sauvegarde-chr-pms-\d{4}-\d\d-\d\d-\d\dh\d\d\.json"/);
  const txt = await r.text(), sv = JSON.parse(txt);
  assert.deepStrictEqual(sv.documents['session/reservations'].v.map((x) => x.id), ['R1', 'R2']);
  assert.ok(sv.comptes.some((c) => c.login === 'floriane'));
  assert.ok(!/"(hash|sel|pass)"/.test(txt), 'aucun mot de passe dans la sauvegarde');
  // interdit aux apprenties
  assert.strictEqual((await fetch(base + '/api/admin/sauvegarde', { headers: { cookie: f.cookie } })).status, 403);
  assert.strictEqual((await fetch(base + '/api/admin/sauvegardes', { headers: { cookie: f.cookie } })).status, 403);
  assert.strictEqual((await fetch(base + '/api/sauvegarde', { method: 'POST', headers: { cookie: f.cookie, 'x-chr': '1' } })).status, 403);
  // une réservation disparaît : sauvegarde automatique de l'état d'avant
  assert.strictEqual((await put(f, 'session/reservations', { v: [{ id: 'R1' }] })).status, 200);
  // avant réinitialisation (formatrice)
  const rr = await fetch(base + '/api/sauvegarde', { method: 'POST', headers: { cookie: s.cookie, 'x-chr': '1' } });
  assert.strictEqual(rr.status, 200);
  const l = (await (await fetch(base + '/api/admin/sauvegardes', { headers: { cookie: s.cookie } })).json()).sauvegardes;
  const ecr = l.find((x) => x.raison === 'ecrasement'), rei = l.find((x) => x.raison === 'reinitialisation');
  assert.ok(rei && rei.par === 'stephanie'); assert.ok(ecr && ecr.par === 'floriane');
  const d = await fetch(base + '/api/admin/sauvegardes/' + encodeURIComponent(ecr.fichier), { headers: { cookie: s.cookie } });
  assert.strictEqual(d.status, 200);
  assert.deepStrictEqual((await d.json()).documents['session/reservations'].v.map((x) => x.id), ['R1', 'R2']);
  assert.strictEqual(l.filter((x) => x.raison === 'ecrasement').length, 1);
  assert.strictEqual((await fetch(base + '/api/admin/sauvegardes/..%2Fcomptes.json', { headers: { cookie: s.cookie } })).status, 404);
});
test('réinitialisation réservée à la formatrice : jeton exigé pour effacer plusieurs réservations', async () => {
  const s = await login('stephanie', 'a', '10.7.7.1'), f = await login('floriane', 'b', '10.7.7.2');
  const H = { cookie: s.cookie, 'content-type': 'application/json', 'x-chr': '1' };
  await fetch(base + '/api/admin/comptes', { method: 'POST', headers: H, body: JSON.stringify({ login: 'romain2', nom: 'Romain', pass: 'secret1', role: 'gestionnaire' }) });
  const g = await login('romain2', 'secret1', '10.7.7.3');
  const put = (c, p, v, q) => fetch(base + '/api/doc?path=' + encodeURIComponent(p) + (q || ''), { method: 'PUT', headers: { cookie: c.cookie, 'content-type': 'application/json' }, body: JSON.stringify(v) });
  const ids = async () => (await (await fetch(base + '/api/doc?path=session/reservations', { headers: { cookie: s.cookie } })).json()).data.v.map((x) => x.id);
  assert.strictEqual((await put(f, 'session/reservations', { v: ['A', 'B', 'C', 'D', 'E'].map((id) => ({ id })) })).status, 200);
  // une apprentie, la gestionnaire ou même la formatrice sans jeton : refusé, rien ne change
  assert.strictEqual((await put(f, 'session/reservations', { v: [{ id: 'A' }] })).status, 409);
  assert.strictEqual((await put(g, 'session/reservations', { v: [{ id: 'A' }] })).status, 409);
  assert.strictEqual((await put(s, 'session/reservations', { v: [{ id: 'A' }] })).status, 409);
  assert.deepStrictEqual(await ids(), ['A', 'B', 'C', 'D', 'E']);
  // supprimer un seul dossier reste possible
  assert.strictEqual((await put(f, 'session/reservations', { v: ['A', 'B', 'C', 'D'].map((id) => ({ id })) })).status, 200);
  // la gestionnaire n'obtient pas de jeton
  assert.strictEqual((await fetch(base + '/api/sauvegarde', { method: 'POST', headers: { cookie: g.cookie, 'x-chr': '1' } })).status, 403);
  // la formatrice : sauvegarde + jeton, puis réinitialisation acceptée
  const d = await (await fetch(base + '/api/sauvegarde', { method: 'POST', headers: H, body: JSON.stringify({ raison: 'reinitialisation' }) })).json();
  assert.ok(d.jeton && d.fichier);
  assert.strictEqual((await put(f, 'session/reservations', { v: [{ id: 'Z' }] }, '&reset=' + d.jeton)).status, 409, 'jeton personnel');
  assert.strictEqual((await put(s, 'session/reservations', { v: [{ id: 'Z' }] }, '&reset=' + d.jeton)).status, 200);
  assert.deepStrictEqual(await ids(), ['Z']);
  // journal : la gestionnaire ne peut plus écrire (effacer) celui des autres, la formatrice oui
  assert.strictEqual((await put(g, 'journal/floriane', { v: [] })).status, 403);
  assert.strictEqual((await put(g, 'journal/romain2', { v: [] })).status, 200);
  assert.strictEqual((await put(s, 'journal/floriane', { v: [] })).status, 200);
  const j = await (await fetch(base + '/api/sauvegarde', { method: 'POST', headers: H, body: JSON.stringify({ raison: 'journal' }) })).json();
  assert.ok(j.fichier.includes('_journal_') && !j.jeton);
});
test('journal des manipulations : rangé au nom du compte connecté, lu par la formatrice seule', async () => {
  const s = await login('stephanie', 'a', '10.6.6.1');
  await fetch(base + '/api/admin/comptes', { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json', 'x-chr': '1' }, body: JSON.stringify({ nom: 'Léa', login: 'lea', pass: 'secret2' }) });
  const f = await login('lea', 'secret2', '10.6.6.2'); assert.strictEqual(f.status, 303);
  const ev = [{ t: Date.now(), h: '10:00:00', j: 'Lun 14/12', a: '🛎️ Check-in — n° 1 · TEST', id: '1', s: 'Séance commune' }];
  const r = await fetch(base + '/api/journal', { method: 'POST', headers: { cookie: f.cookie, 'content-type': 'application/json', 'x-chr': '1' }, body: JSON.stringify({ ev }) });
  assert.strictEqual(r.status, 200); assert.strictEqual((await r.json()).cle, 'lea');
  const lu = await (await fetch(base + '/api/doc?path=journal/lea', { headers: { cookie: s.cookie } })).json();
  assert.ok(lu.exists); assert.strictEqual(lu.data.v.at(-1).a, ev[0].a);
  const rs = await fetch(base + '/api/journal', { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json', 'x-chr': '1' }, body: JSON.stringify({ ev }) });
  assert.strictEqual((await rs.json()).cle, 'formatrice');
  assert.strictEqual((await fetch(base + '/api/doc?path=journal/formatrice', { headers: { cookie: f.cookie } })).status, 403);
});
test('terminal de paiement : demande de la réceptionniste, réponse de la formatrice seule', async () => {
  const s = await login('stephanie', 'a', '10.5.5.1');
  await fetch(base + '/api/admin/comptes', { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json', 'x-chr': '1' }, body: JSON.stringify({ nom: 'Maé', login: 'mae', pass: 'secret3' }) });
  const a = await login('mae', 'secret3', '10.5.5.2');
  const h = (c) => ({ cookie: c, 'content-type': 'application/json', 'x-chr': '1' });
  let r = await fetch(base + '/api/tpe/demande', { method: 'POST', headers: h(a.cookie), body: JSON.stringify({ resId: '1', client: 'M. TEST', room: '101', montant: 30, moyen: 'Espèces' }) });
  assert.strictEqual(r.status, 200); const d = (await r.json()).demande; assert.strictEqual(d.statut, 'attente');
  r = await fetch(base + '/api/tpe/reponse', { method: 'POST', headers: h(a.cookie), body: JSON.stringify({ id: d.id, statut: 'remis', donne: 50 }) });
  assert.strictEqual(r.status, 403);
  r = await fetch(base + '/api/tpe/reponse', { method: 'POST', headers: h(s.cookie), body: JSON.stringify({ id: d.id, statut: 'remis', donne: 50 }) });
  assert.strictEqual((await r.json()).demande.donne, 50);
  r = await fetch(base + '/api/tpe/appliquer', { method: 'POST', headers: h(a.cookie), body: JSON.stringify({ id: d.id, rendu: 20 }) });
  assert.strictEqual((await r.json()).demande.rendu, 20);
  assert.strictEqual((await fetch(base + '/api/doc?path=tpe/demandes', { method: 'PUT', headers: h(a.cookie), body: '{"v":[]}' })).status, 403);
});
test('facture imprimée ou envoyée : avis lisible par la formatrice seule', async () => {
  const s = await login('stephanie', 'a', '10.4.4.1'); const a = await login('mae', 'secret3', '10.4.4.2');
  const h = (c) => ({ cookie: c, 'content-type': 'application/json', 'x-chr': '1' });
  const r = await fetch(base + '/api/facture', { method: 'POST', headers: h(a.cookie), body: JSON.stringify({ mode: 'mail', resId: '1', email: 'x@exemple.fr', objet: 'Facture', message: 'Bonjour' }) });
  assert.strictEqual(r.status, 200);
  const lu = await (await fetch(base + '/api/doc?path=fact/envois', { headers: { cookie: s.cookie } })).json();
  assert.strictEqual(lu.data.v.at(-1).email, 'x@exemple.fr');
  assert.strictEqual((await fetch(base + '/api/doc?path=fact/envois', { headers: { cookie: a.cookie } })).status, 403);
});
