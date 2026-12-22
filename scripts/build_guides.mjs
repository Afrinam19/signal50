#!/usr/bin/env node
/**
 * Zero-dependency destination-page generator for Signal50 guides.
 *
 * Usage:
 *   node scripts/build_guides.mjs
 *
 * Reads:
 *   - content/guides/_config.json   (shared author, LinkedIn, Substack & booking URLs)
 *   - content/guides/*.md           (one Markdown file per destination page)
 *
 * Writes:
 *   - guides/<slug>.html            (standalone, printable, interactive editorial page)
 *   - guides/<slug>.substack.md     (clean Substack-paste-ready Markdown; tables flattened to lists)
 *   - guides/index.html             (public hub listing all guides)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'content', 'guides');
const OUT_DIR = path.join(ROOT, 'guides');
const CONFIG_PATH = path.join(SRC_DIR, '_config.json');

// Keep outbound public pages free of internal tooling terms or sensitive metrics.
const SAFETY_RULES = [
  { label: 'internal scoring jargon', re: /\b(harvest ?api|z[- ]?score|baseline median|weighted score|signal50|alchemi[sz]e)\b/i },
  { label: 'internal revenue metric', re: /\$\d+(?:\.\d+)?\s*(?:m|b|mm|bn)\+?\s*(?:arr|mrr|revenue|pipeline)\b/i },
  { label: 'unwanted profile subtitle', re: /\bgemini\s*(?:&|and)\s*(?:enterprise\s+)?agents\b/i }
];

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(raw) {
  const u = String(raw || '').trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u)) return u;
  return '';
}

function parseFrontmatter(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text.trim() };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    meta[kv[1].trim()] = val;
  }
  return { meta, body: m[2].trim() };
}

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'guide';
}

function renderInline(text) {
  let out = escHtml(text);
  // Inline code first so markers inside backticks stay untouched
  const codes = [];
  out = out.replace(/`([^`]+)`/g, (_, c) => {
    const idx = codes.length;
    codes.push(`<code>${c}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  // Links [label](url)
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  // Bold then italic
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codes[Number(i)]);
  return out;
}

function parseTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map(c => c.trim());
}

function isTableSep(line) {
  return /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(line.trim());
}

function markdownToHtml(md, slug) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let i = 0;
  let checkCount = 0;
  let inSection = false;

  const closeSection = () => {
    if (inSection) {
      html.push('</section>');
      inSection = false;
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { i++; continue; }

    if (/^---+$/.test(trimmed)) {
      closeSection();
      html.push('<hr class="rule" />');
      i++;
      continue;
    }

    const h2 = trimmed.match(/^##\s+(.+)$/);
    if (h2) {
      closeSection();
      const id = slugify(h2[1]);
      html.push(`<section class="guide-section" aria-labelledby="${escHtml(id)}">`);
      html.push(`<h2 id="${escHtml(id)}">${renderInline(h2[1])}</h2>`);
      inSection = true;
      i++;
      continue;
    }

    const h3 = trimmed.match(/^###\s+(.+)$/);
    if (h3) {
      html.push(`<h3>${renderInline(h3[1])}</h3>`);
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const qLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      html.push(`<blockquote class="callout">${qLines.map(renderInline).join('<br />')}</blockquote>`);
      continue;
    }

    // Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = parseTableRow(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map(h => `<th scope="col">${renderInline(h)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows.map(r => `<tr>${headers.map((_, ci) => `<td>${renderInline(r[ci] || '')}</td>`).join('')}</tr>`).join('')}</tbody>`;
      html.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Task checklist (- [ ] or - [x])
    if (/^-\s+\[[ xX]\]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^-\s+\[[ xX]\]\s+/.test(lines[i].trim())) {
        const m = lines[i].trim().match(/^-\s+\[([ xX])\]\s+(.+)$/);
        checkCount += 1;
        const cid = `chk-${checkCount}`;
        const checkedAttr = m[1].toLowerCase() === 'x' ? ' checked' : '';
        items.push(
          `<li class="task-item">` +
            `<label class="task-label" for="${cid}">` +
              `<input class="task-box" type="checkbox" id="${cid}" data-guide-check="${escHtml(slug)}:${cid}"${checkedAttr} />` +
              `<span class="task-mark" aria-hidden="true"></span>` +
              `<span class="task-text">${renderInline(m[2])}</span>` +
            `</label>` +
          `</li>`
        );
        i++;
      }
      html.push(`<ul class="task-list">${items.join('')}</ul>`);
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim()) && !/^-\s+\[[ xX]\]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInline(lines[i].trim().replace(/^[-*]\s+/, ''))}</li>`);
        i++;
      }
      html.push(`<ul class="bullet-list">${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInline(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i++;
      }
      html.push(`<ol class="num-list">${items.join('')}</ol>`);
      continue;
    }

    // Paragraph
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{2,3}\s|>|---+$|[-*]\s|\d+\.\s)/.test(lines[i].trim()) &&
      !(lines[i].trim().includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) {
      pLines.push(lines[i].trim());
      i++;
    }
    html.push(`<p>${renderInline(pLines.join(' '))}</p>`);
  }

  closeSection();
  return { html: html.join('\n'), checkCount };
}

/**
 * Convert guide Markdown into Substack-paste-ready Markdown.
 * Substack's editor does not parse piped Markdown tables on paste, so tables are
 * flattened into clean, scannable bullet lists, and task checkboxes become ☐ items.
 */
