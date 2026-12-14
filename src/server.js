/* CHR PMS — Les Trois Sources : serveur de la session de formation.
   Sert le simulateur PMS aux comptes de la formation, partage l'état entre les postes connectés,
   et donne à la formatrice une page d'administration (comptes, accès, connexions).
   Aucune dépendance : Node 22+ uniquement. */
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { creer: creerComptes } = require('./comptes');
const { creer: creerSauvegardes } = require('./sauvegardes');

const PORT = Number(process.env.PORT) || 3000;
/* Dossier des données (comptes, sessions, état partagé). Sur Render, le disque permanent est monté sur /var/data :
   on l'utilise même si la variable DATA_DIR n'est pas définie, sinon les comptes seraient effacés à chaque mise à jour. */
const DISQUE = '/var/data';
function ecrivable(d) { try { fs.accessSync(d, fs.constants.W_OK); return true; } catch { return false; } }
let DATA_DIR = process.env.DATA_DIR || (fs.existsSync(DISQUE) && ecrivable(DISQUE) ? DISQUE : path.join(__dirname, '..', 'data'));
const PUBLIC = path.join(__dirname, '..', 'public');
const PROD = process.env.NODE_ENV === 'production';
try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.accessSync(DATA_DIR, fs.constants.W_OK); }
catch (e) {
  const repli = path.join(__dirname, '..', 'data');
  console.warn(`[chr-pms] ${DATA_DIR} inaccessible (${e.code}) : disque absent ? Données gardées dans ${repli}, perdues au prochain redémarrage.`);
  DATA_DIR = repli; fs.mkdirSync(DATA_DIR, { recursive: true });
}
const PERMANENT = !DATA_DIR.startsWith(path.join(__dirname, '..'));
if (!PERMANENT && PROD) console.warn(`[chr-pms] ATTENTION : données dans ${DATA_DIR}, effacées à chaque mise à jour. Brancher un disque sur /var/data.`);
console.log(`[chr-pms] données enregistrées dans ${DATA_DIR}${PERMANENT ? ' (disque permanent)' : ''}`);
const comptes = creerComptes(DATA_DIR);

/* ---------- sessions de connexion (cookie) ---------- */
const SESS_FILE = path.join(DATA_DIR, 'sessions.json');
let sessions = {};
try { sessions = JSON.parse(fs.readFileSync(SESS_FILE, 'utf8')); } catch { sessions = {}; }
const SESS_MAX = 1000 * 60 * 60 * 24 * 14; // 14 jours
let timerSess = null;
function sauverSessions() { clearTimeout(timerSess); timerSess = setTimeout(() => { try { fs.writeFileSync(SESS_FILE, JSON.stringify(sessions)); } catch (e) { console.error(e); } }, 300); }
function lireCookie(req, nom) {
  const m = (req.headers.cookie || '').split(/;\s*/).find((s) => s.startsWith(nom + '='));
  return m ? decodeURIComponent(m.slice(nom.length + 1)) : null;
}
function moiDe(req) {
  const t = lireCookie(req, 'chrpms');
  const s = t && sessions[t];
  if (!s || Date.now() - s.t > SESS_MAX) return null;
  if (!comptes.actif(s.login)) return null;
  const c = comptes.trouver(s.login) || (comptes.estProprio(s.login) ? { login: s.login, nom: 'Stéphanie' } : null);
  if (!c) return null;
  if (!s.vu || Date.now() - s.vu > 60000) { s.vu = Date.now(); comptes.vu(s.login); sauverSessions(); }
  const admin = comptes.estProprio(c.login);
  /* « proprio » = droits de formatrice dans le PMS (formatrice ou gestionnaire) ; « admin » = la formatrice seule (administration des comptes) */
  return { login: c.login, nom: c.nom, proprio: admin || comptes.estGestionnaire(c.login), admin, jeton: t };
}
function fermerSessionsDe(login) {
  let n = 0;
  for (const [t, s] of Object.entries(sessions)) if (s.login === login) { delete sessions[t]; n++; }
  sauverSessions();
  for (const [id, c] of clients) if (c.login === login) { envoyer(c.res, 'deconnexion', {}); c.res.end(); clients.delete(id); }
  diffuserPresents();
  return n;
}

