'use strict';

/*
 * RouteSync — publication d'une version sur GitHub.
 *   1. construit dist\ (tools/build-release.ps1) sauf --skip-build,
 *   2. pousse la branche courante et le tag v<version> sur origin,
 *   3. cree la release GitHub v<version> et y joint l'archive applicative,
 *      son empreinte SHA-256 et l'installateur Windows.
 *
 * Usage :  GITHUB_TOKEN=... npm run release        (ou node tools/publish-release.js)
 *          options : --skip-build   --notes "texte de la release"
 * Le jeton doit avoir le droit d'ecrire dans le depot (scope "repo").
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const tag = `v${version}`;
const repo = process.env.ROUTESYNC_REPO || 'nolanofficiel/RouteSync';
const token = String(process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });
  if (r.status !== 0) {
    const out = `${(r.stderr || '')}${(r.stdout || '')}`.trim();
    throw new Error(`${cmd} ${args.join(' ')} a echoue : ${out}`);
  }
  return (r.stdout || '').trim();
}

// Git avec authentification par jeton sans l'ecrire dans la configuration du depot.
function git(args) {
  const extra = ['-c', 'credential.helper='];
  if (token) {
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    extra.push('-c', `http.extraheader=AUTHORIZATION: basic ${basic}`);
  }
  return run('git', [...extra, ...args]);
}

async function api(method, url, body, headers = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': `RouteSync/${version}`,
      ...headers,
    },
    body,
    signal: AbortSignal.timeout(300000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { /* reponse non JSON */ }
  if (!res.ok) throw new Error(`GitHub ${method} ${url} -> HTTP ${res.status} ${data && data.message ? data.message : text.slice(0, 200)}`);
  return data;
}

// Description de release lisible : reprise du message de commit (sujet + details),
// sans le pied de page automatique, puis sections d'installation.
function defaultReleaseNotes() {
  let message = '';
  try {
    message = run('git', ['log', '-1', '--format=%B', 'HEAD']);
  } catch (_) { /* message absent */ }
  message = message.replace(/🤖[\s\S]*$/u, '').trim();
  let section = '';
  if (message) {
    const lines = message.split(/\r?\n/);
    let subject = (lines.shift() || '').trim();
    subject = subject.replace(/^RouteSync\s+v?[\d.]+\s*:\s*/i, '').replace(/^v[\d.]+\s*:\s*/i, '');
    const rest = lines.join('\n').trim();
    section = `## Ce qui change\n\n**${subject}**${rest ? `\n\n${rest}` : ''}\n\n`;
  }
  return `${section}## Installation\n\n- Windows : \`RouteSync-Setup-${version}.exe\` (installateur 64 bits, Node.js inclus).\n- Mise à jour automatique depuis une version précédente de RouteSync.\n- Archive de l'application : \`routesync-app.zip\` et son empreinte \`routesync-app.zip.sha256\`.`;
}

async function main() {
  if (!token) throw new Error('Jeton GitHub manquant : definissez GITHUB_TOKEN (droit d\'ecriture sur le depot) avant de publier.');
  console.log(`Publication RouteSync v${version} vers ${repo}`);

  if (!process.argv.includes('--skip-build')) {
    console.log('Construction des fichiers de la version...');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'tools', 'build-release.ps1')], { cwd: ROOT, stdio: 'inherit' });
    if (r.status !== 0) throw new Error('Echec de la construction (tools/build-release.ps1)');
  }

  const assets = [
    path.join(ROOT, 'dist', 'routesync-app.zip'),
    path.join(ROOT, 'dist', 'routesync-app.zip.sha256'),
    path.join(ROOT, 'dist', `RouteSync-Setup-${version}.exe`),
  ];
  for (const file of assets) {
    if (!fs.existsSync(file)) throw new Error(`Fichier manquant : ${file}`);
  }

  // Depot git : tout doit etre valide, puis on pousse la branche et le tag.
  const status = run('git', ['status', '--porcelain']);
  if (status) throw new Error(`Des modifications ne sont pas validees. Faites un commit avant de publier :\n${status}`);
  const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  try {
    git(['rev-parse', '-q', `refs/tags/${tag}`]);
  } catch (_) {
    git(['tag', '-a', tag, '-m', `RouteSync v${version}`]);
  }
  git(['push', '-u', 'origin', branch]);
  git(['push', 'origin', tag]);

  // Release GitHub (creee si absente).
  let release = null;
  try {
    release = await api('GET', `https://api.github.com/repos/${repo}/releases/tags/${tag}`);
  } catch (_) { release = null; }
  if (!release) {
    const notesIdx = process.argv.indexOf('--notes');
    const notes = notesIdx >= 0 && process.argv[notesIdx + 1]
      ? process.argv[notesIdx + 1]
      : defaultReleaseNotes();
    release = await api('POST', `https://api.github.com/repos/${repo}/releases`, JSON.stringify({
      tag_name: tag,
      name: `v${version}`,
      body: notes,
      draft: false,
      prerelease: false,
    }), { 'Content-Type': 'application/json' });
    console.log('Release creee :', release.html_url);
  } else {
    console.log('Release existante :', release.html_url);
  }

  // Envoi des fichiers (remplace ceux qui portent deja le meme nom).
  for (const file of assets) {
    const name = path.basename(file);
    const existing = (release.assets || []).find((a) => a.name === name);
    if (existing) await api('DELETE', `https://api.github.com/repos/${repo}/releases/assets/${existing.id}`);
    const buf = fs.readFileSync(file);
    console.log(`Envoi de ${name} (${buf.length} octets)...`);
    const uploaded = await api('POST', `https://uploads.github.com/repos/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`, buf, { 'Content-Type': 'application/octet-stream' });
    console.log('  ->', uploaded.browser_download_url || uploaded.name);
  }
  console.log(`Publication terminee : ${release.html_url}`);
}

main().catch((err) => {
  console.error('Erreur :', err.message);
  process.exit(1);
});