function toSubstackMarkdown(meta, body, cfg, liveUrl) {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  out.push(`# ${meta.title}`);
  if (meta.subtitle) out.push(`*${meta.subtitle}*`);
  out.push('');

  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = parseTableRow(trimmed);
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        const cols = parseTableRow(lines[i]);
        if (headers.length === 2) {
          out.push(`- **Instead of:** ${cols[0] || ''} → **Say:** ${cols[1] || ''}`);
        } else if (headers.length >= 3) {
          const lead = cols[0] || '';
          const qty = cols[1] ? ` (${cols[1]} ${headers[1].toLowerCase()})` : '';
          const rest = cols.slice(2).map((c, idx) => `${headers[idx + 2]}: ${c}`).join(' · ');
          out.push(`- **${lead}${qty}** — ${rest}`);
        }
        i++;
      }
      out.push('');
      continue;
    }
    const task = lines[i].match(/^(\s*)-\s+\[[ xX]\]\s+(.+)$/);
    if (task) {
      out.push(`${task[1]}- ☐ ${task[2]}`);
      i++;
      continue;
    }
    out.push(lines[i]);
    i++;
  }

  const cta = resolveCta(meta, cfg);
  out.push('');
  out.push('---');
  out.push('');
  out.push(`**Interactive & printable version:** [Open the 1-page checklist (checkable + Save as PDF)](${liveUrl})`);
  out.push('');
  out.push(`**${cta.heading}** ${cta.copy} [${cta.button}](${cta.url})`);
  if (meta.credit) {
    out.push('');
    out.push(`*${meta.credit}*`);
  }
  out.push('');
  out.push(`— **${cfg.author}** | ${cfg.role} | ${cfg.linkedin_url}`);
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function resolveCta(meta, cfg) {
  const linkedin = safeUrl(cfg.linkedin_url) || 'https://www.linkedin.com/in/afrina-m/';
  const type = String(meta.cta_type || 'coaching').toLowerCase();
  const explicitUrl = safeUrl(meta.cta_url);

  if (type === 'audit') {
    const url = explicitUrl || safeUrl(cfg.audit_intake_url) || linkedin;
    const isDirect = Boolean(explicitUrl || safeUrl(cfg.audit_intake_url));
    return {
      heading: 'Want a second set of eyes on one workflow?',
      copy: isDirect
        ? 'Fill out the 60-second sprint intake form and if it is a fit I will send a booking link within 48 hours.'
        : 'Running a growing business and want to turn one manual bottleneck into a dependable AI workflow?',
      button: isDirect ? 'Open 60-second sprint intake →' : 'Message "AUDIT" on LinkedIn →',
      url
    };
  }
  if (type === 'newsletter') {
    const url = explicitUrl || safeUrl(cfg.substack_url) || linkedin;
    const isDirect = Boolean(explicitUrl || safeUrl(cfg.substack_url));
    return {
      heading: `Read ${cfg.newsletter_name || 'the Saturday Dispatch'}`,
      copy: 'One practical breakdown every Saturday on taking AI products from prototype to production.',
      button: isDirect ? 'Subscribe free →' : 'Follow on LinkedIn →',
      url
    };
  }
  // Default: coaching
  const url = explicitUrl || safeUrl(cfg.coaching_url) || linkedin;
  const isDirect = Boolean(explicitUrl || safeUrl(cfg.coaching_url));
  return {
    heading: 'Prepping for an AI PM pivot or mock loop?',
    copy: isDirect
      ? 'Book a focused 1:1 session for rubric practice, portfolio review, and candid feedback on your target role.'
      : 'If you want focused 1:1 mock-loop or portfolio feedback, message me directly with your target role and timeline.',
    button: isDirect ? 'Book 1:1 coaching / mock loop →' : 'Message "COACH" on LinkedIn →',
    url
  };
}

