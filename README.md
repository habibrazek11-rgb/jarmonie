# Jar'Monie Caisse

Caisse électronique Windows pour Jar'Monie, en français : vente au clavier, à la souris, au tactile ou au lecteur de codes-barres ; encaissement espèces ou carte (terminal externe) ; ticket thermique 80 mm ; stocks et historique.

```
Poste Windows (Electron)  ──HTTPS──▶  API Jar'Monie (Node.js / Fastify)  ──TLS──▶  PostgreSQL Neon
  aucun identifiant de base            DATABASE_URL, JWT_SECRET                     ventes, stocks, catalogue
```

| Dossier | Contenu |
|---|---|
| `apps/desktop` | Application Electron + React + TypeScript, configuration de l'installateur NSIS |
| `apps/api` | API TypeScript (Fastify, pg, zod), migrations SQL, scripts d'administration, tests d'intégration |
| `packages/shared` | Calculs monétaires en millimes, permissions, types partagés |
| `assets/brand` | Logotype extrait du fichier source, pictogramme bocal, icônes |
| `docs/captures` | Captures générées sur le poste par les tests de bout en bout (non versionnées, recréées à chaque test) |
| `release/windows/Setup.exe` | Installateur Windows x64 |

## 1. Lancement local

Prérequis : Node.js 22.12 ou plus récent (testé avec Node 24 et npm 12), Windows 10/11 x64 pour l'application.

```bash
npm install
# npm 12 bloque les scripts d'installation non approuvés : esbuild est approuvé dans package.json.
# Si Electron n'a pas téléchargé son binaire :
npx --workspace @jarmonie/desktop install-electron

cp apps/api/.env.example apps/api/.env       # puis renseigner DATABASE_URL et JWT_SECRET
npm run db:migrate                            # crée ou met à jour le schéma
npm run db:seed                               # catalogue Jar'Monie (56 produits, sans écraser l'existant)
npm run user:create -w @jarmonie/api -- --username admin --name "Administrateur" --role admin

npm run dev:api                               # API sur http://localhost:8080
npm run dev:desktop                           # application en mode développement (serveur : http://localhost:8080)
```

Au premier lancement d'une version installée, l'application demande l'adresse HTTPS de l'API. Elle est ensuite conservée sur le poste. L'écran de connexion n'affiche pas l'adresse ; « Changer de serveur » n'y apparaît que si le serveur est injoignable.

## 2. Configuration Neon

1. Dans la console Neon, récupérez deux chaînes de connexion :
   - **pooled** (hôte en `-pooler`) → `DATABASE_URL` de l'API en production ;
   - **directe** (sans `-pooler`) → `TEST_DATABASE_URL` et `DATABASE_SCHEMA` (les options de démarrage ne passent pas par le pooler).
2. **Avant toute migration sur une base existante**, créez une branche Neon de développement (copie instantanée), puis :
   ```bash
   DATABASE_URL="<url de la branche>" npm run db:migrate
   TEST_DATABASE_URL="<url directe de la branche>" npm run test -w @jarmonie/api
   ```
   Appliquez ensuite sur la branche principale. Les migrations sont transactionnelles, protégées par un verrou consultatif et tracées dans `schema_migrations`.
3. `JWT_SECRET` : au moins 32 caractères aléatoires (`node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`).

Montants : stockés en **millimes entiers** (`bigint`, 1 TND = 1000 millimes) et affichés avec trois décimales (`12,500 TND`). Aucun calcul monétaire n'utilise de nombre flottant.

## 3. Déploiement de l'API

L'API est un service Node.js sans état, à exposer **uniquement en HTTPS** (l'application refuse une adresse `http://` hors `localhost`).

**Docker** (Render, Railway, Fly.io, Scaleway, VPS…) :
```bash
docker build -f apps/api/Dockerfile -t jarmonie-api .
docker run -p 8080:8080 -e DATABASE_URL=... -e JWT_SECRET=... -e UPLOADTHING_TOKEN=... jarmonie-api
```
Le conteneur applique les migrations en attente puis démarre. Placez-le derrière le TLS de la plateforme (`trustProxy` est activé).

**Sans Docker** :
```bash
npm ci && npm run build:api
cd apps/api && node dist/scripts/migrate.mjs && node dist/src/server.mjs
```

**Photos produits (UploadThing)** : définissez `UPLOADTHING_TOKEN` dans l'environnement de l'API (tableau de bord UploadThing → *API Keys* → *SDK v7+*). Le jeton reste sur le serveur : l'application Windows envoie l'image à l'API, qui vérifie les droits (`catalog.write`), le format réel (JPEG, PNG, WebP d'après la signature du fichier) et la taille (5 Mo), puis la transmet à UploadThing avec le SDK `uploadthing` v7 (`UTApi`). Sans jeton, l'API démarre et signale « Photos non configurées ». Nettoyage : automatique chaque heure (photos remplacées ou retirées, envois abandonnés depuis 24 h ; fichiers orphelins une fois par jour), ou manuel avec `npm run photos:cleanup -w @jarmonie/api`.

