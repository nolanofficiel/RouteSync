# RouteSync — GPS compagnon web pour Euro Truck Simulator 2

Application web de navigation qui remplace le GPS du jeu : elle affiche sur un téléphone, une tablette
ou un PC la **carte réelle d'Euro Truck Simulator 2**, la position du camion, l'itinéraire et la livraison
en cours, **en temps réel depuis le jeu**.

- **Aucune donnée fictive** : tout vient de la télémétrie du jeu. Un champ absent s'affiche « Indisponible » ou « -- ».
- **États réels** : `CONNECTÉ`, `JEU EN PAUSE`, `JEU DÉCONNECTÉ`, `DONNÉES INDISPONIBLES`, `Aucune livraison en cours`.
- **Carte ETS2** (routes, autoroutes, villes, intersections) avec marqueur camion orienté et destination réelle de la livraison (entrepôt de l'entreprise). Bouton **3D / 2D** : vue 3D inclinée façon GPS, sans ciel, cap du camion en haut, la carte suit en continu le camion.
- **Téléphone** : vue 3D inclinée par défaut, suivi du camion obligatoire, bandeau **« ÉCRAN MAINTENU ALLUMÉ »** (ou « EMPÊCHER LA MISE EN VEILLE » / réglage à faire si le navigateur refuse), ajout à l'écran d'accueil (PWA).
- **Application Windows `RouteSync.exe`** : fenêtre dédiée avec la carte GPS intégrée, numéro de version affiché dans la barre, bouton **Mettre à jour** quand une version plus récente est publiée, boutons pour démarrer/arrêter le serveur et la télémétrie, installation/réparation de la télémétrie, icône près de l'horloge. Fermer la fenêtre la garde active en arrière-plan (serveur + télémétrie) ; « Quitter complètement » arrête tout.
- **Page Paramètres** : diagnostic connexion jeu/télémétrie, adresses IP/port, test de communication, préférences d'affichage, démarrage automatique, journal technique, **support Discord**.
- **Support & communauté** : serveur Discord RouteSync — https://discord.gg/FJbK9V9wRR (lien dans Paramètres et dans l'application Windows).

> Étude des dépôts, limites du SDK et choix techniques : [docs/AUDIT.md](docs/AUDIT.md)
> Architecture, flux de données, API et sécurité : [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

---

## 1. Architecture (2 composants, télémétrie intégrée)

```
Euro Truck Simulator 2
  └─ plugin trucksim-gps-telemetry.dll (TruckSim-GPS, MIT, révision 17)
        └─ mémoire partagée Local\TSGPSTelemetry
              └─ Serveur compagnon Node.js (RouteSync, port 2000)
                    ├─ lecteur de télémétrie intégré : tools\telemetry-reader\RouteSyncTelemetry.exe
                    │     (processus enfant, JSON sur la sortie standard, aucun serveur externe)
                    ├─ normalisation + états (connecté / pause / déconnecté / figé / hors ligne)
                    ├─ WebSocket /ws (temps réel) + REST /api/*
                    ├─ PWA + tuiles de la carte ETS2 (cache local)
                    └─ téléphone / tablette / PC : http://IP-DU-PC:2000
```

Le téléphone n'installe aucune application native : il ouvre une page web sur le même réseau Wi-Fi que le PC.
La télémétrie est **entièrement intégrée à RouteSync** : le lecteur `RouteSyncTelemetry.exe` est livré dans
l'application et lancé par le serveur compagnon. Aucun programme séparé (TruckSim GPS Telemetry Server, port 31377)
n'est installé sur le PC.

## 2. Prérequis

- Windows 10/11 64 bits, **Node.js 20 ou plus** (`node --version`), Euro Truck Simulator 2 (Steam, 64 bits).
- Téléphone / tablette sur le **même Wi-Fi** que le PC, avec Chrome ou Firefox.

## 3. Installation

### 3.0 Installateur Windows (recommandé)

Téléchargez `RouteSync-Setup-<version>.exe` dans la page **Releases** du dépôt GitHub (`https://github.com/nolanofficiel/RouteSync/releases`) et lancez-le.

- Installation **par utilisateur** dans `%LOCALAPPDATA%\Programs\RouteSync` (pas besoin de droits administrateur), **tout est inclus** : Node.js (`runtime\node.exe`), plugin du jeu (DLL), lecteur de télémétrie intégré (`tools\telemetry-reader\RouteSyncTelemetry.exe`). Aucun téléchargement pendant l'installation, aucun serveur externe.
- Application de bureau **`RouteSync.exe`** : le raccourci **RouteSync** (menu Démarrer et Bureau) lance l'application. La fenêtre affiche la carte GPS et une barre de contrôle : état du serveur, de la télémétrie et du jeu ; boutons **Démarrer / Arrêter le serveur**, **Démarrer / Arrêter la télémétrie**, **Installer / réparer la télémétrie** ; onglets **Carte** et **Paramètres**. La croix ferme la fenêtre mais l'application reste près de l'horloge (serveur et télémétrie actifs) ; clic droit sur l'icône → **Quitter complètement** arrête le serveur et la télémétrie. Option **Lancer au démarrage avec Windows** dans ce menu.
- L'adresse `http://localhost:2000` reste disponible pour un navigateur ou un téléphone.
- Tâche facultative : « Pare-feu Windows » (règle entrante TCP 2000 pour le téléphone, demande l'accord administrateur). Aucune installation de serveur de télémétrie : elle est déjà dans RouteSync.
- « Démarrer RouteSync, installer le plugin dans le jeu et ouvrir l'application » : démarre le serveur compagnon, lance l'installation automatique (jeu, plugin, lecteur intégré) puis ouvre l'application de bureau.
- Les mises à jour suivantes s'installent seules (voir section 10).

> **Bouton « Installation automatique »** : sur l'écran « JEU DÉCONNECTÉ » ou dans **Paramètres → Installation automatique**, un seul clic trouve ETS2, copie le plugin dans le bon dossier, lance le lecteur de télémétrie intégré et démarre le tunnel **ngrok** (accès Internet + adresse **HTTPS** pour installer l'application sur le téléphone avec Chrome) si l'authtoken ngrok est enregistré. ngrok.exe est téléchargé automatiquement au premier démarrage du tunnel (une autorisation Windows peut s'afficher pour l'exclusion Defender). Les étapes ci-dessous restent utiles pour une installation manuelle.

### 3.1 Plugin de télémétrie (dans le jeu)

Copier les deux DLL fournies :

| Source | Destination |
| --- | --- |
| `tools/trucksim/plugins/win_x64/trucksim-gps-telemetry.dll` | `…\Euro Truck Simulator 2\bin\win_x64\plugins\` |
| `tools/trucksim/plugins/win_x86/trucksim-gps-telemetry.dll` | `…\Euro Truck Simulator 2\bin\win_x86\plugins\` |

### 3.2 Télémétrie intégrée (aucune installation séparée)

Rien à installer : le lecteur `tools/telemetry-reader/RouteSyncTelemetry.exe` fait partie de RouteSync.
Le serveur compagnon le lance automatiquement (processus enfant caché), lit la mémoire partagée écrite par le
plugin et le relance s'il s'arrête. Vérification dans **Paramètres → Connexion au jeu** : « Lecteur de
télémétrie : Joignable » et « Plugin de télémétrie : révision 17 ».

> Si une ancienne installation de **TruckSim GPS Telemetry Server** (dossier `C:\Program Files\TruckSim GPS Telemetry Server`, démarrage `TruckSimGPS`, port 31377) est encore présente sur le PC, elle n'est plus utile : elle peut être désinstallée sans rien casser. RouteSync ne l'utilise pas.

### 3.3 Serveur compagnon (ce projet)

```bash
npm start
# ou : node server.js
# ou double-clic sur tools/start-gps.vbs (sans fenêtre)
```

Au démarrage, le serveur compagnon :

- écoute sur `0.0.0.0:2000` (accessible depuis le réseau local) ;
- **lance et relance automatiquement** le lecteur de télémétrie intégré (`tools\telemetry-reader\RouteSyncTelemetry.exe`) ;
- affiche l'adresse à ouvrir sur le téléphone, par exemple `http://192.168.0.152:2000`.

Pour un lancement automatique à l'ouverture de session Windows : **Paramètres → Serveur compagnon → « Démarrer automatiquement avec Windows »**.

## 4. Connexion depuis le téléphone

1. PC et téléphone sur le **même Wi-Fi**.
2. Sur le téléphone, ouvrir `http://IP-DU-PC:2000` (l'adresse exacte est affichée dans **Paramètres → Téléphone & réseau local**, avec un bouton **Copier**).
3. Lancer Euro Truck Simulator 2 et charger une partie. Le GPS se connecte tout seul (le plugin se charge au démarrage du jeu).
4. Pour le plein écran : bouton plein écran en haut à droite, ou « Ajouter à l'écran d'accueil » (PWA).
5. « Tester la communication » dans les Paramètres vérifie que le serveur voit bien le téléphone.

> Si le téléphone n'arrive pas à se connecter : le port 2000 doit être autorisé dans le pare-feu Windows
> (réseau privé). Ajoutez une règle si nécessaire :
> `netsh advfirewall firewall add rule name="RouteSync COMPANION SERVER (PORT 2000)" dir=in action=allow protocol=TCP localport=2000 remoteip=localsubnet`

### Depuis un autre réseau (4G/5G, autre Wi-Fi) : tunnel ngrok (recommandé, sans redirection)

Utilisez l'adresse HTTPS affichée dans **Paramètres → Accès depuis Internet & Installer sur le téléphone (Chrome)** (exemple : `https://mon-gps.ngrok-free.app/?token=…`). Elle fonctionne depuis Internet (4G/5G, autre Wi-Fi) **sans aucune redirection de port sur la box**, avec un certificat valide et le jeton d'accès. Sur le plan gratuit ngrok, une page d'avertissement peut s'afficher une fois dans le navigateur : cliquez sur « Visit Site ». Voir la section 6 (tunnel ngrok).

### Depuis un autre réseau : IP publique de la box (méthode de secours)

1. Dans **Paramètres → Accès depuis Internet (IP de la box)**, cochez **Autoriser l'accès depuis Internet**. L'application génère un **jeton d'accès** (obligatoire en accès public) et affiche l'adresse à ouvrir, jeton compris : `http://IP-BOX:2000/?token=…`.
2. Sur la box (interface d'administration, souvent `192.168.0.1` ou `192.168.1.1`), créez une **redirection de port** TCP : port externe `2000` (ou celui indiqué dans « Port externe ») → port `2000` de l'IP locale du PC (affichée dans Paramètres → Téléphone & réseau local). Selon la box : « NAT / PAT », « Redirection de ports », « Port forwarding ».
3. Le Pare-feu Windows doit autoriser le port 2000 **depuis Internet** : la règle « RouteSync COMPANION SERVER (PORT 2000) » créée par l'installateur convient (toutes adresses). Si vous l'avez créée à la main avec `remoteip=localsubnet`, supprimez-la et recréez-la sans restriction : `netsh advfirewall firewall add rule name="RouteSync COMPANION SERVER (PORT 2000)" dir=in action=allow protocol=TCP localport=2000 remoteip=any` (en administrateur).
4. Sur le téléphone en 4G/5G (Wi-Fi coupé), ouvrez l'adresse affichée : le jeton est mémorisé par le téléphone.
5. Si le port externe n'est pas 2000, saisissez-le dans **Port externe** puis **OK**. Si l'IP publique change (redémarrage de la box), cliquez **Actualiser l'IP publique**.
6. Si la box est en **CGNAT** (IP publique partagée par l'opérateur) ou si l'opérateur bloque les ports, la redirection ne fonctionne pas : utilisez le tunnel ngrok ou un VPN (WireGuard).
7. **Sécurité** : en accès public, le jeton est obligatoire pour l'API et le WebSocket (40 essais ratés maximum par adresse sur 5 minutes). Le trafic HTTP n'est pas chiffré : pour un usage régulier hors de chez soi, préférez HTTPS (`TLS_CERT`/`TLS_KEY` ou reverse proxy) ou un VPN. Désactivez l'accès public quand vous ne l'utilisez pas.

## 5. Ce que voit l'écran GPS

| Zone | Contenu (100 % télémétrie réelle) |
| --- | --- |
| Carte | Carte ETS2 officielle (tuiles `ETS2-map-toolkit`), marqueur camion orienté, marqueur à l'entrepôt réel de destination (entreprise de la livraison), étiquettes de villes, **tracé bleu** de l'itinéraire et **tracé jaune** du chemin déjà parcouru (légende en haut à gauche). |
| Bloc vitesse | Vitesse (km/h), limitation affichée par le jeu (panneau), rapport engagé, régulateur (vitesse de consigne). |
| Navigation | Destination (ville + entreprise), distance restante, temps estimé, badge `GPS ACTIF`. **Tracé bleu** : itinéraire routier calculé par le serveur depuis la position du camion jusqu'à l'entrepôt de destination (repli sur la ville si l'entreprise est inconnue), sur le réseau routier réel d'ETS2 (le SDK ne fournit pas la polyligne du GPS du jeu). **Tracé jaune** : positions réelles déjà parcourues, enregistrées en continu et conservées entre les sessions. La prochaine instruction de virage n'est **pas fournie par le SDK** : elle est indiquée « indisponible ». |
| Livraison | Cargaison, trajet ville de départ → destination, destinataire, distance restante, temps restant estimé, échéance (heure du jeu), temps avant échéance, récompense, masse, distance prévue, dommages cargaison, départ. Sans mission : **« Aucune livraison en cours »**. |
| Camion | Marque/modèle, immatriculation, moteur en marche/arrêté, carburant (jauge, litres/capacité), régime, rapport, régulateur, remorque, compteur, vitesse. |
| États | `JEU DÉCONNECTÉ` (jeu fermé / plugin inactif), `JEU EN PAUSE` (bandeau, données figées réelles), `DONNÉES INDISPONIBLES` (jeu figé ou lecteur de télémétrie intégré injoignable), reconnexion automatique. |
| Événements | Toast réel à la fin d'une livraison (revenu, distance, dommages) ou annulation (pénalité), puis les anciennes données disparaissent. |

**Sur téléphone en portrait**, l'écran est allégé : la carte occupe tout l'écran, une pastille indique la vitesse et la limitation, et une barre en bas résume la livraison (destination, temps restant estimé, distance restante, heure d'arrivée estimée = heure du jeu + temps estimé par le jeu). Touchez cette barre pour ouvrir la feuille **Détails** (navigation, livraison, camion) ; la croix la referme. En paysage, l'affichage compact précédent reste utilisé.

**Sur téléphone, la carte est en vue 3D inclinée** (façon GPS : le bas est proche, le haut s'éloigne, sans ciel) et **tourne pour garder le cap du camion en haut** ; elle **suit toujours le camion** (déplacement libre désactivé, bouton **2D** pour revenir à la vue du dessus). En haut de l'écran, un bandeau affiche **« ÉCRAN MAINTENU ALLUMÉ »**. S'il n'est pas actif, il affiche **« EMPÊCHER LA MISE EN VEILLE »** : un toucher demande le maintien allumé (Wake Lock en HTTPS, sinon petite vidéo silencieuse en boucle, y compris en HTTP par adresse IP). Si le téléphone refuse, la page affiche le réglage à faire : Paramètres du téléphone → Écran → Mise en veille → Jamais.

**Limites honnêtes du SDK SCS** (voir [docs/AUDIT.md](docs/AUDIT.md)) : pas d'instruction de virage, pas de polyligne
d'itinéraire fournie par le jeu, pas de nom du modèle de remorque via le plugin actuel. Le tracé bleu est donc **calculé**
sur le réseau routier ETS2 (routes et géométrie réelles du jeu, données `TruckNav-Maps`) : il suit les routes mais peut
différer légèrement de l'itinéraire choisi par le GPS interne du jeu. La distance restante et le temps estimé, eux,
viennent directement du jeu.

## 6. Paramètres, PWA et sécurité

- **Paramètres** (`/settings.html`) : état jeu/plugin/lecteur de télémétrie intégré, état du réseau routier ETS2 (tracé bleu), adresses IP et port, test de communication, **Accès depuis Internet & Installer sur le téléphone (Chrome)** (tunnel ngrok : authtoken, domaine statique facultatif, boutons Démarrer / Arrêter le tunnel), préférences d'affichage (panneaux, suivi camion, noms de villes, écran maintenu allumé), bouton **Effacer le tracé parcouru (jaune)**, démarrage automatique Windows, journal technique.
- **PWA** : `manifest.webmanifest` + service worker (coque uniquement ; les données live et les tuiles ne sont jamais mises en cache). L'installation PWA (« Installer l'application » dans Chrome), le service worker et l'écran maintenu allumé nécessitent un **contexte sécurisé** (HTTPS ou `localhost`). En HTTP sur le réseau local, l'application fonctionne normalement (mode plein écran via le bouton ou le navigateur).
- **Accès Internet + Installer avec Chrome (tunnel ngrok)** : dans **Paramètres → Accès depuis Internet & Installer sur le téléphone (Chrome)**, créez un compte ngrok gratuit, copiez votre **authtoken** depuis `dashboard.ngrok.com/get-started/your-authtoken`, collez-le dans le champ prévu et cliquez **Démarrer le tunnel ngrok**. RouteSync lance `ngrok http <port>` avec ce jeton (`--authtoken`), récupère l'adresse HTTPS publique (journal ngrok ou API locale `127.0.0.1:4040`), active automatiquement le jeton d'accès et affiche `https://<sous-domaine>.ngrok-free.app/?token=…`. Sans domaine statique, l'adresse gratuite change à chaque redémarrage du tunnel ; pour un lien fixe, créez un **domaine statique gratuit** dans la rubrique Domains de ngrok et indiquez-le dans le champ « Domaine statique » (passé en `--url=`). Sur le téléphone : ouvrir l'adresse dans Chrome, cliquer sur « Visit Site » si ngrok affiche sa page d'avertissement (plan gratuit), puis menu ⋮ → **Installer l'application**. `ngrok.exe` (~32 Mo, version officielle stable) est téléchargé par `tools/install-ngrok.ps1` dans `tools/ngrok/` s'il manque (avec exclusion Windows Defender : ngrok est parfois détecté comme faux positif).
- **Sécurité par défaut** : le serveur n'accepte que les adresses privées (loopback, 10/8, 172.16/12, 192.168/16, IPv6 locales) ; aucune entête CORS sauf origines déclarées ; en-têtes `CSP`, `nosniff`, `X-Frame-Options DENY` ; aucun port de télémétrie exposé (lecteur local interne, sortie standard uniquement). L'accès depuis Internet (IP publique de la box) s'active dans Paramètres → Accès depuis Internet : un jeton d'accès devient obligatoire (généré automatiquement, stocké dans `.cache/config.json`) ; le PC lui-même (localhost) n'a pas besoin du jeton.
- **Jeton d'accès** : définir `ROUTESYNC_TOKEN=…` avant de lancer le serveur. L'API et le WebSocket exigent alors le jeton (entête `X-Gps-Token`, `Authorization: Bearer` ou `?token=`). L'application le demande et le mémorise. Ne pas lancer `npm start` avec le jeton sur un poste partagé sans raison.
- **HTTPS local** : fournir `TLS_CERT` et `TLS_KEY` (fichiers PEM) pour servir directement en HTTPS.
- **Accès distant (Internet)** : ne jamais exposer le port 2000 directement. Placer un reverse proxy HTTPS (Caddy, nginx) devant le serveur compagnon, avec un jeton `ROUTESYNC_TOKEN`, idéalement un VPN (Tailscale/WireGuard). Exemple Caddy :
  ```
  gps.example.com {
      reverse_proxy 127.0.0.1:2000
  }
  ```
  Dans ce cas, laisser `HOST=127.0.0.1`, et autoriser l'accès public **uniquement** derrière le proxy authentifié : `ALLOW_PUBLIC=1` (le contrôle « réseau privé » ne voit que le proxy local).

### Variables d'environnement

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PORT` | `2000` | Port du serveur compagnon. |
| `HOST` | `0.0.0.0` | Interface d'écoute (mettre `127.0.0.1` derrière un reverse proxy). |
| `ROUTESYNC_TOKEN` | vide | Jeton d'accès imposé (API + WebSocket). Sinon il est généré automatiquement quand l'accès public est activé (`.cache/config.json`). |
| `ALLOW_PUBLIC` | `0` | `1` = active l'accès depuis Internet au démarrage (équivaut à la case « Autoriser l'accès depuis Internet » dans Paramètres). |
| `ROUTESYNC_ORIGINS` | vide | Origines CORS autorisées, séparées par des virgules. |
| `TLS_CERT`, `TLS_KEY` | vide | Certificat/clé PEM pour servir en HTTPS. |
| `ROUTESYNC_TELEMETRY_READER` | `tools\telemetry-reader\RouteSyncTelemetry.exe` (dans le dossier de l'application) | Chemin du lecteur de télémétrie intégré (avancé). |
| `ROUTESYNC_TELEM_AUTOSTART` | `1` | `0` = ne pas lancer/relancer automatiquement le lecteur de télémétrie. |
| `NGROK_EXE` | `tools\ngrok\ngrok.exe` (dans le dossier de l'application) | Chemin de ngrok utilisé pour le tunnel (avancé). |
| `ETS2_MAP_VERSION` | `1.62` | Version des tuiles ETS2 (dossier `data/maps/<version>` de ETS2-map-toolkit). |
| `ROUTESYNC_REPO` | `nolanofficiel/RouteSync` | Dépôt GitHub où sont publiées les versions. |
| `ROUTESYNC_AUTO_UPDATE` | `1` | `0` = ne pas installer automatiquement les mises à jour (vérification et bouton manuel seulement). |
| `ROUTESYNC_UPDATE_DELAY_MS` | `4000` | Délai après le démarrage avant la vérification de mise à jour. |
| `ROUTESYNC_UPDATE_API` | API GitHub de `ROUTESYNC_REPO` | URL de vérification (avancé / tests). |

## 7. API du serveur compagnon

| Méthode | Route | Description |
| --- | --- | --- |
| GET | `/api/state` | État normalisé complet (voir [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)). |
| WS | `/ws` | Flux temps réel : même objet que `/api/state`, poussé à chaque changement (heartbeat 1 s). |
| GET | `/api/diag` | Diagnostic : réseau, télémétrie, jeu, sécurité, démarrage auto, journal (40 dernières entrées). |
| GET | `/api/cities` | Villes ETS2 (388) + métadonnées de la carte. |
| GET | `/api/route` | Tracé bleu : points `[x, z]` de l'itinéraire calculé (camion → destination), version, état du réseau routier. |
| GET | `/api/trail` | Tracé jaune : segments `[x, z]` du chemin déjà parcouru (positions réelles enregistrées). |
| POST | `/api/trail/clear` | Efface le tracé jaune enregistré. |
| GET | `/api/access` | État de l'accès depuis Internet : activé, jeton, IP publique de la box, port externe, adresses prêtes à ouvrir (avec jeton). |
| POST | `/api/access` | Active/désactive l'accès depuis Internet (`{"publicAccess":true}`) ou change le port externe (`{"publicPort":2000}`). |
| GET | `/tiles/{z}/{x}/{y}.png` | Tuiles de la carte ETS2 (cache `.cache/tiles`). |
| POST | `/api/ping` | Test de communication (renvoie l'IP vue par le serveur). |
| POST | `/api/setup` | Installation automatique : trouve ETS2, copie le plugin, lance le lecteur de télémétrie intégré et démarre le tunnel ngrok si configuré ; renvoie la liste des étapes. |
| POST | `/api/https/setup` | Enregistre l'authtoken / le domaine ngrok (corps `{"authtoken":"…","domain":"…"}`, facultatifs) et démarre le tunnel ngrok ; renvoie l'adresse HTTPS avec jeton, ou `need_token` avec les liens de création de compte. |
| POST | `/api/https/stop` | Arrête le tunnel ngrok et empêche son redémarrage automatique. |
| POST | `/api/telemetry/start` | Démarre le lecteur de télémétrie intégré ; sinon indique qu'il manque (`needInstall`). |
| POST | `/api/telemetry/stop` | Arrête le lecteur de télémétrie intégré et empêche sa relance automatique jusqu'à un nouveau démarrage. |
| POST | `/api/shutdown` | Arrête proprement le serveur compagnon (bouton « Arrêter le serveur » de l'application). |
| GET/POST | `/api/autostart` | État / activation (`{"enabled":true}`) du démarrage automatique Windows. |
| GET | `/api/update` | État de la mise à jour : version installée, dernière version publiée, statut, dernière erreur. |
| POST | `/api/update/check` | Vérifie tout de suite la dernière version sur GitHub. |
| POST | `/api/update/apply` | Télécharge, vérifie (SHA-256), installe la mise à jour et redémarre le serveur. |

## 8. Dépannage

| Symptôme | Cause probable / solution |
| --- | --- |
| « JEU DÉCONNECTÉ » alors que le jeu tourne | Le plugin n'était pas présent au lancement du jeu : relancez ETS2. Vérifiez `game.log.txt` : ligne `loading 'trucksim-gps-telemetry'`. |
| « DONNÉES INDISPONIBLES » | Lecteur de télémétrie intégré arrêté : le serveur compagnon le relance ; sinon bouton « Démarrer la télémétrie » ou « Installer / réparer la télémétrie », puis consultez Paramètres → Journal. |
| Téléphone : page inaccessible | Même Wi-Fi ? Pare-feu Windows port 2000 ? Bonne IP (Paramètres → Téléphone & réseau) ? |
| Chrome : « Impossible d'installer l'application » | Chrome exige une adresse HTTPS : Paramètres → Accès depuis Internet & Installer sur le téléphone (Chrome) → saisir l'authtoken ngrok, cliquer **Démarrer le tunnel ngrok**, puis ouvrir l'adresse `https://….ngrok-free.app/?token=…` dans Chrome (cliquer sur « Visit Site » si ngrok affiche sa page d'avertissement) et choisir ⋮ → **Installer l'application**. |
| Carte sans tuiles | Le premier affichage d'une zone télécharge les tuiles depuis GitHub (Internet requis une fois, puis cache local `.cache/tiles`). |
| Tracé bleu absent pendant une livraison | Le réseau routier ETS2 se télécharge une seule fois (~62 Mo, cache `.cache/roads`, état visible dans Paramètres → Réseau routier ETS2). Sans Internet, l'itinéraire calculé reste indisponible ; distance et temps du jeu restent affichés. Le tracé réapparaît dès que le réseau est prêt. |
| Plugin non détecté | Les DLL doivent être exactement celles de `tools/trucksim/plugins` (`bin\win_x64\plugins` et `win_x86\plugins`), puis relancer le jeu. |

## 9. Structure du projet

```
server.js                  Serveur compagnon (HTTP, WebSocket, normalisation, sécurité, traces)
roads.js                   Calcul d'itinéraire sur le réseau routier ETS2 (graphe + A*)
public/                    Application web (PWA)
  index.html, styles.css, app.js           Écran GPS
  settings.html, settings.css, settings.js Page Paramètres
  manifest.webmanifest, sw.js, icons/      PWA
  vendor/leaflet/                          Leaflet 1.9.4 (local)
data/ets2/                 Villes ETS2 + métadonnées de la carte (ETS2-map-toolkit)
desktop/RouteSync.cs       Application Windows : fenêtre, barre de contrôle (serveur / télémétrie), icône près de l'horloge, carte GPS intégrée (WebView2)
desktop/app.ico            Icône de l'application (générée par tools/make-app-icon.ps1)
tools/make-app-icon.ps1    Génère desktop/app.ico à partir de public/icons/icon-512.png
tools/trucksim/            Plugin du jeu (DLL x64/x86) + notice
tools/telemetry-reader/    Lecteur de télémétrie intégré (RouteSyncTelemetry.exe, sources, GPL-3.0)
tools/build-telemetry-reader.js  Recompile le lecteur de télémétrie (Roslyn)
tools/start-gps.vbs        Démarrage silencieux du serveur compagnon
tools/update-apply.js      Applique une mise à jour (copie les fichiers + relance le serveur et l'application si elle est ouverte)
tools/restart-server.ps1   Redémarre le serveur puis ouvre l'application (utilisé par l'installateur)
tools/stop-server.ps1      Arrête l'application et le serveur (utilisé par la désinstallation)
tools/build-release.ps1    Construit dist/ : archive applicative + installateur Inno Setup
tools/publish-release.js   Publie la version sur GitHub (git push + release + fichiers)
installer/routesync.iss     Script Inno Setup de l'installateur Windows
installer/launch.vbs       Ancien raccourci « RouteSync » : lance l'application de bureau (sinon serveur + navigateur)
docs/AUDIT.md, docs/ARCHITECTURE.md        Audit technique et architecture
.cache/tiles/              Cache des tuiles (généré)
.cache/roads/              Réseau routier ETS2 téléchargé une fois (généré)
.cache/trail.json          Tracé jaune enregistré : chemin déjà parcouru (généré)
.cache/config.json         Réglages serveur : accès depuis Internet, jeton, port externe (généré)
dist/                      Fichiers produits par npm run build (généré)
```

## 10. Mise à jour automatique (GitHub Releases)

La version de l'application est celle de `package.json` (`"version": "1.0.0"`). Chaque version publiée sur GitHub porte un tag `v1.0.0`, `v1.0.1`, `v1.0.2`, …

**Fonctionnement** :

1. Au démarrage (4 s après l'écoute) puis toutes les 6 h, le serveur interroge `https://api.github.com/repos/nolanofficiel/RouteSync/releases/latest`.
2. Si le tag est plus récent que la version installée et que la release contient `routesync-app.zip`, le statut passe à « Mise à jour disponible » (journal technique + carte **Paramètres → Mise à jour automatique**).
3. Avec `ROUTESYNC_AUTO_UPDATE=1` (défaut), le serveur télécharge l'archive, contrôle son empreinte SHA-256 (`routesync-app.zip.sha256`), l'extrait, puis `tools/update-apply.js` attend l'arrêt du serveur, copie les nouveaux fichiers et relance le serveur. La page se reconnecte seule. Si l'application de bureau `RouteSync.exe` est ouverte, elle est fermée, mise à jour, puis relancée dans le même état (fenêtre ouverte ou arrière-plan). Le bouton **Mettre à jour (vX.Y.Z)** de la barre de l'application permet aussi de lancer la mise à jour à la main dès qu'elle est détectée.
4. Sans installation automatique (ou si elle échoue), le bouton **Installer la version vX.Y.Z** dans Paramètres lance la même procédure.

**Publier une nouvelle version** (exemple v1.0.1) :

```bash
# 1. modifier le code puis "version": "1.0.1" dans package.json
npm run build                         # dist/ (archive + installateur Inno Setup)
git add -A && git commit -m "v1.0.1"
set GITHUB_TOKEN=ghp_...              # jeton GitHub avec droit d'écriture sur le dépôt
npm run release                       # push + tag v1.0.1 + release GitHub + fichiers joints
```

`tools/publish-release.js` envoie : `routesync-app.zip` (archive applicative, utilisée par la mise à jour automatique), `routesync-app.zip.sha256` et `RouteSync-Setup-<version>.exe` (installateur).

**Installer Inno Setup** (nécessaire pour `npm run build`) : https://jrsoftware.org/isdl.php — `tools/build-release.ps1` cherche `ISCC.exe` dans `%LOCALAPPDATA%\Programs\Inno Setup 6` et `C:\Program Files (x86)\Inno Setup 6`.

## 11. Crédits et licences

- **TruckSim-GPS/trucksim-gps-plugin** — plugin `trucksim-gps-telemetry.dll` (MIT), © TruckSim-GPS / RenCloud (scs-sdk-plugin).
- **Jonesyj83/trucksim-gps-server** — classes de lecture du SDK SCS et du serveur 1.2.0 reprises dans le lecteur intégré `RouteSyncTelemetry.exe` (GPL-3.0, voir `tools/telemetry-reader/LICENSE-GPL-3.0.txt`).
- **nulijiazaizhong/ETS2-map-toolkit** — tuiles de la carte ETS2 (code MIT, carte © SCS Software).
- **Rares-Muntean/TruckNav-Maps** — réseau routier ETS2 (`graph.bin`, `geometry.bin` : routes et géométrie réelles du jeu) utilisé pour calculer le tracé bleu ; téléchargé une fois puis mis en cache. Positions réelles des entrepôts d'ETS2 (`map-data/search.json`, entreprises et villes) extraites dans `data/ets2/Companies.json` pour placer le marqueur et le tracé bleu sur le point de livraison exact.
- **Leaflet** 1.9.4 (BSD-2-Clause).
- Carte et données du jeu : © SCS Software. Ce projet est un outil compagnon non officiel.

## 12. Support et communauté (Discord)

Besoin d'aide, une question, une idée ou un bug ? Rejoins le serveur Discord de RouteSync : **https://discord.gg/FJbK9V9wRR**

- Dans l'application Windows : bouton **Discord** dans la barre de contrôle, et entrée « Support : serveur Discord » dans le menu clic droit de l'icône près de l'horloge.
- Dans le navigateur / sur le téléphone : **Paramètres → Support & communauté → Rejoindre le serveur Discord**.
- L'API publique du serveur compagnon n'a pas besoin de lien avec Discord : aucune donnée n'est envoyée à Discord.