const SHARED_CSS = `
  :root {
    --paper: #F6F3EC;
    --sheet: #FFFFFF;
    --ink: #161920;
    --ink-soft: #3D4350;
    --muted: #5E6575;
    --rule: #DDD6C8;
    --rule-soft: #ECE7DC;
    --accent: #C4431F;
    --accent-dark: #9F3315;
    --accent-tint: #FBF1ED;
    --tint: #F4F0E8;
    --radius: 10px;
    --font-serif: "Newsreader", Georgia, "Times New Roman", serif;
    --font-sans: "Plus Jakarta Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  *, *::before, *::after { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    padding: 0 16px 56px;
    background: var(--paper);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 15px;
    line-height: 1.58;
    -webkit-font-smoothing: antialiased;
  }
  a { color: var(--accent); text-underline-offset: 3px; }
  a:hover { color: var(--accent-dark); }
  .toolbar {
    max-width: 820px;
    margin: 0 auto;
    padding: 16px 0 14px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .toolbar-left {
    display: flex;
    align-items: center;
    gap: 14px;
    font-size: 13px;
  }
  .back-link {
    color: var(--muted);
    text-decoration: none;
    font-weight: 600;
  }
  .back-link:hover { color: var(--ink); text-decoration: underline; }
  .progress-wrap {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    font-family: var(--font-mono);
    font-size: 11.5px;
    font-weight: 600;
    color: var(--ink-soft);
  }
  .progress-track {
    display: block;
    width: 96px;
    height: 7px;
    border-radius: 999px;
    background: var(--rule);
    overflow: hidden;
  }
  .progress-fill {
    display: block;
    height: 100%;
    width: 0%;
    background: var(--accent);
    border-radius: 999px;
    transition: width 180ms ease;
  }
  .toolbar-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .btn {
    appearance: none;
    border: 1px solid var(--rule);
    background: var(--sheet);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 12.5px;
    font-weight: 700;
    padding: 7px 13px;
    border-radius: 7px;
    cursor: pointer;
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: border-color 140ms ease, background-color 140ms ease, transform 120ms ease;
  }
  .btn:hover { border-color: var(--ink); background: var(--tint); color: var(--ink); }
  .btn:active { transform: translateY(0.5px); }
  .btn-primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #FFFFFF;
  }
  .btn-primary:hover { background: var(--accent-dark); border-color: var(--accent-dark); color: #FFFFFF; }
  .sheet {
    max-width: 820px;
    margin: 0 auto;
    background: var(--sheet);
    border: 1px solid var(--rule);
    border-radius: var(--radius);
    box-shadow: 0 1px 2px rgba(22, 25, 32, 0.04), 0 14px 36px rgba(22, 25, 32, 0.06);
    padding: 44px 48px 36px;
  }
  .doc-header {
    padding-bottom: 22px;
    border-bottom: 2px solid var(--ink);
    margin-bottom: 26px;
  }
  .eyebrow {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.11em;
    text-transform: uppercase;
    color: var(--accent);
    margin: 0 0 10px;
  }
  h1 {
    font-family: var(--font-serif);
    font-size: clamp(1.95rem, 4vw, 2.55rem);
    font-weight: 600;
    line-height: 1.12;
    letter-spacing: -0.02em;
    color: var(--ink);
    margin: 0 0 12px;
    text-wrap: balance;
  }
  .subtitle {
    font-size: 16.5px;
    line-height: 1.5;
    color: var(--ink-soft);
    margin: 0 0 16px;
    max-width: 64ch;
    text-wrap: balance;
  }
  .meta-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 18px;
    font-size: 12.5px;
    color: var(--muted);
    font-weight: 500;
  }
  .callout {
    margin: 0 0 28px;
    padding: 15px 18px;
    background: var(--tint);
    border-left: 3px solid var(--accent);
    border-radius: 0 6px 6px 0;
    font-size: 14.5px;
    line-height: 1.56;
    color: var(--ink);
  }
  .guide-section {
    margin: 0 0 28px;
    padding-top: 2px;
  }
  h2 {
    font-family: var(--font-sans);
    font-size: 1.08rem;
    font-weight: 800;
    letter-spacing: -0.01em;
    color: var(--ink);
    margin: 0 0 10px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--rule-soft);
  }
  h3 {
    font-size: 0.96rem;
    font-weight: 700;
    margin: 16px 0 6px;
    color: var(--ink);
  }
  p { margin: 0 0 12px; color: var(--ink-soft); }
  p strong { color: var(--ink); }
  .task-list {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .task-item { margin: 0; }
  .task-label {
    display: grid;
    grid-template-columns: 20px 1fr;
    gap: 12px;
    align-items: start;
    padding: 10px 12px;
    border: 1px solid var(--rule-soft);
    border-radius: 7px;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease;
  }
  .task-label:hover {
    background: var(--paper);
    border-color: var(--rule);
  }
  .task-box {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
    pointer-events: none;
  }
  .task-mark {
    width: 19px;
    height: 19px;
    margin-top: 2px;
    border: 1.75px solid #8E897E;
    border-radius: 4px;
    background: #FFFFFF;
    position: relative;
    transition: background-color 130ms ease, border-color 130ms ease;
  }
  .task-box:focus-visible + .task-mark {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .task-box:checked + .task-mark {
    background: var(--accent);
    border-color: var(--accent);
  }
  .task-box:checked + .task-mark::after {
    content: "";
    position: absolute;
    left: 5px;
    top: 2px;
    width: 5px;
    height: 9px;
    border: solid #FFFFFF;
    border-width: 0 2px 2px 0;
    transform: rotate(45deg);
  }
  .task-text {
    font-size: 14.5px;
    line-height: 1.5;
    color: var(--ink-soft);
    transition: color 130ms ease, opacity 130ms ease;
  }
  .task-text strong { color: var(--ink); }
  .task-box:checked ~ .task-text {
    color: var(--muted);
    text-decoration: line-through;
    text-decoration-color: rgba(94, 101, 117, 0.45);
  }
  .bullet-list, .num-list {
    margin: 8px 0 12px 20px;
    padding: 0;
    color: var(--ink-soft);
  }
  .bullet-list li, .num-list li { margin-bottom: 6px; }
  .table-wrap {
    margin: 12px 0 14px;
    overflow-x: auto;
    border: 1px solid var(--rule);
    border-radius: 7px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13.5px;
    line-height: 1.45;
  }
  th {
    text-align: left;
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--ink);
    background: var(--tint);
    padding: 9px 12px;
    border-bottom: 1px solid var(--rule);
  }
  td {
    padding: 9px 12px;
    border-bottom: 1px solid var(--rule-soft);
    color: var(--ink-soft);
    vertical-align: top;
  }
  tr:last-child td { border-bottom: none; }
  table:has(th:nth-child(3)) td:first-child { font-weight: 700; color: var(--ink); }
  table:not(:has(th:nth-child(3))) td:first-child { color: var(--muted); }
  table:not(:has(th:nth-child(3))) td:last-child { color: var(--ink); font-weight: 600; }
  code {
    font-family: var(--font-mono);
    font-size: 0.88em;
    background: var(--tint);
    padding: 1px 5px;
    border-radius: 4px;
  }
  .rule { border: none; border-top: 1px solid var(--rule); margin: 24px 0; }
  .cta-block {
    margin-top: 30px;
    padding: 20px 22px;
    background: var(--accent-tint);
    border: 1px solid rgba(196, 67, 31, 0.22);
    border-radius: 8px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 14px 20px;
  }
  .cta-copy { flex: 1 1 320px; }
  .cta-title {
    font-size: 15.5px;
    font-weight: 800;
    color: var(--ink);
    margin: 0 0 4px;
  }
  .cta-text {
    font-size: 13.5px;
    color: var(--ink-soft);
    margin: 0;
  }
  .newsletter-strip {
    margin-top: 12px;
    padding: 13px 18px;
    background: var(--tint);
    border: 1px solid var(--rule);
    border-radius: 8px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 16px;
    font-size: 13.5px;
    color: var(--ink-soft);
  }
  .doc-footer {
    margin-top: 28px;
    padding-top: 18px;
    border-top: 1px solid var(--rule);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .author-name {
    font-size: 14px;
    font-weight: 800;
    color: var(--ink);
    margin: 0;
  }
  .author-line {
    font-size: 13px;
    color: var(--muted);
    margin: 0;
  }
  .author-line a { color: var(--muted); }
  .author-line a:hover { color: var(--accent); }
  .credit-note {
    font-size: 12px;
    color: var(--muted);
    margin: 4px 0 0;
  }
  .guide-card-list {
    display: flex;
    flex-direction: column;
    gap: 14px;
    margin-top: 6px;
  }
  .guide-card {
    display: block;
    text-decoration: none;
    color: inherit;
    padding: 18px 20px;
    border: 1px solid var(--rule);
    border-radius: 8px;
    transition: border-color 140ms ease, background-color 140ms ease;
  }
  .guide-card:hover {
    border-color: var(--accent);
    background: var(--paper);
    color: inherit;
  }
  .guide-card-title {
    font-family: var(--font-serif);
    font-size: 1.3rem;
    font-weight: 600;
    color: var(--ink);
    margin: 4px 0 6px;
    line-height: 1.25;
  }
  .guide-card-sub {
    font-size: 14px;
    color: var(--ink-soft);
    margin: 0 0 8px;
  }
  .guide-card-meta {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
  }
  @media (max-width: 640px) {
    body { padding: 0 10px 40px; }
    .sheet { padding: 26px 20px 24px; }
    .task-label { padding: 9px 10px; gap: 10px; }
    .cta-block { padding: 16px; }
  }
  @media print {
    @page { size: letter portrait; margin: 0.42in 0.48in; }
    body { background: #FFFFFF; padding: 0; font-size: 9.2pt; line-height: 1.35; }
    .toolbar, .cta-actions, .newsletter-strip { display: none !important; }
    .sheet {
      max-width: none;
      border: none;
      border-radius: 0;
      box-shadow: none;
      padding: 0;
    }
    .doc-header { padding-bottom: 10px; margin-bottom: 12px; border-bottom-width: 1.5px; }
    .eyebrow { font-size: 7.5pt; margin-bottom: 4px; }
    h1 { font-size: 19pt; margin-bottom: 5px; }
    .subtitle { font-size: 10pt; margin-bottom: 6px; }
    .meta-line { font-size: 8pt; }
    .callout { padding: 8px 11px; margin-bottom: 12px; font-size: 8.8pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .guide-section { margin-bottom: 12px; break-inside: avoid; }
    h2 { font-size: 10.2pt; margin-bottom: 6px; padding-bottom: 3px; }
    p { margin-bottom: 6px; }
    .task-list { gap: 4px; margin-top: 5px; }
    .task-label { padding: 4px 6px; gap: 8px; border-color: #E5E0D5; }
    .task-mark { width: 12px; height: 12px; margin-top: 2px; border-width: 1.2px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .task-box:checked + .task-mark::after { left: 3px; top: 1px; width: 3.5px; height: 6px; border-width: 0 1.4px 1.4px 0; }
    .task-text { font-size: 8.6pt; line-height: 1.32; }
    .table-wrap { margin: 6px 0 8px; break-inside: avoid; }
    table { font-size: 8.2pt; line-height: 1.3; }
    th, td { padding: 5px 7px; }
    th { font-size: 7.2pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .cta-block { margin-top: 12px; padding: 9px 12px; -webkit-print-color-adjust: exact; print-color-adjust: exact; break-inside: avoid; }
    .cta-title { font-size: 9.2pt; }
    .cta-text { font-size: 8.4pt; }
    .doc-footer { margin-top: 12px; padding-top: 8px; break-inside: avoid; }
    .author-name { font-size: 8.8pt; }
    .author-line, .credit-note { font-size: 7.8pt; }
  }
`;

