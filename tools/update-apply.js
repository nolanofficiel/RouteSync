'use strict';

/*
 * RouteSync — application d'une mise a jour.
 * Lance par le serveur compagnon (tools/update-apply.js) juste avant qu'il s'arrete.
 *   1. attend l'arret de l'ancien serveur (PID),
 *   2. copie les nouveaux fichiers prepares par le serveur dans le dossier de l'application,
 *   3. relance le serveur en arriere-plan.
 * Les donnees utilisateur (.cache, etc.) ne sont jamais supprimees.
 */

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : '';
}

const staging = arg('staging');
const appDir = arg('app');
const oldPid = Number(arg('pid')) || 0;
const version = arg('version') || '?';
const cleanup = arg('cleanup');

function log(message) {
  try {
    const cacheDir = path.join(appDir, '.cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.appendFileSync(path.join(cacheDir, 'update.log'), `[${new Date().toISOString()}] ${message}\n`);
  } catch (_) { /* journal optionnel */ }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  log(`Application de la mise a jour v${version} (ancien serveur PID ${oldPid}, dossier ${appDir})`);
  if (!staging || !fs.existsSync(staging)) throw new Error('Dossier de mise a jour introuvable');
  if (!appDir || !fs.existsSync(appDir)) throw new Error("Dossier de l'application introuvable");

  // 1) Attendre l'arret de l'ancien serveur (max 20 s), sinon forcer.
  const started = Date.now();
  while (oldPid && alive(oldPid) && Date.now() - started < 20000) await wait(200);
  if (oldPid && alive(oldPid)) {
    log('Ancien serveur encore actif apres 20 s : arret force');
    try { process.kill(oldPid); } catch (_) { /* deja parti */ }
    await wait(800);
  }
  await wait(300);

  // 1b) Application de bureau (RouteSync.exe) : si elle tourne, elle verrouille son
  //     executable. On la ferme, on copie, puis on la relance en arriere-plan.
  let desktopWasRunning = false;
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq RouteSync.exe', '/NH'], { encoding: 'utf8', windowsHide: true });
    desktopWasRunning = /routesync\.exe/i.test(out);
  } catch (_) { desktopWasRunning = false; }
  if (desktopWasRunning) {
    log('RouteSync.exe en cours : fermeture avant la copie');
    try { execFileSync('taskkill', ['/F', '/IM', 'RouteSync.exe'], { windowsHide: true, timeout: 6000, stdio: 'ignore' }); } catch (_) { /* deja fermee */ }
    await wait(1200);
  }

  // 2) Copier les nouveaux fichiers par-dessus les anciens.
  const entries = fs.readdirSync(staging);
  for (const name of entries) {
    const src = path.join(staging, name);
    const dst = path.join(appDir, name);
    fs.cpSync(src, dst, { recursive: true, force: true });
  }
  log(`${entries.length} element(s) copie(s) : ${entries.join(', ')}`);

  // 3) Relancer le serveur (meme executable Node que celui qui a lance la mise a jour).
  const entry = path.join(appDir, 'server.js');
  const child = spawn(process.execPath, [entry], {
    cwd: appDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env },
  });
  child.unref();
  log(`Serveur relance (PID ${child.pid})`);

  // 3b) Relancer l'application de bureau si elle etait ouverte (en arriere-plan).
  if (desktopWasRunning) {
    const port = process.env.PORT || 2000;
    const t0 = Date.now();
    let up = false;
    while (Date.now() - t0 < 20000) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(800) });
        if (res.ok) { up = true; break; }
      } catch (_) { /* pas encore pret */ }
      await wait(300);
    }
    const exe = path.join(appDir, 'RouteSync.exe');
    if (fs.existsSync(exe)) {
      try {
        // Meme etat qu'avant la mise a jour : fenetre ouverte -> relance visible ; sinon en arriere-plan.
        let wasVisible = false;
        try {
          const marker = path.join(process.env.LOCALAPPDATA || '', 'RouteSync', 'visible');
          if (fs.existsSync(marker)) wasVisible = fs.readFileSync(marker, 'utf8').trim() === '1';
        } catch (_) { /* defaut : arriere-plan */ }
        const deskArgs = wasVisible ? [] : ['--tray'];
        if (process.env.PORT) deskArgs.push('--port', String(process.env.PORT));
        const app = spawn(exe, deskArgs, { cwd: appDir, detached: true, stdio: 'ignore', env: { ...process.env } });
        app.unref();
        log(`RouteSync.exe relance (PID ${app.pid}, ${wasVisible ? 'fenetre visible' : 'arriere-plan'}, serveur ${up ? 'pret' : 'en attente'})`);
      } catch (err) { log(`Relance de RouteSync.exe impossible : ${err.message}`); }
    }
  }

  // 4) Nettoyer le dossier temporaire de telechargement.
  if (cleanup) {
    try { fs.rmSync(cleanup, { recursive: true, force: true }); } catch (_) { /* rien */ }
  }
  process.exit(0);
}

main().catch((err) => {
  log(`Echec de la mise a jour : ${err && err.message ? err.message : err}`);
  process.exit(1);
});