/* ---------- documents partagés ---------- */
const DOCS_FILE = path.join(DATA_DIR, 'docs.json');
let docs = {};
try { docs = JSON.parse(fs.readFileSync(DOCS_FILE, 'utf8')); } catch { docs = {}; }
let timerSauve = null;
function sauverDocs() {
  clearTimeout(timerSauve);
  timerSauve = setTimeout(() => {
    const tmp = DOCS_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(docs), (e) => { if (e) return console.error(e); fs.rename(tmp, DOCS_FILE, (e2) => e2 && console.error(e2)); });
  }, 400);
}
const CHEMIN_OK = /^[a-z0-9_-]{1,40}\/[a-z0-9_.-]{1,60}$/i;

/* ---------- sauvegardes (toutes les données + comptes sans mots de passe) ---------- */
const sauvegardes = creerSauvegardes(DATA_DIR, () => docs, () => comptes.tous());
/* Filet de sécurité : si une écriture fait disparaître des réservations de la séance commune
   (réinitialisation, poste qui renvoie un état périmé…), on photographie d'abord l'état actuel. */
function idsReservations(doc) { const v = doc && doc.v; return Array.isArray(v) ? v.map((r) => r && r.id).filter(Boolean) : []; }
/* Réinitialisation : réservée à la formatrice. Elle reçoit un jeton valable 2 minutes, après la sauvegarde. */
const JETONS_RESET = new Map(); // jeton -> { login, exp }
const SEUIL_EFFACEMENT = 3;     // au-delà, une écriture qui fait disparaître des réservations exige le jeton
function jetonValide(j, qui) {
  const x = j && JETONS_RESET.get(j);
  if (!x) return false;
  if (Date.now() > x.exp) { JETONS_RESET.delete(j); return false; }
  return x.login === qui.login && !!qui.admin;
}
/* Renvoie un message d'erreur si l'écriture est refusée, sinon null. */
function avantEcriture(chemin, nouveau, qui, jeton) {
  if (chemin !== 'session/reservations' || !docs[chemin]) return null;
  const garde = new Set(idsReservations(nouveau));
  const perdues = idsReservations(docs[chemin]).filter((id) => !garde.has(id));
  if (!perdues.length) return null;
  if (jetonValide(jeton, qui)) return null; // réinitialisation confirmée : déjà sauvegardée juste avant
  if (perdues.length >= SEUIL_EFFACEMENT) {
    console.warn(`[chr-pms] écriture REFUSÉE : ${qui.login} aurait retiré ${perdues.length} réservations de la séance commune (${perdues.slice(0, 10).join(', ')})`);
    return 'Seule la formatrice peut réinitialiser la séance commune.';
  }
  console.log(`[chr-pms] ${perdues.length} réservation(s) retirée(s) de la séance commune par ${qui.login} : ${perdues.join(', ')}`);
  sauvegardes.enregistrerSiBesoin('ecrasement', qui.login, 60 * 1000);
  return null;
}

/* ---------- examens individuels ----------
   « session/… » = la séance commune, partagée par tous les postes.
   « exam-<clé>/… » = la copie d'examen d'une participante : elle seule et la formatrice la lisent et l'écrivent.
   « session/examens » = la liste des participantes en examen : seule la formatrice la modifie.
   Une participante en examen ne peut plus écrire dans la séance commune. */