function renderGuidePage({ meta, bodyHtml, checkCount, cfg, liveUrl }) {
  const cta = resolveCta(meta, cfg);
  const substackUrl = safeUrl(meta.substack_url || cfg.substack_url);
  const linkedin = safeUrl(cfg.linkedin_url) || 'https://www.linkedin.com/in/afrina-m/';
  const title = meta.title || 'Field Guide';
  const desc = meta.description || meta.subtitle || title;
  const pageTitle = `${title} — ${cfg.author}`;

  const progressHtml = checkCount > 0 ? `
      <span class="progress-wrap" id="guide-progress" aria-live="polite">
        <span class="progress-track"><span class="progress-fill" id="guide-progress-fill"></span></span>
        <span id="guide-progress-text">0 / ${checkCount} checked</span>
      </span>` : '';

  const resetBtn = checkCount > 0 ? `<button type="button" class="btn" id="btn-reset-checks">Reset</button>` : '';

  const newsletterHtml = substackUrl ? `
    <div class="newsletter-strip">
      <span><strong>${escHtml(cfg.newsletter_name || 'Saturday Dispatch')}</strong> — Get one practical AI product breakdown every Saturday.</span>
      <a class="btn" href="${escHtml(substackUrl)}" target="_blank" rel="noopener noreferrer">Subscribe on Substack →</a>
    </div>` : '';

  const creditHtml = meta.credit ? `<p class="credit-note">${escHtml(meta.credit)}</p>` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escHtml(pageTitle)}</title>
  <meta name="description" content="${escHtml(desc)}" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="${escHtml(title)}" />
  <meta property="og:description" content="${escHtml(desc)}" />
  <meta property="og:url" content="${escHtml(liveUrl)}" />
  <meta name="theme-color" content="#C4431F" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@600;700&family=Newsreader:ital,opsz,wght@0,6..72,500;0,6..72,600;1,6..72,500&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <style>${SHARED_CSS}</style>
