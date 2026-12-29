# tools/trucksim — plugin, serveur de télémétrie et installation

Ce dossier contient **tous** les composants tiers nécessaires à la télémétrie ETS2. Ils sont fournis avec l'application (archive de mise à jour et installateur Windows) : rien n'est téléchargé sur Internet pendant l'installation.

| Élément | Rôle | Origine | Licence |
| --- | --- | --- | --- |
| `plugins/win_x64/trucksim-gps-telemetry.dll` (MD5 `ad8a04a88e9b35f153facdffef4ecf94`) | Plugin du jeu (64 bits) | [TruckSim-GPS/trucksim-gps-plugin](https://github.com/TruckSim-GPS/trucksim-gps-plugin) | MIT |
| `plugins/win_x86/trucksim-gps-telemetry.dll` (MD5 `7b37089f5c3d503e73368dfde3f841f1`) | Plugin du jeu (32 bits) | idem | MIT |
| `server/` | TruckSim GPS Telemetry Server v1.2.0 (exécutable, configuration, `dependencies/`, plugins d'origine), copie non modifiée de la release officielle | [Jonesyj83/trucksim-gps-server](https://github.com/Jonesyj83/trucksim-gps-server/releases/tag/v1.2.0) | GPL-3.0 |
| `install-server.ps1` | Installe et configure le serveur de télémétrie à partir de `server/` | ce projet | — |

## Installation

Rien à télécharger : tout est déjà dans l'application.

- **Bouton « Installation automatique »** (écran « JEU DÉCONNECTÉ » ou Paramètres) : trouve ETS2, copie les deux DLL dans `<ETS2>\bin\win_x64\plugins\` et `win_x86\plugins\`, installe le serveur de télémétrie dans `C:\Program Files\TruckSim GPS Telemetry Server` (demande l'accord administrateur), enregistre le chemin du jeu, ajoute la réserve d'URL `http://+:31377/`, les règles pare-feu (31377 et 2000) et le démarrage Windows, puis lance le serveur.
- **Installateur Windows** (`RouteSync-Setup-<version>.exe`) : la tâche « Installer le serveur de télémétrie sur le PC » exécute `install-server.ps1` avec les fichiers inclus, puis « Démarrer RouteSync… » lance le serveur compagnon et l'installation automatique complète.

## Manuel (si besoin)

```powershell
# En administrateur : copie server/ vers Program Files, configure et demarre le serveur
powershell -ExecutionPolicy Bypass -File tools\trucksim\install-server.ps1
```

Puis copier les DLL de `plugins/win_x64/` et `plugins/win_x86/` dans le dossier `plugins` du jeu (ou utiliser le bouton « Installation automatique »). Vérifier `http://127.0.0.1:31377/api/ets2/telemetry`.

Le serveur de télémétrie vérifie lui-même l'empreinte MD5 des deux DLL dans le dossier du jeu (assistant sinon).
Le serveur compagnon (`server.js`) relance automatiquement `TruckSimGPS_Server.exe` s'il ne répond plus.
