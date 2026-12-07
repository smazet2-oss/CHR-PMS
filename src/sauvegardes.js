/* Sauvegardes de la formation : une photo de toutes les données (séance commune, copies d'examen, journaux)
   et de la liste des comptes, SANS mots de passe ni sessions de connexion.
   - Gardées dans DATA_DIR/sauvegardes, compressées (.json.gz) pour ménager le disque.
   - Les plus anciennes sont supprimées au-delà de MAX fichiers ou de MAX_OCTETS au total.
   Seul ce dossier est nettoyé : les données elles-mêmes ne sont jamais effacées ici. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const MAX = 30;
const MAX_OCTETS = 300 * 1024 * 1024;
const NOM_OK = /^[0-9A-Za-z_.-]{1,120}\.json\.gz$/;
const RAISONS = {
  manuelle: 'Téléchargée depuis l’administration',
  reinitialisation: 'Avant une réinitialisation de la simulation',
  ecrasement: 'Avant la disparition de réservations de la séance commune',
  quotidienne: 'Sauvegarde automatique du jour',
  journal: 'Avant l’effacement du journal des manipulations',
};

/* Date et heure de Paris, pour les noms de fichiers et l'affichage */
function heureParis(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { jour: `${p.year}-${p.month}-${p.day}`, heure: `${p.hour}h${p.minute}`, sec: p.second };
}

function creer(dataDir, lireDocs, lireComptes) {
  const dossier = path.join(dataDir, 'sauvegardes');
  fs.mkdirSync(dossier, { recursive: true });
  const derniere = {}; // raison -> horodatage de la dernière sauvegarde

  function contenu(raison, par) {
    return {
      application: 'CHR PMS — Les Trois Sources',
      format: 1,
      date: new Date().toISOString(),
      raison, explication: RAISONS[raison] || raison, par: par || null,
      remarque: 'Comptes sans mots de passe. Les données de la formation sont fictives.',
      comptes: lireComptes(),
      documents: lireDocs(),
    };
  }

  function liste() {
    let noms = [];
    try { noms = fs.readdirSync(dossier).filter((n) => NOM_OK.test(n)); } catch { return []; }
    return noms.map((n) => {
      const st = fs.statSync(path.join(dossier, n));
      const m = n.match(/_([a-z]+)(?:_([a-z0-9._-]+))?\.json\.gz$/);
      const raison = m ? m[1] : '';
      return { fichier: n, date: st.mtime.toISOString(), raison, explication: RAISONS[raison] || raison, par: m && m[2] ? m[2] : null, taille: st.size };
    }).sort((a, b) => b.fichier.localeCompare(a.fichier));
  }

  function nettoyer() {
    const l = liste(); let total = 0;
    l.forEach((s, i) => {
      total += s.taille;
      if (i >= MAX || (i > 0 && total > MAX_OCTETS)) { try { fs.unlinkSync(path.join(dossier, s.fichier)); } catch (e) { console.error(e); } }
    });
  }

  /* Écrit une sauvegarde sur le disque et renvoie son nom de fichier */
  function enregistrer(raison, par) {
    const d = new Date(), h = heureParis(d);
    const qui = par ? '_' + String(par).toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 30) : '';
    const nom = `${h.jour}_${h.heure.replace('h', '-')}-${h.sec}-${String(d.getMilliseconds()).padStart(3, '0')}_${raison}${qui}.json.gz`;
    const tmp = path.join(dossier, nom + '.tmp');
    fs.writeFileSync(tmp, zlib.gzipSync(JSON.stringify(contenu(raison, par))));
    fs.renameSync(tmp, path.join(dossier, nom));
    derniere[raison] = Date.now();
    if (raison === 'reinitialisation') derniere.ecrasement = Date.now(); // la réinitialisation qui suit est déjà couverte
    nettoyer();
    console.log(`[chr-pms] sauvegarde enregistrée : ${nom}`);
    return nom;
  }

  /* Même chose, mais pas plus d'une fois par « delai » pour une même raison (évite les rafales) */
  function enregistrerSiBesoin(raison, par, delai) {
    if (derniere[raison] && Date.now() - derniere[raison] < delai) return null;
    try { return enregistrer(raison, par); } catch (e) { console.error('[chr-pms] sauvegarde impossible', e); return null; }
  }

  /* Contenu décompressé d'une sauvegarde gardée, ou null */
  function lire(nom) {
    if (!NOM_OK.test(nom)) return null;
    try { return zlib.gunzipSync(fs.readFileSync(path.join(dossier, path.basename(nom)))); } catch { return null; }
  }

  function nomTelechargement(dateIso) {
    const h = heureParis(dateIso ? new Date(dateIso) : new Date());
    return `sauvegarde-chr-pms-${h.jour}-${h.heure}.json`;
  }

  /* Une sauvegarde par jour (heure de Paris), vérifiée toutes les heures */
  function quotidienne() {
    const aujourdhui = heureParis(new Date()).jour;
    if (Object.keys(lireDocs()).length === 0) return;
    if (liste().some((s) => s.raison === 'quotidienne' && s.fichier.startsWith(aujourdhui))) return;
    enregistrerSiBesoin('quotidienne', null, 0);
  }
  setTimeout(quotidienne, 5000).unref();
  setInterval(quotidienne, 60 * 60 * 1000).unref();

  return { liste, enregistrer, enregistrerSiBesoin, lire, contenu, nomTelechargement, RAISONS };
}
module.exports = { creer };