</head>
<body>
  <nav class="toolbar" aria-label="Guide controls">
    <div class="toolbar-left">
      <a class="back-link" href="./index.html">← All Guides</a>${progressHtml}
    </div>
    <div class="toolbar-actions">
      ${resetBtn}
      <button type="button" class="btn btn-primary" id="btn-print-guide">Print / Save PDF</button>
    </div>
  </nav>

  <main class="sheet">
    <header class="doc-header">
      ${meta.eyebrow ? `<p class="eyebrow">${escHtml(meta.eyebrow)}</p>` : ''}
      <h1>${escHtml(title)}</h1>
      ${meta.subtitle ? `<p class="subtitle">${escHtml(meta.subtitle)}</p>` : ''}
      <div class="meta-line">
        <span>By <strong>${escHtml(cfg.author)}</strong></span>
        ${meta.reading_time ? `<span>${escHtml(meta.reading_time)}</span>` : ''}
        ${checkCount > 0 ? `<span>${checkCount} interactive checks</span>` : ''}
        ${meta.updated ? `<span>Updated ${escHtml(meta.updated)}</span>` : ''}
      </div>
    </header>

    ${bodyHtml}

    <aside class="cta-block" aria-label="Next step">
      <div class="cta-copy">
        <p class="cta-title">${escHtml(cta.heading)}</p>
        <p class="cta-text">${escHtml(cta.copy)}</p>
      </div>
      <div class="cta-actions">
        <a class="btn btn-primary" id="btn-guide-cta" href="${escHtml(cta.url)}" target="_blank" rel="noopener noreferrer">${escHtml(cta.button)}</a>
      </div>
    </aside>
    ${newsletterHtml}

    <footer class="doc-footer">
      <p class="author-name">${escHtml(cfg.author)}</p>
      <p class="author-line">${escHtml(cfg.role)} | <a href="${escHtml(linkedin)}" target="_blank" rel="noopener noreferrer">${escHtml(linkedin)}</a></p>
      ${creditHtml}
    </footer>
  </main>

  <script>
    (() => {
      const storageKey = ${JSON.stringify(`guide_checks_${meta.slug}`)};
      const boxes = [...document.querySelectorAll('input[data-guide-check]')];
      const fill = document.getElementById('guide-progress-fill');
      const label = document.getElementById('guide-progress-text');
      const resetBtn = document.getElementById('btn-reset-checks');
      const printBtn = document.getElementById('btn-print-guide');

      function loadState() {
        try { return JSON.parse(localStorage.getItem(storageKey) || '{}'); } catch { return {}; }
      }
      function saveState(state) {
        try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch {}
      }
      function syncProgress() {
        if (!boxes.length) return;
        const done = boxes.filter(b => b.checked).length;
        const pct = Math.round((done / boxes.length) * 100);
        if (fill) fill.style.width = pct + '%';
        if (label) label.textContent = done + ' / ' + boxes.length + ' checked';
      }

      const saved = loadState();
      boxes.forEach(b => {
        if (saved[b.id] === true) b.checked = true;
        b.addEventListener('change', () => {
          const next = loadState();
          next[b.id] = b.checked;
          saveState(next);
          syncProgress();
        });
      });
      syncProgress();

      if (resetBtn) {
        resetBtn.addEventListener('click', () => {
          boxes.forEach(b => { b.checked = false; });
          saveState({});
          syncProgress();
        });
      }
      if (printBtn) {
        printBtn.addEventListener('click', () => window.print());
      }
    })();
  </script>
