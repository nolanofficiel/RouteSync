# tools/trucksim — plugin de télémétrie du jeu

Ce dossier contient le **plugin** que le jeu Euro Truck Simulator 2 charge pour écrire la télémétrie
dans la mémoire partagée `Local\TSGPSTelemetry`. Il est fourni avec l'application (archive de mise à
jour et installateur Windows) : rien n'est téléchargé sur Internet pendant l'installation.

| Élément | Rôle | Origine | Licence |
| --- | --- | --- | --- |
| `plugins/win_x64/trucksim-gps-telemetry.dll` (MD5 `ad8a04a88e9b35f153facdffef4ecf94`) | Plugin du jeu (64 bits) | [TruckSim-GPS/trucksim-gps-plugin](https://github.com/TruckSim-GPS/trucksim-gps-plugin) | MIT |
| `plugins/win_x86/trucksim-gps-telemetry.dll` (MD5 `7b37089f5c3d503e73368dfde3f841f1`) | Plugin du jeu (32 bits) | idem | MIT |

La lecture de la mémoire partagée est faite par le **lecteur intégré à RouteSync**
(`tools/telemetry-reader/RouteSyncTelemetry.exe`). Aucun serveur externe (TruckSim GPS Telemetry
Server, port 31377, dossier Program Files, règle de démarrage Windows) n'est nécessaire ni installé.

## Installation

Rien à télécharger : tout est déjà dans l'application.

- **Bouton « Installation automatique »** (écran « JEU DÉCONNECTÉ » ou Paramètres) : trouve ETS2,
  copie les deux DLL dans `<ETS2>\bin\win_x64\plugins\` et `win_x86\plugins\`, enregistre le chemin
  du jeu pour RouteSync, puis lance le lecteur de télémétrie intégré. Aucun droit administrateur.
- **Installateur Windows** (`RouteSync-Setup-<version>.exe`) : « Démarrer RouteSync, installer le
  plugin dans le jeu et ouvrir l'application » lance l'installation automatique complète.

## Manuel (si besoin)

Copier `plugins/win_x64/trucksim-gps-telemetry.dll` dans `<ETS2>\bin\win_x64\plugins\` et
`plugins/win_x86/trucksim-gps-telemetry.dll` dans `<ETS2>\bin\win_x86\plugins\`, puis relancer le jeu.
Vérifier dans Paramètres → Connexion au jeu : « Plugin de télémétrie : révision 17 ».