Vérification : `GET https://<api>/health` renvoie `{"ok":true}`. Choisissez une région proche de la base Neon (us-east-2 pour la base actuelle) afin de limiter la latence des encaissements.

**Render** : `render.yaml` décrit le service (New → Blueprint → dépôt GitHub). Render demande `DATABASE_URL` et `UPLOADTHING_TOKEN`, génère `JWT_SECRET`, applique les migrations et démarre. Offre gratuite : le service s'endort après 15 min sans visite (réveil d'environ une minute, annoncé sur la page de connexion).

**Plusieurs postes** : tous lisent et écrivent la même base par l'API. Chaque poste demande `GET /sync` toutes les 4 s (un repère gardé en mémoire, sans lecture de la base) et ne relit les données que si un poste a enregistré quelque chose. Une seule instance de l'API doit donc tourner.

**Reprendre les données d'un poste autonome** : menu de session → *Sauvegarde* sur le poste, puis `npm run db:import -- fichier.jmsauv` (aperçu) et `npm run db:import -- fichier.jmsauv --remplacer`. Toutes les données en ligne sont remplacées, après copie dans `backups/`.

## 4. Générer l'installateur Windows

Deux versions, toutes deux dans `release/windows/Setup.exe` :
- **en ligne, celle qu'on livre** (depuis la 2.0.0) : `npm run dist:win` (ou `npm run dist:online`). Le poste se connecte au serveur (`serverUrl` dans `apps/desktop/package.json`, ou la variable `JARMONIE_API_URL`), donc à la base Neon : mêmes comptes, mêmes rôles, mêmes produits que sur le PC de développement. Aucun écran « Première utilisation » ;
- **autonome, un seul poste sans Internet** : `npm run dist:offline`, décrite ci-dessous. Sa base est vide au départ (« Première utilisation : créer l'administrateur ») et n'a aucun lien avec Neon.

La **version autonome** : base PostgreSQL embarquée (PGlite), API et photos sont dans l'application. Le poste du client n'a besoin ni d'Internet, ni de serveur, ni de Node.js.

```bash
npm run catalog:export   # copie le catalogue en ligne (produits, prix, stocks, photos, boutique) ; lecture seule
npm run dist:offline     # release/windows/Setup.exe (version autonome)
npm run test:local       # parcours complet de la version autonome, Internet coupé
```

- **Premier démarrage** : le propriétaire crée son compte administrateur, ou reprend une sauvegarde. Aucun compte ni mot de passe n'est livré.
- **Catalogue** : chargé une seule fois, dans une base vide. Réinstaller ou mettre à jour ne modifie jamais les données du client.
- **Données** : `%APPDATA%\Jar'Monie Caisse\donnees` (`base`, `photos`, `sauvegardes`), conservées à la désinstallation.
- **Sauvegardes** : automatiques à chaque clôture de caisse et à la fermeture (30 conservées, sans les photos, sur le même PC). **Menu des initiales → Sauvegarde** enregistre une copie complète sur clé USB et permet de restaurer. Le fichier contient toutes les données de la boutique : à garder en lieu sûr.
- **Un seul poste** : chaque PC a sa propre base. Pour plusieurs caisses partagées, utilisez la version reliée à l'API (`npm run build:desktop`, sections 2 et 3).
- **Coupure de courant** : chaque vente validée est écrite physiquement sur le disque avant d'être confirmée.

Étapes : génération des icônes (`scripts/make-icons.mjs`), build Vite + esbuild, empaquetage electron-builder (`apps/desktop/scripts/build-installer.cjs`), puis renommage en `Setup.exe` (`scripts/finalize-installer.mjs`, qui affiche l'empreinte SHA-256).

Particularités de construction :
- **Smart App Control** : sur un poste où il est actif, Windows bloque l'exécution de l'installateur intermédiaire qu'electron-builder lance pour extraire le désinstalleur (`spawn UNKNOWN`). Le script de build active l'extracteur statique d'electron-builder (`UninstallerReader`) : aucun exécutable n'est lancé pendant le build. `JARMONIE_STATIC_UNINSTALLER=0` rétablit le comportement d'origine.
- **Nom `Setup.exe`** : NSIS émet l'avertissement 9000 sur les noms contenant « setup ». Le build se fait sous un nom neutre, puis le fichier est renommé.
- **Signature de code** : l'installateur n'est pas signé. Pour une diffusion sans alerte SmartScreen ni blocage par Smart App Control sur les postes de caisse, signez-le avec un certificat Authenticode (`CSC_LINK` / `CSC_KEY_PASSWORD`, ou `win.azureSignOptions` d'electron-builder).
- **CI** : `.github/workflows/windows-installer.yml` reproduit le build sur `windows-latest` et publie `Setup.exe` comme artefact (secret `TEST_DATABASE_URL` et variable `JARMONIE_API_URL` facultatifs).

## 5. Utilisation

| Raccourci | Action |
|---|---|
| Lecteur de codes-barres | Ajout direct au panier (rafale de caractères terminée par Entrée, Tab ou un court silence, détectée même hors du champ de recherche) |
| `F4` | Saisir un code-barres au clavier (étiquette illisible) |
| `F3` / `Ctrl+F` | Rechercher (nom, référence, code-barres) — `Entrée` ajoute le résultat exact ou unique |
| `F6` | Client du Club Jar'Monie (recherche par téléphone) |
| `F9` | Remise (pourcentage ou montant) |
| `F12` / `Ctrl+Entrée` | Encaisser |
| `F1` / `F2` | Espèces / Carte dans la fenêtre d'encaissement |
| `F8` / `Ctrl+P` | Imprimer le ticket — `N` : nouvelle vente |
| `Ctrl+Suppr` | Vider le panier |
| `Page préc.` / `Page suiv.` | Page précédente / suivante de la grille de vente |
| `Alt+1…9`, `Alt+0` | Vente, Caisse, Historique, Revenus, Club, Produits, Matières premières, Stocks, Personnel, Utilisateurs (selon les droits) |

**Télécharger** (administrateur, tous les écrans sauf Vente) : PDF ou CSV pour Excel, avec le filtre et la période affichés. Mouvements de stock : les 500 plus récents ; sessions de caisse : les 200 plus récentes.

**Grilles paginées** : l'écran de vente et l'écran **Produits** affichent 4 produits par ligne, avec une pagination en bas de grille. En vente, le nombre de lignes s'adapte à la hauteur de l'écran (2 lignes en 1366 × 768, 3 en 1920 × 1080) pour ne jamais faire défiler ; **Produits** affiche 12 cartes par page et **Stocks** 10 lignes par page. La recherche et les filtres reviennent à la page 1.

**Vente en cours** : le panier (articles, quantités, remise) est conservé quand on passe à un autre écran ; une pastille dorée sur l'onglet **Vente** indique le nombre d'articles en attente. Il n'est vidé qu'après l'encaissement (« Nouvelle vente »), par « Vider le panier » ou à la déconnexion.

**Réglages** : l'ancien écran Paramètres est supprimé. Le menu de session (initiales en bas de la barre) ouvre **Mon profil** et **Boutique et ticket** (administrateur : informations du ticket, plafond de remise caissier). Les raccourcis ci-dessus fonctionnent toujours mais ne sont plus affichés à l'écran.

**Rôles** (contrôlés par l'API, l'interface ne fait que les refléter) :
- *Caissier* (utilisateur) : vente, remise plafonnée (10 % par défaut, réglable), ouverture / clôture de la caisse et mouvements d'espèces, consultation des stocks et de l'historique, réimpression.
- *Administrateur* : en plus, catalogue, prix et **matières premières**, mouvements de stock, **revenus**, **historique des caisses et rapports Z**, **sessions ouvertes**, informations du ticket, utilisateurs, remise non plafonnée.
- *Autorisations* : dans **Utilisateurs**, l'administrateur coche ce que chaque caissier peut faire. Sans réglage, le caissier garde les droits ci-dessus. Comptes, sessions et sauvegardes restent réservés aux administrateurs. Changer les autorisations ferme les sessions du compte.

**Sessions de connexion** : chaque connexion ouvre une session côté serveur (table `auth_sessions`, 12 h, nom du poste). « Se déconnecter » (menu des initiales en bas de la barre) ferme réellement la session : le jeton devient inutilisable. L'administrateur voit les sessions ouvertes dans **Utilisateurs → Sessions ouvertes** et peut en fermer une à distance. Changer le mot de passe, le rôle ou désactiver un compte ferme ses sessions.

**Gestion de caisse** (écran **Caisse**) :
1. *Ouverture* : saisie du fond de caisse. Tant que la caisse est fermée, l'API refuse tout encaissement (`CASH_CLOSED`) et l'écran de vente propose de l'ouvrir. Un seul tiroir peut être ouvert à la fois.
2. *En cours* : espèces attendues calculées par le serveur (fond + ventes espèces + entrées − sorties), ventes espèces / carte, meilleures ventes, **entrées** et **sorties d'espèces** avec motif (une sortie ne peut dépasser les espèces présentes). Rapport X imprimable.
3. *Clôture* : comptage par coupures du dinar (billets 50 → 5 DT, pièces 5 DT → 10 millimes) ou montant total ; l'écart compté − attendu s'affiche en direct. Le serveur fige les espèces attendues, puis le **rapport Z** est affiché et imprimable sur le ticket 80 mm. L'historique des sessions et de leurs écarts est réservé à l'administrateur.

**Revenus** (administrateur) : chiffre d'affaires et évolution par rapport à la période précédente, nombre de ventes, panier moyen, remises, entrées / sorties d'espèces, chiffre d'affaires par jour et par heure, répartition espèces / carte, par matière première, meilleures ventes et par caissier. Périodes : aujourd'hui, 7 jours, 30 jours, mois en cours, 12 mois ou dates libres (366 jours au plus).

**Utilisateurs** (administrateur) : liste des comptes avec rôle, statut (connecté / hors ligne / désactivé), dernière activité et nombre de ventes ; création, modification (nom, identifiant, rôle, mot de passe), désactivation / réactivation et suppression. L'API garantit qu'il reste toujours au moins un administrateur actif et refuse de supprimer son propre compte. Un compte qui a déjà des ventes, mouvements de stock ou de caisse ne peut pas être supprimé (traçabilité) : il se désactive. Changer le mot de passe ou le rôle, ou désactiver un compte, ferme ses sessions.

**Matières premières** (administrateur) : création, renommage, teinte prise dans la charte (olive, doré, sauge, sable, anthracite), ordre d'affichage des filtres de vente, masquage à la vente, suppression d'une matière première vide. La teinte colore la puce de filtre et le liseré des cartes produit.

**Catalogue initial** : les 56 références et codes-barres Code 128 (84001001 à 84001056) de « JarMonie_codes_barres_56_produits » sont importés **sans prix ni stock**. `npm run db:seed` ajoute les manquants sans rien écraser, puis vérifie que les 56 codes-barres du PDF sont bien en base. Ils restent invendables (« Prix à définir », « Rupture ») jusqu'à la saisie d'un prix et d'un stock. **Saisie rapide** : un administrateur qui touche un de ces produits dans l'écran de vente ouvre une fenêtre « prix de vente + quantité reçue » ; à l'enregistrement, le prix est mis à jour, la quantité est tracée comme réapprovisionnement dans **Stocks**, et le produit est ajouté au panier. Un caissier voit seulement le message « prix à définir par un administrateur ». Les prix et stocks se gèrent aussi dans **Produits** et **Stocks → Mouvement**.

**Club Jar'Monie** (fidélité, facultatif : on peut toujours vendre sans fiche) :
- *À la caisse* : bouton **Client du Club** (`F6`), recherche par numéro exact, inscription avec prénom et téléphone ; ville, anniversaire (jour et mois, sans année) et email sont facultatifs, l'adresse complète ne sert qu'à une livraison. La fiche montre achats nets, points, visites, dernière visite et récompenses.
- *Points* : 1 DT net payé = 1 point ; 100 points = 3 DT de remise à l'encaissement (réglable). Pas de cumul avec une autre remise. Un cadeau reçu retire aussi les points qui l'ont fait gagner (300 DT = 300 points, sans passer sous zéro). Un retour reprend les points gagnés et rend ceux qui avaient été utilisés si tout le ticket est retourné.
- *À faire* : première page du menu **Club**. Une ligne et un bouton par chose à faire (cadeau à choisir, anniversaire, message à envoyer), et le principe du Club en trois étapes.
- *Cadeaux* : par défaut 300 DT nets sur 90 jours, une fois par client (**Réglages**). La caisse signale le client une seule fois ; le responsable choisit le cadeau (remise en dinars, produit offert ou remise en %) ; suivi Cadeau à choisir → À annoncer au client → Client prévenu → Donné, ou Annulé. Un produit offert n'est pas déduit du stock.
- *Accords* : WhatsApp, SMS et email sont séparés de l'inscription et décochés par défaut. Chaque accord ou retrait est conservé avec sa date, son texte et l'utilisateur. La désinscription (caisse ou fiche) retire aussitôt le client des messages prévus, sans toucher à ses points ni à ses récompenses.
- *Messages*, en trois étapes : écrire (texte déjà proposé, aperçu, date), choisir les clients (un par un ou « Choisir tout »), envoyer à tous d'un seul clic. Rien ne part avant la date. Pour un anniversaire, « Souhaiter » envoie le message tout de suite.
- *Envoi en un clic* : rien à activer dans l'application. Deux comptes sont reliés une fois sur le serveur (variables d'environnement) : `GMAIL_SCRIPT_URL` (adresse secrète du petit script Google [docs/gmail-envoi.gs](docs/gmail-envoi.gs), installé dans le compte Gmail de la boutique : 100 emails par jour), `BREVO_API_KEY` et `BREVO_SMS_SENDER` (SMS par Brevo, payants : crédits prépayés et nom d'expéditeur enregistré, 3 à 11 lettres ou chiffres). Le SMS reste désactivé tant que les deux ne sont pas valides ; il n'accepte que les numéros tunisiens (+216). Type `marketing` pour les offres et les vœux d'anniversaire, `transactional` pour l'essai (et pour toute confirmation ou alerte ajoutée plus tard : l'application n'en envoie pas aujourd'hui). WhatsApp n'a pas d'envoi automatique gratuit et autorisé : le message s'ouvre prérempli, l'utilisateur appuie sur Envoyer, et le client suivant s'ouvre tout seul. Un client qui accepte aussi le SMS ou l'email est contacté par ce canal, en un clic. Application locale sans serveur : tous les canaux s'ouvrent préremplis.
- *Sécurité des envois* : un message est réservé avant d'être confié au service, donc jamais envoyé deux fois. Refusé : « Pas envoyé », avec la raison, et peut être renvoyé. Sans réponse : « À vérifier », renvoyé seulement après confirmation. « Envoyé » veut dire accepté par le service, pas lu par le client. La livraison d'un SMS se vérifie dans Brevo, journal des SMS transactionnels. La demande « ne plus recevoir » d'un client se note dans sa fiche.
- *Notifications* : la cloche regroupe le Club (cadeau à choisir, anniversaire, message à envoyer ou refusé) et les stocks. Un message s'affiche à la connexion et à chaque nouveauté.
- *Accès* : liste complète, exports, messages et réglages réservés à l'administrateur.

**Retours** : dans **Historique**, « Enregistrer un retour » (administrateur, ou caissier avec l'autorisation *Enregistrer un retour*, sur ses propres tickets). Articles et quantités au choix, remise en stock facultative, remboursement en espèces ou carte ; la remise du ticket est répartie en proportion. Les retours sont déduits de la caisse, du rapport Z, des revenus nets et du cumul du Club.

**Ticket de réduction** : quand le client présente son ticket, le bouton « Ticket de réduction −10 % » de la fenêtre d'encaissement applique la remise. Elle remplace une remise déjà saisie (pas de cumul) et figure sur le ticket imprimé. Taux réglable dans **Boutique et ticket** (0 : bouton masqué), contrôlé par le serveur et indépendant du plafond caissier.

**Stocks en direct** : les quantités et les mouvements se mettent à jour seuls après chaque vente, y compris faite sur un autre poste (au plus 10 s). L'écran **Matières premières** a une recherche et des filtres (stock bas, rupture, non suivi, masquées).

**Stock des matières premières et des produits** : dès que des articles entrent en stock (création du produit, réapprovisionnement), ce qu'ils utilisent est retiré du stock de leurs matières premières ; un inventaire à la baisse, une quantité par article diminuée ou la suppression du produit le rendent. La vente ne retire alors que l'article, jamais la matière première une seconde fois. La fiche affiche le stock de chaque matière première après enregistrement et refuse une quantité impossible. Réglage par produit, « À l'entrée en stock » ou « À chaque vente » ; un produit dont le stock n'est pas suivi (préparé à la demande) est toujours retiré à la vente.

**Alertes de stock** (produits et matières premières ; une matière première est aussi en rupture quand il ne reste plus de quoi vendre un seul article ; seuil proposé à 20 % du premier stock) : la cloche de la barre de navigation compte les produits en vente (avec un prix) en stock bas ou en rupture ; la liste ouvre le produit dans **Stocks**. Un message s'affiche au moment où un produit atteint son seuil ou tombe à 0. Le seuil se règle dans la fiche du produit (5 par défaut).

**Stock des matières premières** : une matière première peut avoir une unité (g, kg, ml, L, pièce ou un nom libre) et son propre stock, avec un seuil d'alerte. Un produit peut appartenir à **plusieurs matières premières** ; pour chacune, sa fiche indique la quantité **consommée par article vendu**, proposée d'après la contenance (« 250 g » → 250 g). L'unité et le stock d'une matière première qui n'en a pas encore peuvent être saisis directement dans la fiche produit. Chaque vente retire cette quantité du stock de chaque matière première, et une pièce du stock du produit. La vente est refusée si une matière première n'a plus assez. Pour un article préparé à la demande, décochez « Suivre le stock du produit » : seules les matières premières limitent la vente. Réapprovisionnement : bouton **Stock** d'une matière première, ou **Stocks → Matières premières** (vue du stock des matières premières, leurs alertes et leurs mouvements). La première matière première choisie est la principale (teinte, statistiques de revenus).

**Personnel** (autorisation « Gérer le personnel ») : fiches des employés (choisis dans la liste des comptes, ou écrits librement pour une personne sans compte), pointage arrivée / départ, pointages ajoutés ou corrigés à la main, congés et absences, heures du mois et salaire estimé (avant cotisations, impôts, primes et heures supplémentaires). Sans cette autorisation, l'écran s'appelle **Pointage** : chaque employé pointe avec son code personnel (5 erreurs : bloqué 5 minutes). Une arrivée sans départ depuis plus de 16 h est signalée et compte 0 h jusqu'à sa correction.

**Paie et planning** (**Personnel → Paie**, ou **Équipe → Fiche**) : la fiche de chaque employé montre son salaire mensuel de base, son taux horaire et quatre rubriques par période de paie (mois) :
- **Récapitulatif** : heures travaillées, heures couvertes par le salaire de base et hors planning, heures en congé, heures supplémentaires, majorations, primes, avances et **solde estimé = salaire de base + majorations + primes − avances**. Les calculs en attente (coefficient manquant, journée sans pointage, absence, départ oublié) sont listés avant validation.
- **Planning et présence** : semaines du lundi au dimanche (heure de Tunis), planning prévu (8 h du lundi au samedi par défaut, congés de l'onglet Congés) et présence réelle, gardés séparés. **Modifier** une journée : heures d'arrivée et de départ, pointage oublié, qualification (présent, absent, congé, malade, repos), avec un motif obligatoire. Fiche de paie et onglet **Congés** restent d'accord : un jour marqué Absent, Congé ou Malade s'inscrit dans l'onglet (prolonge la période voisine du même type, ou crée une période d'un jour) ; Présent ou Repos l'en retire ; une période supprimée dans l'onglet rend ses jours normaux dans la fiche. Un pointage (arrivée ou heures ajoutées) rend la journée **Présent** automatiquement et la retire des absences et maladies (un congé travaillé reste un congé, payé avec sa majoration).
- **Primes et avances** (administrateur seulement) : montant, date, période de paie, motif ou note, auteur. Une correction ou une annulation garde l'opération d'origine visible avec sa raison.
- **Corrections** : historique des pointages ajoutés, modifiés ou supprimés et des journées qualifiées (avant, après, motif, auteur, date).

Calcul (**Paramètres de paie**, administrateur) : taux horaire normal = (salaire mensuel de base / 4) / 8. Congé prévu travaillé × 1,5 (heure déjà payée par le salaire : seule la majoration est ajoutée). Au-delà de 48 h dans la semaine, seules les heures qui dépassent sont supplémentaires, payées en entier au coefficient choisi ; tant qu'il n'est pas fixé, leur montant reste « à configurer ». Une heure à la fois en congé et au-delà de 48 h reçoit une seule majoration, la plus élevée. Jour de repos travaillé × 1,5 (réglable). **Jours non travaillés** (salaire au mois) : un jour de travail prévu marqué Absent, ou sans aucun pointage depuis l'embauche, retire une journée = salaire ÷ 4 ÷ nombre de jours travaillés par semaine (50,000 TND pour 1 200 TND et 6 jours) ; Congé et Repos ne retirent rien, Malade seulement si « Retirer aussi les jours de maladie » est coché. Montants exacts au millime. La paie est réservée à l'administrateur (autorisation jamais accordable) ; le planning et les corrections suivent « Gérer le personnel ».

**Encaissement carte** : le montant se saisit sur le terminal externe ; la caissière confirme dans l'application après acceptation (n° d'autorisation facultatif).

**Prix d'achat, marge et familles** (administrateur, **Produits**) : prix d'achat et remise du fournisseur (en TND ou en %) → coût net, marge en % et prix de vente proposé (arrondi aux 100 millimes) ; les mêmes champs sont proposés au réapprovisionnement (**Stocks → Mouvement**), qui garde le coût de chaque entrée. Les caissiers ne voient jamais les prix d'achat. Une **famille** (Miel, Confitures…) regroupe les produits : rechercher « miel » trouve toute la famille ; filtres par famille en **Vente**, **Produits** et **Stocks** ; bouton **Familles** pour renommer, fusionner ou retirer.

**Profil et suppression d'un produit** (administrateur, **Produits**) : un clic sur une carte ouvre son profil (photo, stock, prix, ventes, derniers mouvements). « Supprimer » efface définitivement un produit jamais vendu, avec sa photo et son historique de stock ; un produit déjà vendu ne peut être que retiré de la vente, car les tickets et les revenus y font référence.

**Mon profil** (menu des initiales) : activité du compte et changement de son propre mot de passe (l'actuel est exigé ; les autres postes sont déconnectés). Le nom affiché, imprimé sur les tickets, n'est modifiable que par un administrateur.

**Photos produits** (administrateur, **Produits → Créer / Modifier → Photo du produit**) : choix du fichier, aperçu, progression de l'envoi, remplacement ou retrait, message en cas d'échec avec « Réessayer ». La photo n'est associée qu'à l'enregistrement de la fiche : en cas de remplacement, l'ancienne reste affichée et stockée jusqu'à ce que la nouvelle soit enregistrée en base, puis elle est supprimée d'UploadThing. Les photos s'affichent dans **Produits** et dans la grille de **Vente** ; sans photo, le bocal Jar'Monie est affiché. Les **Matières premières** ont le même champ photo (**Créer / Modifier → Photo de la matière première**) : elle s'affiche sur la carte de la matière première (4 par ligne, 8 par page) et dans les filtres de **Vente**. Dans **Stocks**, chaque produit a sa vignette ; un clic ouvre son profil (photo, stock, seuil, prix, valeur, historique) et « Voir en entier » montre la photo non rognée.

### Lecteur de codes-barres SYBLE

L'application prend en charge les lecteurs en **émulation clavier** (*keyboard wedge*, USB HID clavier ou récepteur sans fil 2,4 GHz) : le lecteur « tape » le code puis envoie un suffixe. Aucun pilote ni réglage n'est nécessaire dans l'application.

**En caisse** : l'indicateur « Scan prêt » (à droite du champ de recherche) signale que le lecteur peut scanner à tout moment, même si le focus est sur un bouton ou une carte produit. Quand un champ de quantité ou une fenêtre est actif, il passe à « Scan en pause » : cliquez dessus, appuyez sur `Entrée` dans la quantité ou fermez la fenêtre pour reprendre. Pendant l'encaissement, la remise ou la saisie rapide, les scans sont ignorés pour ne pas perturber le paiement.
- Correspondance **exacte** sur le code-barres (chaque contenance a son propre code) : le produit est ajouté ; un nouveau scan ajoute 1, dans la limite du stock (mêmes règles qu'un clic).
- Code absent du catalogue chargé : vérification auprès du serveur (article créé sur un autre poste), sinon **« Code-barres inconnu : … »**, panier inchangé.
- Produit indisponible : la raison est affichée (prix à définir, rupture, stock insuffisant, retiré de la vente). Un administrateur ouvre directement la saisie rapide prix/stock.
- Saisie manuelle : tapez les chiffres dans le champ de recherche puis `Entrée`, ou **Saisir un code** (`F4`).
- Les codes sont stockés en **texte** : les zéros initiaux sont conservés (`0012345678905` ≠ `12345678905`). Un même code ne peut pas être attribué à deux articles (contrôle en base, message nommant l'article qui l'utilise déjà).

**Dans la fiche produit** : cliquez l'icône de scan du champ « Code-barres » (ou placez-y le curseur), puis scannez. L'`Entrée` envoyée par le lecteur valide le code dans le champ (« ✓ Code lu ») **sans enregistrer la fiche**. Un code déjà utilisé est signalé immédiatement.

**Test Bloc-notes (à faire sur le poste SWIPE avant la première vente)** :
1. Branchez le lecteur SYBLE (ou son récepteur USB), attendez que Windows l'installe (« Périphérique d'entrée USB »).
2. Ouvrez le **Bloc-notes**, cliquez dans la page, scannez l'étiquette d'un produit (par exemple Harissa L'Originelle 100 g : `84001021`).
3. Résultat attendu : `84001021` s'affiche **et le curseur passe à la ligne suivante** (suffixe Entrée). Scannez 3 fois : 3 lignes identiques.
4. Scannez un code commençant par 0 (EAN-13 d'un produit du commerce) : les zéros doivent apparaître.

**Si le résultat n'est pas correct** :
| Symptôme dans le Bloc-notes | Cause | Réglage |
|---|---|---|
| `_'àà&àé&` au lieu de `84001021` | Lecteur réglé en clavier US (QWERTY), Windows en AZERTY | Scannez le code de configuration « Keyboard language : French / AZERTY » du manuel SYBLE, ou réglez Windows du poste en français (France) AZERTY. L'application corrige ce cas automatiquement en caisse et affiche un avertissement, mais le réglage du lecteur reste recommandé. |
| Chiffres corrects mais pas de retour à la ligne | Aucun suffixe | Activez le suffixe « CR » / « Enter » (code de configuration du manuel). L'application accepte aussi Tab ou l'absence de suffixe, mais Entrée est le plus fiable. |
| Saut de champ au lieu de retour à la ligne | Suffixe Tab | Accepté par l'application ; préférez Entrée. |
| Caractères manquants ou doublés | Vitesse d'émission trop élevée pour le poste | Réduisez la vitesse « keyboard delay / inter-character delay » du lecteur. |
| Rien ne s'affiche | Lecteur en mode série virtuel (USB-COM / VCP), Bluetooth SPP, ou non appairé | Scannez le code « USB HID Keyboard » du manuel ; pour un modèle sans fil, appairez la base. **Si le lecteur ne peut pas fonctionner en émulation clavier, relevez le modèle exact (étiquette sous le lecteur) et son interface avant d'envisager une intégration spécifique.** |
| Préfixe ou lettres en trop (`]C1`, AIM ID) | Préfixe d'identification activé | Désactivez « Code ID / AIM ID prefix ». |

Les scans des tests automatisés sont **simulés au clavier** (rafales de touches avec suffixe Entrée, Tab ou sans suffixe, et disposition inversée). Le lecteur SYBLE physique reste à valider sur site avec le test ci-dessus.

## 6. Fiabilité des encaissements

- **Transaction unique** : vente, lignes, paiement et mouvements de stock sont écrits dans une même transaction PostgreSQL. Les totaux sont **recalculés par le serveur** ; si les prix ont changé depuis l'ajout au panier, la vente est refusée (`TOTAL_MISMATCH`).
- **Ventes concurrentes** : les produits sont verrouillés (`SELECT … FOR UPDATE`, ordre stable) et une contrainte `CHECK` interdit tout stock négatif.
- **Idempotence** : chaque encaissement porte une clé UUID. Avant l'envoi, la demande est conservée sur le poste. Si la réponse se perd, l'application affiche « Confirmation en attente », interroge `GET /sales/by-key/:clé` toutes les 4 s (y compris après un redémarrage) et n'affiche le ticket qu'une fois la vente confirmée par l'API. Un nouvel envoi avec la même clé ne crée jamais de doublon, et une clé réutilisée pour un autre panier est refusée.
- **Sécurité Electron** : `contextIsolation`, `sandbox`, `nodeIntegration: false`, CSP stricte, navigation et nouvelles fenêtres bloquées. Le preload n'expose que la configuration, les requêtes API, la connexion et l'impression. Le jeton de session reste dans le processus principal. L'application ne contient aucun identifiant de base de données.

## 7. Tests

```bash
npm run typecheck        # shared, API, renderer, processus principal Electron
npm test                 # unitaires (montants) + intégration API sur PostgreSQL réel (TEST_DATABASE_URL)
npm run test:e2e         # application compilée pilotée par Playwright : ouverture de caisse → scan → panier →
                         # encaissement → stock → ticket → historique, perte de réponse réseau et reprise,
                         # déconnexion serveur, matières premières, sortie d'espèces, clôture et rapport Z, revenus,
                         # pagination 4 par ligne, panier conservé entre les écrans, saisie rapide prix/stock, utilisateurs,
                         # lecteur simulé (zéros initiaux, inconnu, Tab, sans suffixe, AZERTY), saisie manuelle, photos
node apps/desktop/e2e/postes.mjs   # deux postes sur le même serveur (après build:api et build:desktop)
node apps/desktop/e2e/club.mjs     # Club et retours, responsable et caissier (après build:api et build:desktop)
npm run check:contrast   # contrastes WCAG des couleurs du thème
```
Les tests d'intégration et de bout en bout créent un schéma `jm_test_*` ou `jm_e2e_*` temporaire, puis le suppriment.

## 8. Charte graphique

Variables centralisées dans `apps/desktop/src/styles.css`, contrastes vérifiés par `scripts/check-contrast.mjs` :

| Rôle | Couleur | Note |
|---|---|---|
| Vert olive (boutons, navigation active, sélection) | `#4F5B21` | calé sur le vert du logotype (≈ `#4C5C18`) ; blanc dessus 7,4:1 |
| Vert olive foncé (survol, focus) | `#3C461A` | blanc dessus 10,1:1 |
| Or patiné (accents graphiques) | `#AE8C47` | 3,2:1 sur blanc : jamais pour du petit texte ; `#7A5F22` pour le texte doré |
| Ivoire (fond) | `#FAF8F2` | |
| Blanc (cartes, tableaux, panier) | `#FFFFFF` | |
| Anthracite (texte, montants) | `#272A21` | 13,7:1 sur ivoire |
| Beige clair (séparateurs) | `#E7E2D5` | contour des champs `#8E8977` (≥ 3:1) |

Mise en page : barre de navigation olive foncé à filet doré, onglet actif « découpé » dans le fond ivoire, titres en serif (Cambria) précédés d'un surtitre doré à losange, tuiles vedettes en dégradé olive. Teintes de matière première dérivées de la charte : olive `#4F5B21`, doré `#AE8C47`, sauge `#7F8A55`, sable `#B3A785`, anthracite `#272A21`.

Typographie : Inter (intégrée, utilisable hors ligne), chiffres tabulaires pour les prix et totaux. Chaque statut associe une couleur à une icône et un libellé (« ✓ 12 en stock », « ⚠ 3 restants », « ✕ Rupture »).

**Ressources de marque** :
- `jarmonie-logotype-source.png` : logotype « Jar'Monie — L'harmonie Du Goût Preservée » extrait en 600 dpi de *Jarmonie doypack design 1522.pdf*, fond rendu transparent. Les ornements dorés et le cadre de l'étiquette sont retirés, proportions et couleurs conservées. Version allégée : `jarmonie-logotype.png`.
- `jarmonie-mark.svg` : **emblème de l'application** (icône Windows, barre de navigation, écran de connexion). Tuile olive en dégradé cerclée d'or, bocal ivoire au couvercle doré, vague dorée et monogramme « J » orné d'une feuille d'olivier. `npm run brand:icons` en régénère `icon.ico` et `icon.png`.
- `jarmonie-bocal.svg` : pictogramme bocal utilisé comme visuel des produits sans photo.

## 9. Points à valider sur site

- Installation de `Setup.exe` sur un poste de caisse représentatif, en particulier avec Smart App Control ou SmartScreen (prévoir la signature de code).
- Impression sur l'imprimante thermique 80 mm réelle : choix du pilote, découpe, largeur, rendu du logotype. L'imprimante se choisit dans la fenêtre d'impression de Windows.
- Lecteur SYBLE physique : modèle exact et interface (étiquette sous l'appareil), test Bloc-notes, suffixe Entrée, disposition AZERTY, puis en caisse : un code connu, deux scans consécutifs, un code inconnu, un code à zéro initial, et un scan dans le champ « Code-barres » d'une fiche produit.
- Photos : `UPLOADTHING_TOKEN` défini sur le serveur de l'API, puis ajout, remplacement et retrait d'une photo réelle (vérifier sa disparition du tableau de bord UploadThing après remplacement).
- Écran tactile : taille des zones (44 px minimum) et clavier virtuel Windows pour les saisies.
- Hébergement HTTPS de l'API et latence depuis la boutique ; sauvegardes et branches Neon.
- Fond de caisse habituel, motifs d'entrées / sorties d'espèces et procédure de clôture (qui compte, qui valide l'écart).
- Prix, stocks initiaux, grammages « à confirmer » des doypacks, informations légales du ticket (adresse, matricule fiscal).