</body>
</html>
`;
}

function renderIndexPage(guides, cfg) {
  const linkedin = safeUrl(cfg.linkedin_url) || 'https://www.linkedin.com/in/afrina-m/';
  const substackUrl = safeUrl(cfg.substack_url);
  const cards = guides.map(g => `
    <a class="guide-card" href="./${escHtml(g.meta.slug)}.html">
      ${g.meta.eyebrow ? `<div class="eyebrow" style="margin-bottom:4px;">${escHtml(g.meta.eyebrow)}</div>` : ''}
      <div class="guide-card-title">${escHtml(g.meta.title)}</div>
      ${g.meta.subtitle ? `<p class="guide-card-sub">${escHtml(g.meta.subtitle)}</p>` : ''}
      <div class="guide-card-meta">${[g.meta.reading_time, g.checkCount ? `${g.checkCount} checks` : '', g.meta.updated].filter(Boolean).map(escHtml).join(' · ')}</div>
    </a>`).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Field Guides &amp; Checklists — ${escHtml(cfg.author)}</title>
  <meta name="description" content="Printable, interactive 1-page field guides and checklists on building AI products and preparing for AI PM interviews, by ${escHtml(cfg.author)}." />
  <meta name="theme-color" content="#C4431F" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@600;700&family=Newsreader:opsz,wght@6..72,600&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <style>${SHARED_CSS}</style>
</head>
<body>
  <nav class="toolbar" aria-label="Resources navigation">
    <div class="toolbar-left">
      <a class="back-link" href="${escHtml(linkedin)}" target="_blank" rel="noopener noreferrer">${escHtml(cfg.author)} on LinkedIn ↗</a>
    </div>
    <div class="toolbar-actions">
      ${substackUrl ? `<a class="btn btn-primary" href="${escHtml(substackUrl)}" target="_blank" rel="noopener noreferrer">Subscribe on Substack →</a>` : ''}
    </div>
  </nav>

  <main class="sheet">
    <header class="doc-header">
      <p class="eyebrow">Field Guides &amp; Checklists</p>
      <h1>Practical AI Product Resources</h1>
      <p class="subtitle">Short, printable 1-page checklists for AI product builders, growing teams, and PMs preparing for AI interviews.</p>
    </header>

    <div class="guide-card-list">
      ${cards || '<p>New field guides coming soon.</p>'}
    </div>

    <footer class="doc-footer">
      <p class="author-name">${escHtml(cfg.author)}</p>
      <p class="author-line">${escHtml(cfg.role)} | <a href="${escHtml(linkedin)}" target="_blank" rel="noopener noreferrer">${escHtml(linkedin)}</a></p>
    </footer>
  </main>
</body>
</html>
`;
}

