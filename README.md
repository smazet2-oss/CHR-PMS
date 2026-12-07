# CHR PMS — Les Trois Sources

Simulateur de logiciel hôtelier (PMS) pour la formation au TP Réceptionniste.
Toutes les données (clients, sociétés, réservations) sont fictives.

## Ce que fait le site

- Page de connexion : un compte par personne (`stephanie`, `floriane`, `soukayna`, `yasmine`).
- Session partagée : ce qu'une participante fait (réservation, check-in, encaissement…) apparaît en direct sur les autres postes.
- Chaque poste est nommé ; les opérations sont signées au prénom ; la formatrice voit le **Journal des manipulations** et les corrigés.
- Aucune dépendance : Node 22 suffit.

## Mise en ligne sur Render

1. Sur Render : **New > Blueprint**, choisir ce dépôt, valider.
2. Une fois le service créé : onglet **Environment** → les mots de passe `PASS_STEPHANIE`, `PASS_FLORIANE`, `PASS_SOUKAYNA`, `PASS_YASMINE` y sont générés. Les communiquer à chaque personne (ou les remplacer par des mots de passe choisis).
3. L'adresse du site s'affiche en haut de la page du service (ex. `https://chr-solution.onrender.com`).

Le disque `/var/data` conserve la session et le journal entre deux redémarrages (offre payante « Starter »).
Sans disque, tout repart de zéro à chaque redémarrage.

## Administration (formatrice)

Connectée avec `stephanie` (ou `admin`), cliquez sur **⚙️ Administration** en bas à droite du PMS, ou ouvrez `/admin` :

- **Créer un accès** : prénom, identifiant, mot de passe (bouton 🎲 pour en proposer un).
- **Comptes et accès** : voir qui est en ligne et la dernière activité ; nouveau mot de passe ; renommer ; déconnecter ; désactiver / réactiver ; supprimer.

- **Sauvegardes** : bouton « Télécharger une sauvegarde maintenant » (toutes les données de la formation + liste des comptes, **sans mots de passe**) et liste des sauvegardes automatiques, téléchargeables. Le site en fait une chaque jour, avant chaque « Réinitialiser la simulation » (la réinitialisation est annulée si la sauvegarde échoue) et dès que des réservations disparaissent de la séance commune. Les 30 plus récentes sont gardées dans `/var/data/sauvegardes` (compressées).

- **Réinitialiser la simulation** et **Effacer le journal** : réservés à la formatrice (pas aux gestionnaires). Il faut taper « RÉINITIALISER » ou « EFFACER » pour confirmer, et une sauvegarde est faite juste avant. Le serveur refuse aussi toute écriture qui ferait disparaître 3 réservations ou plus de la séance commune sans cette confirmation (par exemple un poste resté ouvert avec un état périmé).

- **Journal des manipulations** (onglet du PMS, formatrice et gestionnaires) : filtres par participante, séance commune / examen, date et type d'action (création, check-in, encaissement, réinitialisation…), recherche par nom ou n° de dossier, et bouton « Exporter en Excel » (.xlsx) qui reprend exactement les lignes filtrées.

- **Accessibilité** : tout le PMS s'utilise au clavier (Tab pour avancer, Entrée ou Espace pour ouvrir, flèches dans le menu et dans le planning des chambres), page déclarée en français, textes de 12 px minimum (sauf les cases étroites du planning et les intitulés des compteurs). Audit axe (WCAG 2.2 AA) : 0 problème sur la connexion, le PMS et l'administration.

Les comptes sont enregistrés (mots de passe chiffrés) dans `/var/data/comptes.json`. `PASS_STEPHANIE` reste un accès de secours pour la formatrice.

## En local

```
PASS_STEPHANIE=test PASS_FLORIANE=test node src/server.js
```
puis ouvrir http://localhost:3000
