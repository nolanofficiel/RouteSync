'use strict';

(function () {
  const REPO = 'nolanofficiel/RouteSync';
  const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=100`;
  const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
  const FALLBACK_VERSION = '1.19.14';

  const $ = (id) => document.getElementById(id);

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function formatSize(bytes) {
    if (!bytes || !Number.isFinite(bytes)) return '';
    const mo = bytes / (1024 * 1024);
    return `${mo.toFixed(mo >= 10 ? 0 : 1).replace('.', ',')} Mo`;
  }

  function inlineMd(text) {
    return escapeHtml(text)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  }

  // Rendu Markdown simple : titres, listes a puces, paragraphes, gras, code, liens.
  function renderNotes(markdown) {
    const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
    const html = [];
    let inList = false;
    const closeList = () => { if (inList) { html.push('</ul>'); inList = false; } };
    for (const raw of lines) {
      const line = raw.trimEnd();
      const trimmed = line.trim();
      if (!trimmed) { closeList(); continue; }
      if (/^#{1,6}\s+/.test(trimmed)) {
        closeList();
        html.push(`<span class="rel-h">${inlineMd(trimmed.replace(/^#{1,6}\s+/, ''))}</span>`);
      } else if (/^[-*]\s+/.test(trimmed)) {
        if (!inList) { html.push('<ul>'); inList = true; }
        html.push(`<li>${inlineMd(trimmed.replace(/^[-*]\s+/, ''))}</li>`);
      } else if (/^\d+[.)]\s+/.test(trimmed)) {
        if (!inList) { html.push('<ul>'); inList = true; }
        html.push(`<li>${inlineMd(trimmed.replace(/^\d+[.)]\s+/, ''))}</li>`);
      } else {
        closeList();
        html.push(`<p>${inlineMd(trimmed)}</p>`);
      }
    }
    closeList();
    return html.join('');
  }

  function setDownloadLinks(release) {
    const installer = (release.assets || []).find((asset) => /^RouteSync-Setup-.*\.exe$/i.test(asset.name));
    const url = installer ? installer.browser_download_url : `${RELEASES_PAGE}/tag/${release.tag_name}`;
    for (const id of ['download-btn', 'download-btn-2', 'hero-download']) {
      const el = $(id);
      if (el) el.href = url;
    }
    const version = String(release.tag_name || '').replace(/^v/i, '');
    const versionEl = $('latest-version');
    if (versionEl && version) versionEl.textContent = `v${version}`;
    if (installer) {
      const fileEl = $('download-file');
      if (fileEl) fileEl.textContent = installer.name;
      const size = formatSize(installer.size);
      const metaEl = $('download-meta');
      if (metaEl) metaEl.textContent = `Installateur Windows 64 bits, Node.js inclus${size ? ` (${size})` : ''}. Version publiée le ${formatDate(release.published_at)}.`;
      const dlSize = $('download-size');
      if (dlSize && size) dlSize.textContent = size;
    }
  }

  function renderReleases(releases) {
    const body = $('releases-body');
    if (!body) return;
    const list = releases.filter((r) => r && !r.draft && !r.prerelease);
    if (!list.length) return;
    body.innerHTML = list.map((release) => {
      const version = String(release.tag_name || '').replace(/^v/i, '');
      const notes = release.body ? renderNotes(release.body) : '<p>Pas de description pour cette version.</p>';
      return `<tr>
        <th scope="row"><a href="${escapeHtml(release.html_url)}" target="_blank" rel="noopener">v${escapeHtml(version)}</a></th>
        <td class="nowrap">${escapeHtml(formatDate(release.published_at))}</td>
        <td><div class="rel-notes">${notes}</div></td>
      </tr>`;
    }).join('');
    const status = $('releases-status');
    if (status) status.textContent = `${list.length} versions affichées, chargées depuis GitHub.`;
  }

  async function loadReleases() {
    const status = $('releases-status');
    try {
      const res = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const releases = await res.json();
      if (!Array.isArray(releases) || !releases.length) throw new Error('Aucune version');
      const latest = releases.find((r) => r && !r.draft && !r.prerelease) || releases[0];
      setDownloadLinks(latest);
      renderReleases(releases);
    } catch (error) {
      if (status) {
        status.textContent = `Impossible de charger la liste complète depuis GitHub (${error.message}). Le bouton de téléchargement pointe vers la version v${FALLBACK_VERSION}.`;
      }
    }
  }

  loadReleases();
})();