function checkSafety(file, text) {
  const hits = [];
  for (const rule of SAFETY_RULES) {
    const m = text.match(rule.re);
    if (m) hits.push(`${rule.label} ("${m[0]}")`);
  }
  if (hits.length) {
    throw new Error(`Safety check failed for ${file}: ${hits.join(', ')}`);
  }
}

function main() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`Missing config: ${CONFIG_PATH}`);
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const files = fs.readdirSync(SRC_DIR)
    .filter(f => f.endsWith('.md') && !f.startsWith('_'))
    .sort();

  const built = [];
  const baseUrl = String(cfg.site_base_url || 'https://afrinam19.github.io/signal50/guides').replace(/\/+$/, '');

  for (const file of files) {
    const raw = fs.readFileSync(path.join(SRC_DIR, file), 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    const slug = slugify(meta.slug || path.basename(file, '.md'));
    meta.slug = slug;
    meta.title = meta.title || slug;
    const liveUrl = `${baseUrl}/${slug}.html`;

    const { html: bodyHtml, checkCount } = markdownToHtml(body, slug);
    const pageHtml = renderGuidePage({ meta, bodyHtml, checkCount, cfg, liveUrl });
    const substackMd = toSubstackMarkdown(meta, body, cfg, liveUrl);

    checkSafety(file, `${meta.title}\n${meta.subtitle || ''}\n${meta.description || ''}\n${body}`);

    fs.writeFileSync(path.join(OUT_DIR, `${slug}.html`), pageHtml, 'utf8');
    fs.writeFileSync(path.join(OUT_DIR, `${slug}.substack.md`), substackMd, 'utf8');
    built.push({ meta, checkCount, liveUrl });
  }

  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), renderIndexPage(built, cfg), 'utf8');
  console.log(`Built ${built.length} guide(s) into ${path.relative(ROOT, OUT_DIR)}/:`);
  for (const g of built) {
    console.log(`  - ${g.meta.slug}.html (${g.checkCount} checks) + ${g.meta.slug}.substack.md -> ${g.liveUrl}`);
  }
}

main();