function cleNom(nom) {
  return String(nom || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
function enExamen(nom) { const l = docs['session/examens'] && docs['session/examens'].v && docs['session/examens'].v.liste; return !!(l && l[cleNom(nom)]); }
function peutLire(chemin, qui) {
  /* Journal des manipulations : chaque participante lit et complète le sien ; la formatrice lit tout. */
  if (chemin.startsWith('journal/')) return !!qui.proprio || chemin.slice(8) === qui.login;
  if (chemin.startsWith('fact/')) return !!qui.proprio; /* factures imprimées ou envoyées : vues par la formatrice */
  if (!chemin.startsWith('exam-')) return true;
  return qui.proprio || chemin.slice(5, chemin.indexOf('/')) === cleNom(qui.nom);
}
function peutEcrire(chemin, qui) {
  if (chemin === 'session/examens') return !!qui.proprio;
  /* Journal : chacune complète le sien ; seule la formatrice (admin) peut écrire celui des autres (l'effacer). */
  if (chemin.startsWith('journal/')) return chemin.slice(8) === qui.login || !!qui.admin;
  if (chemin.startsWith('tpe/') || chemin.startsWith('fact/')) return false; /* terminal de paiement : seulement par /api/tpe/... */
  if (chemin.startsWith('session/') && !qui.proprio && enExamen(qui.nom)) return false;
  return peutLire(chemin, qui);
}

/* ---------- temps réel (Server-Sent Events) ---------- */
const clients = new Map(); // id -> { res, login, nom, presence, depuis }
function envoyer(res, type, data) { res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); }
function diffuser(type, data, sauf) { for (const [id, c] of clients) if (id !== sauf && (type !== 'doc' || peutLire(data.path, c))) envoyer(c.res, type, data); }
function listePresents() { return [...clients.entries()].map(([id, c]) => ({ peer: id, by: c.login, presence: c.presence || {} })); }
function diffuserPresents() { const l = listePresents(); for (const c of clients.values()) envoyer(c.res, 'peers', { peers: l }); }
setInterval(() => { for (const c of clients.values()) c.res.write(': ping\n\n'); }, 25000).unref();

/* ---------- utilitaires HTTP ---------- */
const ESSAIS = new Map();
function trop(req) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  const e = ESSAIS.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - e.t > 15 * 60 * 1000) { e.n = 0; e.t = Date.now(); }
  e.n++; ESSAIS.set(ip, e);
  return e.n > 20;
}
function corps(req, max) {
  return new Promise((ok, ko) => {
    let n = 0; const morceaux = [];
    req.on('data', (b) => { n += b.length; if (n > max) { ko(new Error('trop gros')); req.destroy(); } else morceaux.push(b); });
    req.on('end', () => ok(Buffer.concat(morceaux).toString('utf8')));
    req.on('error', ko);
  });
}
const SECU = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };
function repondre(res, code, type, txt, extra) { res.writeHead(code, { 'Content-Type': type, ...SECU, ...(extra || {}) }); res.end(txt); }
function json(res, code, obj) { repondre(res, code, 'application/json; charset=utf-8', JSON.stringify(obj), { 'Cache-Control': 'no-store' }); }
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function pageConnexion(msg) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connexion — CHR PMS</title><link rel="icon" href="/logo.png">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f2742;font:15px system-ui,-apple-system,Segoe UI,sans-serif;color:#1c2430}
.box{background:#fff;border-radius:16px;padding:32px 30px;width:min(360px,90vw);box-shadow:0 20px 60px rgba(0,0,0,.35);border-top:5px solid #c9a24a}
h1{font-size:20px;margin:14px 0 4px}p{margin:0 0 18px;color:#5b6573;font-size:13.5px}label{display:block;font-weight:600;font-size:13px;margin:12px 0 4px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cfd6e0;border-radius:8px;font:inherit}
button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:8px;background:#0f2742;color:#fff;font:inherit;font-weight:700;cursor:pointer}
.err{background:#fde2e2;color:#9b1c1c;border-radius:8px;padding:8px 10px;font-size:13px;margin-top:10px}img{height:46px}</style></head>
<body><form class="box" method="post" action="/login"><img src="/logo.png" alt="CHR Solution"><h1>Les Trois Sources</h1><p>Simulateur PMS — formation réception. Connectez-vous avec l'identifiant donné par votre formatrice.</p>
<label for="l">Identifiant</label><input id="l" name="login" autocomplete="username" required autofocus>
<label for="p">Mot de passe</label><input id="p" name="pass" type="password" autocomplete="current-password" required>
${msg ? `<div class="err">${esc(msg)}</div>` : ''}<button type="submit">Se connecter</button></form></body></html>`;
}

let PMS_HTML = null;
/* Version du PMS : change à chaque mise en ligne. Un poste resté sur une ancienne page le voit et demande de recharger. */
function versionPms() {
  return crypto.createHash('sha1').update(fs.readFileSync(path.join(PUBLIC, 'pms.html'))).update(fs.readFileSync(path.join(PUBLIC, 'shim.js'))).digest('hex').slice(0, 10);
}
let VERSION = versionPms();
function pms() {
  if (!PMS_HTML || !PROD) {
    if (!PROD) VERSION = versionPms();
    PMS_HTML = fs.readFileSync(path.join(PUBLIC, 'pms.html'), 'utf8').replace('<head>', `<head><script>window.__CHR_VER=${JSON.stringify(VERSION)};</script><script src="/shim.js"></script>`);
  }
  return PMS_HTML;
}

/* ---------- administration (formatrice uniquement) ---------- */
function etatConnexions() {
  const enLigne = {};
  for (const c of clients.values()) enLigne[c.login] = (enLigne[c.login] || 0) + 1;
  const ouvertes = {};
  for (const s of Object.values(sessions)) if (Date.now() - s.t <= SESS_MAX) ouvertes[s.login] = (ouvertes[s.login] || 0) + 1;
  return comptes.tous().map((c) => ({ ...c, postes: enLigne[c.login] || 0, sessions: ouvertes[c.login] || 0 }));
}
async function routeAdmin(req, res, url, moi) {
  if (!moi.admin) return json(res, 403, { erreur: 'Réservé à la formatrice.' });
  if (req.method !== 'GET' && req.headers['x-chr'] !== '1') return json(res, 403, { erreur: 'requête refusée' });
  const p = url.pathname;
  try {
    if (p === '/api/admin/comptes' && req.method === 'GET') return json(res, 200, { comptes: etatConnexions(), permanent: PERMANENT });
    /* Sauvegardes : télécharger l'état actuel, voir et télécharger les sauvegardes automatiques */
    if (p === '/api/admin/sauvegarde' && req.method === 'GET') {
      const c = sauvegardes.contenu('manuelle', moi.login);
      console.log(`[chr-pms] sauvegarde téléchargée par ${moi.login}`);
      return repondre(res, 200, 'application/json; charset=utf-8', JSON.stringify(c, null, 1),
        { 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${sauvegardes.nomTelechargement(c.date)}"` });
    }
    if (p === '/api/admin/sauvegardes' && req.method === 'GET') return json(res, 200, { sauvegardes: sauvegardes.liste(), permanent: PERMANENT });
    const ms = p.match(/^\/api\/admin\/sauvegardes\/([0-9A-Za-z_.-]{1,120}\.json\.gz)$/);
    if (ms && req.method === 'GET') {
      const b = sauvegardes.lire(ms[1]);
      if (!b) return json(res, 404, { erreur: 'Sauvegarde introuvable.' });
      const info = sauvegardes.liste().find((x) => x.fichier === ms[1]);
      return repondre(res, 200, 'application/json; charset=utf-8', b,
        { 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${sauvegardes.nomTelechargement(info && info.date).replace('.json', '-' + (info ? info.raison : 'auto') + '.json')}"` });
    }
    if (p === '/api/admin/comptes' && req.method === 'POST') {
      const b = JSON.parse(await corps(req, 4096));
      const login = comptes.ajouter(b);
      console.log(`[chr-pms] compte créé : ${login}`);
      return json(res, 201, { ok: true, login });
    }
    const m = p.match(/^\/api\/admin\/comptes\/([a-z0-9._-]{2,30})(\/deconnecter)?$/);
    if (m) {
      const login = m[1];
      if (m[2] && req.method === 'POST') return json(res, 200, { ok: true, fermees: fermerSessionsDe(login) });
      if (req.method === 'PATCH') {
        const b = JSON.parse(await corps(req, 4096));
        comptes.modifier(login, b);
        if (b.actif === false || b.pass !== undefined || b.role !== undefined) fermerSessionsDe(login);
        console.log(`[chr-pms] compte modifié : ${login}${b.actif === false ? ' (désactivé)' : ''}${b.pass !== undefined ? ' (mot de passe changé)' : ''}${b.role !== undefined ? ' (rôle : ' + b.role + ')' : ''}`);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'DELETE') { fermerSessionsDe(login); comptes.supprimer(login); console.log(`[chr-pms] compte supprimé : ${login}`); return json(res, 200, { ok: true }); }
    }
    return json(res, 404, { erreur: 'Introuvable' });
  } catch (e) {
    return json(res, 400, { erreur: e.message || 'Erreur' });
  }
}

