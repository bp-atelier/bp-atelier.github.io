#!/usr/bin/env node
/**
 * BP Atelier — Zero-Admin-Panel catalog.json sync script.
 *
 * Scans public GitHub repos under OWNER for root `app.json`, merges metadata
 * with `storefront/` images, `storefront/description(.hi).md`, optional
 * `storefront/metadata.json`, `README(.hi).md`, and GitHub Releases while
 * preserving manual overrides (e.g., `hidden`, `site` config) in catalog.json.
 *
 * Usage:
 *   node scripts/sync-catalog.mjs             # writes catalog.json
 *   node scripts/sync-catalog.mjs --dry-run   # previews changes without writing
 *
 * Optional env vars:
 *   GITHUB_TOKEN / GH_TOKEN  (raises rate limit from 60 to 1,000+ req/hr)
 *   GITHUB_OWNER             (default: bp-atelier)
 *   STOREFRONT_REPO          (default: bp-atelier.github.io)
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CATALOG_PATH = path.join(ROOT_DIR, 'catalog.json');

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');
const OWNER = process.env.GITHUB_OWNER || 'bp-atelier';
const STOREFRONT_REPO = process.env.STOREFRONT_REPO || 'bp-atelier.github.io';
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';

const SIZE_IGNORE_DIRS = /^(?:\.git|\.github|design|private|storefront|screenshots|docs|node_modules|\.vscode)\//i;
const SIZE_IGNORE_FILES = /(?:^|\/)(?:README(?:\.[a-z-]+)?\.md|LICENSE(?:\.[a-z]+)?|CHANGELOG\.md|CONTRIBUTING\.md|app\.json|Description_prompt\.txt|\.gitignore|\.gitattributes|.*\.penpot|.*\.psd|.*\.fig)$/i;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg)$/i;
const STOREFRONT_DIR_RE = /^storefront\/(?:screenshots\/)?[^/]+$/i;
const SCREENSHOTS_DIR_RE = /^screenshots\/[^/]+$/i;
const THUMB_FILE_RE = /^(?:storefront(?:\/screenshots)?|screenshots)\/(?:cover|thumbnail|thumb)\.[^/]+$/i;

function today() {
  return new Date().toISOString().slice(0, 10);
}

function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return bytes > 0 ? '< 1 KB' : '';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function locPair(val) {
  if (!val) return { en: '', hi: '' };
  if (typeof val === 'string') return { en: val, hi: '' };
  return { en: val.en || '', hi: val.hi || '' };
}

function hasHiGap(app) {
  return !!(app.name.en && !app.name.hi) || !!(app.shortDesc.en && !app.shortDesc.hi);
}

function normalizeApp(a) {
  const rn = Array.isArray(a.releaseNotes)
    ? a.releaseNotes.map((r) => ({
        version: r.version || '',
        date: r.date || '',
        notes: locPair(r.notes),
      }))
    : [];
  const revs = Array.isArray(a.reviews)
    ? a.reviews.map((r) => ({
        text: locPair(r.text),
        author: r.author || '',
      }))
    : [];
  const ld = a.longDesc
    ? {
        en: Array.isArray(a.longDesc.en)
          ? a.longDesc.en
          : typeof a.longDesc.en === 'string' && a.longDesc.en
            ? [a.longDesc.en]
            : [],
        hi: Array.isArray(a.longDesc.hi)
          ? a.longDesc.hi
          : typeof a.longDesc.hi === 'string' && a.longDesc.hi
            ? [a.longDesc.hi]
            : [],
      }
    : { en: [], hi: [] };

  return {
    slug: a.slug || '',
    name: locPair(a.name),
    version: a.version || 'v1.0.0',
    releaseDate: a.releaseDate || today(),
    lastUpdated: a.lastUpdated || a.releaseDate || today(),
    fileSize: a.fileSize || '',
    badge: locPair(a.badge),
    launchUrl: a.launchUrl || '',
    githubUrl: a.githubUrl || '',
    tags: Array.isArray(a.tags) ? a.tags : [],
    shortDesc: locPair(a.shortDesc),
    longDesc: ld,
    thumbnail: a.thumbnail || a.cover || '',
    images: Array.isArray(a.images) ? a.images : [],
    releaseNotes: rn,
    reviews: revs,
    hidden: Boolean(a.hidden),
    syncedFrom: a.syncedFrom || '',
  };
}

function resolveRelativeUrl(u, rawBase, baseDir = '') {
  const clean = String(u || '').trim();
  if (!rawBase || /^(?:https?:|data:|#|mailto:|tel:)/i.test(clean)) return clean;
  if (clean.startsWith('/')) {
    return `${rawBase}/${clean.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`;
  }
  const joined = baseDir && !/^storefront\//i.test(clean) ? `${baseDir}/${clean}` : clean;
  const parts = [];
  for (const seg of joined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return `${rawBase}/${parts.map(encodeURIComponent).join('/')}`;
}

function storefrontMdToParagraphs(md, rawBase = '', baseDir = 'storefront') {
  if (!md) return [];
  const cleaned = String(md)
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => `![${alt}](${resolveRelativeUrl(url, rawBase, baseDir)})`);
  return cleaned
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function readmeToParagraphs(md, rawBase = '') {
  if (!md) return [];
  const lines = md
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .split(/\r?\n/);
  const cleaned = [];
  let skipSection = false;
  for (const line of lines) {
    const t = line.trim();
    if (/^\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)$/.test(t) || /shields\.io|badgen\.net/i.test(t)) continue;
    if (/^<[^>]+>$/.test(t)) continue;
    if (/^#{1,6}\s+/.test(t)) {
      const heading = t.replace(/^#{1,6}\s+/, '').trim();
      if (/^(license|contributing|installation|development|setup|build|deploy|table of contents)$/i.test(heading)) {
        skipSection = true;
        continue;
      }
      skipSection = false;
      cleaned.push('', `## ${heading}`, '');
      continue;
    }
    if (skipSection) continue;
    cleaned.push(line.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => `![${alt}](${resolveRelativeUrl(url, rawBase, '')})`));
  }
  return cleaned
    .join('\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, 18);
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  if (!res.ok) return { ok: false, status: res.status, data: null };
  return { ok: true, status: res.status, data: await res.json() };
}

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  return res.text();
}

async function main() {
  const rawCatalog = await fs.readFile(CATALOG_PATH, 'utf8');
  const catalog = JSON.parse(rawCatalog);
  const apps = Array.isArray(catalog.apps) ? catalog.apps.map(normalizeApp) : [];

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'bp-atelier-catalog-sync',
  };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;

  console.log(`Scanning GitHub repos for ${OWNER}${DRY_RUN ? ' (dry-run)' : ''}...`);
  const repoRes = await fetchJson(`https://api.github.com/users/${encodeURIComponent(OWNER)}/repos?per_page=100`, headers);
  if (!repoRes.ok || !Array.isArray(repoRes.data)) {
    throw new Error(`Failed to list repos for ${OWNER} (HTTP ${repoRes.status})`);
  }

  let found = 0;
  let skipped = 0;

  for (const r of repoRes.data) {
    if (r.name.toLowerCase() === STOREFRONT_REPO.toLowerCase()) continue;
    const branch = r.default_branch || 'main';
    const rawBase = `https://raw.githubusercontent.com/${encodeURIComponent(OWNER)}/${encodeURIComponent(r.name)}/${encodeURIComponent(branch)}`;

    // 1. Check root app.json (opt-in flag for storefront)
    const appRes = await fetchJson(`${rawBase}/app.json`);
    const appJson = appRes.ok ? appRes.data : null;
    if (!appJson || !appJson.slug) {
      skipped++;
      continue;
    }

    // 2. Single Git Trees API call -> fileSize + images + available docs
    let autoSize = '';
    let autoThumbnail = '';
    let autoImages = [];
    const treePaths = new Set();
    const treeRes = await fetchJson(
      `https://api.github.com/repos/${encodeURIComponent(OWNER)}/${encodeURIComponent(r.name)}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
      headers
    );
    if (treeRes.ok && treeRes.data && Array.isArray(treeRes.data.tree)) {
      const blobs = treeRes.data.tree.filter((item) => item.type === 'blob');
      let totalBytes = 0;
      const sfImgs = [];
      const scImgs = [];
      const sfThumbs = [];
      const scThumbs = [];
      for (const b of blobs) {
        const p = b.path || '';
        treePaths.add(p.toLowerCase());
        if (STOREFRONT_DIR_RE.test(p) && IMAGE_EXT_RE.test(p)) {
          if (THUMB_FILE_RE.test(p)) sfThumbs.push(p);
          else sfImgs.push(p);
        } else if (SCREENSHOTS_DIR_RE.test(p) && IMAGE_EXT_RE.test(p)) {
          if (THUMB_FILE_RE.test(p)) scThumbs.push(p);
          else scImgs.push(p);
        }
        if (!SIZE_IGNORE_DIRS.test(p) && !SIZE_IGNORE_FILES.test(p)) {
          totalBytes += Number(b.size || 0);
        }
      }
      autoSize = formatBytes(totalBytes);
      const toRaw = (p) => `${rawBase}/${p.split('/').map(encodeURIComponent).join('/')}`;
      const pickedThumb = sfThumbs[0] || scThumbs[0] || '';
      if (pickedThumb) autoThumbnail = toRaw(pickedThumb);
      const chosen = sfImgs.length ? sfImgs : scImgs.length ? scImgs : pickedThumb ? [pickedThumb] : [];
      chosen.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
      autoImages = chosen.map(toRaw);
    }

    // 2b. Optional storefront/metadata.json fallback
    let sfMeta = null;
    if (!treePaths.size || treePaths.has('storefront/metadata.json')) {
      const mr = await fetchJson(`${rawBase}/storefront/metadata.json`);
      if (mr.ok) sfMeta = mr.data;
    }

    // 3. Description fallback: app.json longDesc -> storefront/description(.hi).md -> README(.hi).md
    let fallbackLongEn = [];
    let fallbackLongHi = [];
    let descSource = '';
    const hasJsonLongEn = !!(
      appJson.longDesc &&
      ((Array.isArray(appJson.longDesc.en) && appJson.longDesc.en.length > 0) ||
        (typeof appJson.longDesc.en === 'string' && appJson.longDesc.en.trim()))
    );
    const hasJsonLongHi = !!(
      appJson.longDesc &&
      ((Array.isArray(appJson.longDesc.hi) && appJson.longDesc.hi.length > 0) ||
        (typeof appJson.longDesc.hi === 'string' && appJson.longDesc.hi.trim()))
    );

    if (!hasJsonLongEn) {
      if (!treePaths.size || treePaths.has('storefront/description.md')) {
        const md = await fetchText(`${rawBase}/storefront/description.md`);
        if (md) {
          fallbackLongEn = storefrontMdToParagraphs(md, rawBase, 'storefront');
          if (fallbackLongEn.length) descSource = 'storefront/description.md';
        }
      }
      if (!fallbackLongEn.length && (!treePaths.size || treePaths.has('readme.md'))) {
        const md = await fetchText(`${rawBase}/README.md`);
        if (md) {
          fallbackLongEn = readmeToParagraphs(md, rawBase);
          if (fallbackLongEn.length) descSource = 'README.md';
        }
      }
    }

    if (!hasJsonLongHi) {
      if (!treePaths.size || treePaths.has('storefront/description.hi.md')) {
        const md = await fetchText(`${rawBase}/storefront/description.hi.md`);
        if (md) fallbackLongHi = storefrontMdToParagraphs(md, rawBase, 'storefront');
      }
      if (!fallbackLongHi.length && (!treePaths.size || treePaths.has('readme.hi.md'))) {
        const md = await fetchText(`${rawBase}/README.hi.md`);
        if (md) fallbackLongHi = readmeToParagraphs(md, rawBase);
      }
    }

    // 4. Optional GitHub Releases fallback
    let ghVersion = '';
    let ghReleases = [];
    const hasJsonRN = Array.isArray(appJson.releaseNotes) && appJson.releaseNotes.length > 0;
    if (!hasJsonRN || !appJson.version) {
      const relRes = await fetchJson(
        `https://api.github.com/repos/${encodeURIComponent(OWNER)}/${encodeURIComponent(r.name)}/releases?per_page=8`,
        headers
      );
      if (relRes.ok && Array.isArray(relRes.data) && relRes.data.length) {
        ghVersion = relRes.data[0].tag_name || '';
        ghReleases = relRes.data.map((rel) => ({
          version: rel.tag_name || '',
          date: String(rel.published_at || '').slice(0, 10),
          notes: { en: (rel.body || rel.name || '').trim(), hi: '' },
        }));
      }
    }

    // Merge with existing overrides
    const idx = apps.findIndex((a) => a.slug === appJson.slug);
    const existing = idx >= 0 ? apps[idx] : null;
    const createdDate = r.created_at ? r.created_at.slice(0, 10) : today();
    const pushedDate = r.pushed_at ? r.pushed_at.slice(0, 10) : createdDate;
    const sfTags = sfMeta
      ? [...new Set([...(Array.isArray(sfMeta.categories) ? sfMeta.categories : []), ...(Array.isArray(sfMeta.tags) ? sfMeta.tags : [])].filter(Boolean))]
      : [];
    const sfShortEn = sfMeta ? sfMeta.cardSummary || sfMeta.tagline || '' : '';
    const sfShort = sfShortEn ? { en: sfShortEn, hi: (existing && existing.shortDesc.hi) || '' } : null;
    const sfReviews = sfMeta && sfMeta.shareCopy ? [{ text: { en: String(sfMeta.shareCopy).trim(), hi: '' }, author: 'BP Atelier' }] : [];

    const merged = normalizeApp({
      slug: appJson.slug,
      name: appJson.name || (existing ? existing.name : { en: (sfMeta && sfMeta.name) || r.name, hi: '' }),
      version: appJson.version || ghVersion || (existing ? existing.version : 'v1.0.0'),
      releaseDate: appJson.releaseDate || (existing ? existing.releaseDate : createdDate),
      lastUpdated: appJson.lastUpdated || pushedDate,
      fileSize: appJson.fileSize || autoSize || (existing ? existing.fileSize : ''),
      badge: appJson.badge || (existing ? existing.badge : { en: '', hi: '' }),
      launchUrl: appJson.launchUrl || r.homepage || `https://${OWNER}.github.io/${r.name}/`,
      githubUrl: appJson.githubUrl || r.html_url,
      tags: Array.isArray(appJson.tags) && appJson.tags.length
        ? appJson.tags
        : sfTags.length
          ? sfTags
          : Array.isArray(r.topics) && r.topics.length
            ? r.topics
            : existing
              ? existing.tags
              : [],
      shortDesc: appJson.shortDesc || sfShort || (existing ? existing.shortDesc : { en: r.description || '', hi: '' }),
      longDesc: {
        en: hasJsonLongEn ? appJson.longDesc.en : fallbackLongEn.length ? fallbackLongEn : existing ? existing.longDesc.en : [],
        hi: hasJsonLongHi ? appJson.longDesc.hi : fallbackLongHi.length ? fallbackLongHi : existing ? existing.longDesc.hi : [],
      },
      thumbnail: appJson.thumbnail || appJson.cover || autoThumbnail || (existing ? existing.thumbnail : ''),
      images: Array.isArray(appJson.images) && appJson.images.length ? appJson.images : autoImages.length ? autoImages : existing ? existing.images : [],
      releaseNotes: hasJsonRN ? appJson.releaseNotes : ghReleases.length ? ghReleases : existing ? existing.releaseNotes : [],
      reviews: Array.isArray(appJson.reviews) && appJson.reviews.length ? appJson.reviews : existing && existing.reviews.length ? existing.reviews : sfReviews,
      hidden: existing ? existing.hidden : false,
      syncedFrom: `${OWNER}/${r.name}`,
    });

    if (idx >= 0) apps[idx] = merged;
    else apps.push(merged);
    found++;

    const notes = [idx >= 0 ? 'updated' : 'new'];
    if (autoSize && !appJson.fileSize) notes.push(`size ${autoSize}`);
    if (autoThumbnail && !(appJson.thumbnail || appJson.cover)) notes.push('thumb');
    if (autoImages.length && !(appJson.images && appJson.images.length)) notes.push(`${autoImages.length} img`);
    if (descSource) notes.push(descSource);
    if (fallbackLongHi.length && !hasJsonLongHi) notes.push('HI md');
    if (ghReleases.length && !hasJsonRN) notes.push(`${ghReleases.length} release(s)`);
    if (hasHiGap(merged)) notes.push('⚠ HI missing');
    console.log(`• ${merged.name.en || merged.slug} (${OWNER}/${r.name}) — ${notes.join(', ')}`);
  }

  const nextCatalog = { ...catalog, apps };
  const nextJson = JSON.stringify(nextCatalog, null, 2);
  const changed = nextJson !== rawCatalog.trimEnd();

  console.log(`\nChecked ${repoRes.data.length} repo(s): synced ${found}, skipped ${skipped} without app.json.`);
  if (!changed) {
    console.log('catalog.json is already up to date.');
    return;
  }

  if (DRY_RUN) {
    console.log('Dry-run mode: catalog.json was NOT modified.');
    return;
  }

  await fs.writeFile(CATALOG_PATH, nextJson, 'utf8');
  console.log('Updated catalog.json successfully.');
}

main().catch((err) => {
  console.error(`Sync failed: ${err.message}`);
  process.exit(1);
});
