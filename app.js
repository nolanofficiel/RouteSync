'use strict';

(function () {
  const REPO = 'nolanofficiel/RouteSync';
  const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=100`;
  const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
  const FALLBACK_VERSION = '1.19.14';
  const INITIAL_VISIBLE = 6;

  const $ = (id) => document.getElementById(id);

  let releaseRows = [];
  let showAll = false;
  let loadedFromGitHub = false;

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function normalize(value) {
    return String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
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
    const releaseLink = $('latest-release-link');
    if (releaseLink && release.html_url) {
      releaseLink.href = release.html_url;
      releaseLink.innerHTML = `Lire les notes de version v${escapeHtml(version)} <span aria-hidden="true">→</span>`;
    }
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

  function searchText(release) {
    const pdf = String(release.body || '').replace(/[#*`>_\-[\]()]/g, ' ');
    return normalize(`${release.tag_name || ''} ${formatDate(release.published_at)} ${pdf}`);
  }

  function renderReleases(releases) {
    const body = $('releases-body');
    if (!body) return;
    const list = releases.filter((r) => r && !r.draft && !r.prerelease);
    if (!list.length) return;
    body.innerHTML = list.map((release, index) => {
      const version = String(release.tag_name || '').replace(/^v/i, '');
      const notes = release.body ? renderNotes(release.body) : '<p>Pas de description pour cette version.</p>';
      const latestTag = index === 0 ? '<span class="tag-latest">Dernière</span>' : '';
      return `<tr class="release-row${index === 0 ? ' is-latest' : ''}" data-search="${escapeHtml(searchText(release))}">
        <th scope="row"><a href="${escapeHtml(release.html_url)}" target="_blank" rel="noopener">v${escapeHtml(version)}</a>${latestTag}</th>
        <td class="nowrap">${escapeHtml(formatDate(release.published_at))}</td>
        <td><div class="rel-notes">${notes}</div></td>
      </tr>`;
    }).join('') + '<tr class="empty-row is-hidden" id="releases-empty"><td colspan="3"></td></tr>';
    indexReleaseRows();
  }

  function indexReleaseRows() {
    const body = $('releases-body');
    if (!body) return;
    releaseRows = Array.from(body.querySelectorAll('tr.release-row'));
    for (const row of releaseRows) {
      if (!row.dataset.search) row.dataset.search = normalize(row.textContent);
    }
    const empty = $('releases-empty');
    if (!empty && body) {
      const tr = document.createElement('tr');
      tr.className = 'empty-row is-hidden';
      tr.id = 'releases-empty';
      tr.innerHTML = '<td colspan="3"></td>';
      body.appendChild(tr);
    }
  }

  function applyReleaseView() {
    if (!releaseRows.length) return;
    const input = $('releases-filter');
    const query = normalize(input ? input.value.trim() : '');
    let matching = 0;
    releaseRows.forEach((row, index) => {
      const matches = !query || (row.dataset.search || '').includes(query);
      if (matches) matching += 1;
      const visible = matches && (query || showAll || index < INITIAL_VISIBLE);
      row.classList.toggle('is-hidden', !visible);
    });

    const empty = $('releases-empty');
    if (empty) {
      empty.classList.toggle('is-hidden', matching !== 0);
      if (matching === 0) empty.querySelector('td').textContent = `Aucune version ne correspond à « ${input ? input.value.trim() : ''} ».`;
    }

    const toggle = $('releases-toggle');
    if (toggle) {
      const hasMore = releaseRows.length > INITIAL_VISIBLE;
      toggle.hidden = !hasMore || Boolean(query);
      toggle.setAttribute('aria-expanded', showAll ? 'true' : 'false');
      if (hasMore) {
        toggle.textContent = showAll
          ? `Réduire aux ${INITIAL_VISIBLE} dernières versions`
          : `Afficher les ${releaseRows.length - INITIAL_VISIBLE} versions plus anciennes`;
      }
    }

    const status = $('releases-status');
    if (status) {
      const total = releaseRows.length;
      if (query) {
        status.textContent = `${matching} version${matching > 1 ? 's' : ''} trouvée${matching > 1 ? 's' : ''} sur ${total}.`;
      } else if (loadedFromGitHub) {
        status.textContent = showAll
          ? `${total} versions affichées, chargées depuis GitHub.`
          : `${Math.min(INITIAL_VISIBLE, total)} dernières versions affichées sur ${total} — chargées depuis GitHub.`;
      }
    }
  }

  function setupReleaseControls() {
    const input = $('releases-filter');
    if (input) {
      input.addEventListener('input', () => {
        if (showAll) showAll = false;
        applyReleaseView();
      });
    }
    const toggle = $('releases-toggle');
    if (toggle) {
      toggle.addEventListener('click', () => {
        showAll = !showAll;
        applyReleaseView();
      });
    }
  }

  async function loadReleases() {
    const status = $('releases-status');
    try {
      const res = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const releases = await res.json();
      if (!Array.isArray(releases) || !releases.length) throw new Error('Aucune version');
      const list = releases.filter((r) => r && !r.draft && !r.prerelease);
      if (!list.length) throw new Error('Aucune version');
      loadedFromGitHub = true;
      setDownloadLinks(list[0]);
      renderReleases(releases);
      applyReleaseView();
    } catch (error) {
      indexReleaseRows();
      applyReleaseView();
      if (status) {
        status.textContent = `Impossible de charger la liste complète depuis GitHub (${error.message}). Le bouton de téléchargement pointe vers la version v${FALLBACK_VERSION}.`;
      }
    }
  }

  function setupActiveNav() {
    const links = Array.from(document.querySelectorAll('.nav a[href^="#"]'));
    if (!links.length || !('IntersectionObserver' in window)) return;
    const map = new Map();
    for (const link of links) {
      const id = link.getAttribute('href').slice(1);
      const section = document.getElementById(id);
      if (section) map.set(section, link);
    }
    const setActive = (activeLink) => {
      for (const link of links) {
        const active = link === activeLink;
        link.classList.toggle('is-active', active);
        if (active) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
    };
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const link = map.get(entry.target);
          if (link) setActive(link);
        }
      }
    }, { rootMargin: '-40% 0px -50% 0px', threshold: 0 });
    for (const section of map.keys()) observer.observe(section);
  }

  setupReleaseControls();
  setupActiveNav();
  indexReleaseRows();
  loadReleases();
})();