/* ---------- routes ---------- */
const serveur = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (p === '/sante') return repondre(res, 200, 'text/plain', 'ok');
    if (p === '/logo.png' || p === '/shim.js') {
      return repondre(res, 200, p.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'image/png', fs.readFileSync(path.join(PUBLIC, p.slice(1))), { 'Cache-Control': 'no-cache' });
    }
    if (p === '/login' && req.method === 'GET') return repondre(res, 200, 'text/html; charset=utf-8', pageConnexion());
    if (p === '/login' && req.method === 'POST') {
      if (trop(req)) return repondre(res, 429, 'text/html; charset=utf-8', pageConnexion('Trop de tentatives : réessayez dans 15 minutes.'));
      const f = new URLSearchParams(await corps(req, 4096));
      const r = comptes.authentifier(f.get('login'), f.get('pass'));
      if (!r.ok) {
        console.warn(`[chr-pms] connexion refusée : ${r.raison}`);
        return repondre(res, 401, 'text/html; charset=utf-8', pageConnexion(r.desactive ? 'Ce compte est désactivé : adressez-vous à votre formatrice.' : 'Identifiant ou mot de passe incorrect.'));
      }
      const t = crypto.randomBytes(32).toString('hex');
      sessions[t] = { login: r.compte.login, t: Date.now(), vu: Date.now() }; sauverSessions(); comptes.vu(r.compte.login);
      console.log(`[chr-pms] connexion : ${r.compte.login}`);
      res.writeHead(303, { Location: '/', 'Set-Cookie': `chrpms=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESS_MAX / 1000}${PROD ? '; Secure' : ''}`, ...SECU });
      return res.end();
    }
    if (p === '/logout') {
      const t = lireCookie(req, 'chrpms'); if (t) { delete sessions[t]; sauverSessions(); }
      res.writeHead(303, { Location: '/login', 'Set-Cookie': 'chrpms=; Path=/; Max-Age=0', ...SECU }); return res.end();
    }

    const moi = moiDe(req);
    if (!moi) {
      if (p.startsWith('/api/')) return json(res, 401, { erreur: 'non connecté' });
      res.writeHead(303, { Location: '/login', ...SECU }); return res.end();
    }

    if (p === '/' || p === '/index.html') return repondre(res, 200, 'text/html; charset=utf-8', pms(), { 'Cache-Control': 'no-store' });
    if (p === '/admin') {
      if (!moi.admin) { res.writeHead(303, { Location: '/', ...SECU }); return res.end(); }
      return repondre(res, 200, 'text/html; charset=utf-8', fs.readFileSync(path.join(PUBLIC, 'admin.html')), { 'Cache-Control': 'no-store' });
    }
    if (p.startsWith('/api/admin/')) return routeAdmin(req, res, url, moi);
    /* Feuilles imprimables (formation) : réservées aux comptes connectés, fichiers HTML fixes dans public/feuilles/. */
    if (p.startsWith('/feuilles/') && p.endsWith('.html')) {
      const nom = path.basename(p);
      const fichier = path.join(PUBLIC, 'feuilles', nom);
      if (nom !== p.slice('/feuilles/'.length) || !fs.existsSync(fichier)) return repondre(res, 404, 'text/plain; charset=utf-8', 'Introuvable');
      return repondre(res, 200, 'text/html; charset=utf-8', fs.readFileSync(fichier), { 'Cache-Control': 'no-cache' });
    }
    /* Avant une réinitialisation ou l'effacement du journal : sauvegarde. Réservé à la formatrice (pas aux gestionnaires). */
    if (p === '/api/sauvegarde' && req.method === 'POST') {
      if (!moi.admin) return json(res, 403, { erreur: 'Réservé à la formatrice.' });
      if (req.headers['x-chr'] !== '1') return json(res, 403, { erreur: 'requête refusée' });
      let b = {}; try { b = JSON.parse((await corps(req, 1024)) || '{}'); } catch { b = {}; }
      const raison = b.raison === 'journal' ? 'journal' : 'reinitialisation';
      let fichier;
      try { fichier = sauvegardes.enregistrer(raison, moi.login); }
      catch (e) { console.error(e); return json(res, 500, { erreur: 'Sauvegarde impossible.' }); }
      const r = { ok: true, fichier };
      if (raison === 'reinitialisation') {
        r.jeton = crypto.randomBytes(16).toString('hex');
        JETONS_RESET.set(r.jeton, { login: moi.login, exp: Date.now() + 2 * 60 * 1000 });
        console.log(`[chr-pms] réinitialisation de la séance commune par ${moi.login} (sauvegarde ${fichier})`);
      }
      return json(res, 200, r);
    }
    if (p === '/api/me') {
      return json(res, 200, { id: 'u_' + moi.login, login: moi.login, nom: moi.nom, proprio: moi.proprio, admin: moi.admin,
        comptes: comptes.tous().filter((c) => c.actif || c.proprio).map((c) => ({ login: c.login, nom: c.nom, proprio: c.proprio, role: c.role })) });
    }

    if (p === '/api/doc') {
      const chemin = url.searchParams.get('path') || '';
      if (!CHEMIN_OK.test(chemin)) return json(res, 400, { erreur: 'chemin' });
      if (!peutLire(chemin, moi)) return json(res, 403, { erreur: 'examen' });
      if (req.method === 'GET') return json(res, 200, docs[chemin] ? { exists: true, data: docs[chemin] } : { exists: false });
      if (req.method === 'PUT') {
        if (!peutEcrire(chemin, moi)) return json(res, 403, { erreur: 'examen' });
        let v; try { v = JSON.parse(await corps(req, 8 * 1024 * 1024)); } catch { return json(res, 400, { erreur: 'corps' }); }
        const refus = avantEcriture(chemin, v, moi, url.searchParams.get('reset'));
        if (refus) return json(res, 409, { erreur: refus });
        docs[chemin] = v; sauverDocs();
        diffuser('doc', { path: chemin, data: v }, url.searchParams.get('peer'));
        return json(res, 200, { ok: true });
      }
    }
    /* Journal des manipulations : le poste envoie ses manipulations, le serveur les range au nom du compte connecté
       (la formatrice sous « formatrice »), les enregistre et les diffuse aussitôt. Aucun poste ne peut écrire au nom d'un autre. */
    if (p === '/api/journal' && req.method === 'POST') {
      let b; try { b = JSON.parse(await corps(req, 256 * 1024)); } catch { return json(res, 400, { erreur: 'corps' }); }
      const cle = moi.admin ? 'formatrice' : moi.login, chemin = 'journal/' + cle;
      if (!CHEMIN_OK.test(chemin)) return json(res, 400, { erreur: 'chemin' });
      const ev = (Array.isArray(b && b.ev) ? b.ev : []).slice(0, 200).filter((e) => e && typeof e.a === 'string').map((e) => ({
        t: Number(e.t) || Date.now(), h: String(e.h || '').slice(0, 8), j: String(e.j || '').slice(0, 24), a: e.a.slice(0, 400),
        id: e.id ? String(e.id).slice(0, 40) : null, s: String(e.s || '').slice(0, 30) }));
      if (!ev.length) return json(res, 200, { ok: true, cle, n: 0 });
      const avant = docs[chemin] && Array.isArray(docs[chemin].v) ? docs[chemin].v : [];
      docs[chemin] = { v: avant.concat(ev).slice(-600), maj: Date.now() }; sauverDocs();
      diffuser('doc', { path: chemin, data: docs[chemin] });
      console.log(`[chr-pms] journal : ${cle} +${ev.length}`);
      return json(res, 200, { ok: true, cle, n: ev.length });
    }
    /* Terminal de paiement simulé : la réceptionniste envoie une demande, la formatrice répond
       (carte : acceptée, refusée ou carte muette ; espèces et ANCV : montant remis), puis le poste
       de la réceptionniste enregistre le règlement et signale la monnaie rendue. */
    /* Facture imprimée ou envoyée par e-mail (simulation) : la formatrice reçoit un avis pour vérifier. */
    if (p === '/api/facture' && req.method === 'POST') {
      let b; try { b = JSON.parse(await corps(req, 16 * 1024)); } catch { return json(res, 400, { erreur: 'corps' }); }
      const t = (x, n) => String(x == null ? '' : x).slice(0, n);
      const mode = b.mode === 'mail' ? 'mail' : 'print';
      const e = { id: crypto.randomBytes(6).toString('hex'), t: Date.now(), login: moi.login, nom: moi.nom, mode, lang: /^[a-z]{2}$/.test(String(b.lang || '')) ? b.lang : 'fr', resId: t(b.resId, 40), folio: t(b.folio || '1', 4),
        numero: t(b.numero, 30), room: t(b.room, 10), client: t(b.client, 120), total: Number(b.total) || 0,
        email: mode === 'mail' ? t(b.email, 120) : '', objet: mode === 'mail' ? t(b.objet, 200) : '', message: mode === 'mail' ? t(b.message, 3000) : '' };
      const doc = docs['fact/envois'] && Array.isArray(docs['fact/envois'].v) ? docs['fact/envois'].v : [];
      docs['fact/envois'] = { v: doc.concat([e]).slice(-100), maj: Date.now() }; sauverDocs();
      diffuser('doc', { path: 'fact/envois', data: docs['fact/envois'] });
      console.log(`[chr-pms] facture : ${mode} ${e.numero || 'pro forma'} (${moi.login})`);
      return json(res, 200, { ok: true });
    }
    if (p.startsWith('/api/tpe/') && req.method === 'POST') {
      let b; try { b = JSON.parse(await corps(req, 16 * 1024)); } catch { return json(res, 400, { erreur: 'corps' }); }
      const doc = docs['tpe/demandes'] && Array.isArray(docs['tpe/demandes'].v) ? docs['tpe/demandes'] : { v: [] };
      const trouve = (id) => doc.v.find((x) => x.id === String(id || ''));
      const num = (x) => Math.round(Number(x) * 100) / 100;
      const action = p.slice('/api/tpe/'.length);
      let d;
      if (action === 'demande') {
        const montant = num(b.montant), moyen = ['Carte bancaire', 'Espèces', 'ANCV'].includes(b.moyen) ? b.moyen : null;
        if (!moyen || !(montant > 0) || montant > 100000) return json(res, 400, { erreur: 'montant ou moyen' });
        d = { id: crypto.randomBytes(6).toString('hex'), t: Date.now(), login: moi.login, nom: moi.nom, resId: String(b.resId || '').slice(0, 40),
          client: String(b.client || '').slice(0, 80), room: String(b.room || '').slice(0, 10), folio: String(b.folio || '1').slice(0, 4),
          montant, moyen, statut: 'attente', donne: null, rendu: null, applique: false };
        doc.v = doc.v.filter((x) => Date.now() - x.t < 12 * 3600 * 1000).concat([d]).slice(-200);
      } else if (action === 'reponse') {
        if (!moi.proprio) return json(res, 403, { erreur: 'Réservé à la formatrice.' });
        d = trouve(b.id); if (!d || d.statut !== 'attente') return json(res, 409, { erreur: 'demande déjà traitée' });
        const statut = ['valide', 'refuse', 'muette', 'remis'].includes(b.statut) ? b.statut : null;
        if (!statut) return json(res, 400, { erreur: 'statut' });
        if (statut === 'remis') { const donne = num(b.donne); if (!(donne > 0)) return json(res, 400, { erreur: 'montant remis' }); d.donne = donne; }
        d.statut = statut; d.repondu = Date.now(); d.par = moi.nom;
      } else if (action === 'appliquer' || action === 'annuler') {
        d = trouve(b.id); if (!d || (d.login !== moi.login && !moi.proprio)) return json(res, 404, { erreur: 'demande' });
        if (action === 'annuler') { if (d.statut !== 'attente') return json(res, 409, { erreur: 'déjà traitée' }); d.statut = 'annulee'; }
        else { d.applique = true; if (b.rendu != null) d.rendu = num(b.rendu); if (b.trop != null) d.trop = num(b.trop); }
      } else return json(res, 404, { erreur: 'action' });
      docs['tpe/demandes'] = { v: doc.v, maj: Date.now() }; sauverDocs();
      diffuser('doc', { path: 'tpe/demandes', data: docs['tpe/demandes'] });
      console.log(`[chr-pms] terminal : ${action} ${d.moyen} ${d.montant} € (${d.login}) → ${d.statut}`);
      return json(res, 200, { ok: true, demande: d });
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...SECU });
      const id = crypto.randomBytes(8).toString('hex');
      clients.set(id, { res, login: moi.login, nom: moi.nom, proprio: !!moi.proprio, presence: {}, depuis: Date.now() });
      envoyer(res, 'hello', { peer: id, ver: VERSION });
      diffuserPresents();
      req.on('close', () => { clients.delete(id); diffuserPresents(); });
      return;
    }
    if (p === '/api/presence' && req.method === 'POST') {
      let b; try { b = JSON.parse(await corps(req, 8192)); } catch { return json(res, 400, { erreur: 'corps' }); }
      const c = clients.get(String(b.peer || ''));
      if (!c || c.login !== moi.login) return json(res, 404, { erreur: 'poste' });
      c.presence = { ...c.presence, ...(b.patch || {}) };
      for (const k of Object.keys(c.presence)) if (c.presence[k] === null) delete c.presence[k];
      diffuserPresents();
      return json(res, 200, { ok: true });
    }
    return repondre(res, 404, 'text/plain; charset=utf-8', 'Introuvable');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) repondre(res, 500, 'text/plain; charset=utf-8', 'Erreur serveur');
  }
});
serveur.listen(PORT, () => {
  const l = comptes.tous();
  console.log(`[chr-pms] en ligne sur le port ${PORT} — ${l.length} compte(s) : ${l.map((c) => c.login + (c.actif ? '' : ' (désactivé)')).join(', ')}`);
});
module.exports = serveur;
