'use strict';

/*
 * ETS2 GPS — application d'une mise a jour.
 * Lance par le serveur compagnon (tools/update-apply.js) juste avant qu'il s'arrete.
 *   1. attend l'arret de l'ancien serveur (PID),
 *   2. copie les nouveaux fichiers prepares par le serveur dans le dossier de l'application,
 *   3. relance le serveur en arriere-plan.
 * Les donnees utilisateur (.cache, etc.) ne sont jamais supprimees.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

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
