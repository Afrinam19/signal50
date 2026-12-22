#!/usr/bin/env node
/**
 * Signal50 -> Buffer GraphQL API Voice Learner (https://api.buffer.com)
 *
 * Fetches your past published (sent) LinkedIn posts from Buffer, filters out
 * anything matching Signal50's data-safety guard, analyzes your writing cadence
 * (length, line breaks, punctuation, lists, emoji rate, question endings), and
 * writes a voice-profile.json file you can import directly in Signal50 Tab 6
 * ("Import voice-profile.json") — handy if Buffer blocks browser CORS calls.
 *
 * Usage:
 *   BUFFER_API_KEY=... node scripts/buffer_voice.mjs
 *   BUFFER_API_KEY=... node scripts/buffer_voice.mjs --out voice-profile.json --limit 50
 *
 * Env vars:
 *   BUFFER_API_KEY       Personal API key from https://publish.buffer.com/settings/api
 *   BUFFER_CHANNEL_ID    Optional LinkedIn channelId (auto-detected if omitted)
 *   BUFFER_ORG_ID        Optional organizationId (auto-detected if omitted)
 *   BUFFER_API_URL       Optional GraphQL endpoint override (for local testing)
 */

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const GRAPHQL_URL = (process.env.BUFFER_API_URL || 'https://api.buffer.com').replace(/\/+$/, '');

const SENSITIVE_RE = [
  /\$\s?\d[\d.,]*\s?(?:k|m|mm|b|bn|million|billion)\b\+?/i,
  /\b(?:MAU|DAU|WAU)\b/,
  /(?:>|≥|over|above)?\s?\d{2,3}%\s?(?:of\s+)?(?:annual\s+|quarterly\s+)?(?:target|quota|plan|goal)s?\b/i,
  /\bCSAT\b/,
  /\bgo\/[\w-]+|\bgoogle3\b|\bb\/\d{6,}\b|\bcl\/\d{6,}\b|\bcorp\.google\.com\b/i,
  /\b(?:confidential|internal[- ]only|under NDA|embargo(?:ed)?|unannounced)\b/i,
  /\b(?:pipeline|bookings|ARR|ACV|TCV|NRR|GRR)\b[^.\n]{0,20}\$?\d/i,
  /\bHarvestAPI\b|\bOutlier Vault\b|\bz[- ]?scores?\b/i
];

function isSensitive(text) {
  return SENSITIVE_RE.some(re => re.test(String(text || '')));
}

function parseArgs(argv) {
  const out = { out: 'voice-profile.json', limit: 50, keep: 15 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) out.out = argv[++i];
    else if (argv[i] === '--limit' && argv[i + 1]) out.limit = Math.min(100, Math.max(5, Number(argv[++i]) || 50));
    else if (argv[i] === '--keep' && argv[i + 1]) out.keep = Math.min(25, Math.max(3, Number(argv[++i]) || 15));
  }
  return out;
}

async function gql(apiKey, query, variables = {}) {
  const r = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query, variables })
  });
  const data = await r.json();
  if (!r.ok || (Array.isArray(data.errors) && data.errors.length)) {
    throw new Error((data.errors || []).map(e => e.message).join('; ') || `HTTP ${r.status}`);
  }
  return data.data;
}

function metricScore(metrics) {
  if (!Array.isArray(metrics)) return 0;
  let reactions = 0, comments = 0, reposts = 0;
  for (const m of metrics) {
    const t = String(m.type || '').toLowerCase();
    const v = Number(m.value || 0);
    if (/reaction|like/.test(t)) reactions = Math.max(reactions, v);
    else if (/comment/.test(t)) comments = Math.max(comments, v);
    else if (/repost|share/.test(t)) reposts = Math.max(reposts, v);
  }
  return reactions + 3 * comments + 5 * reposts;
}

function analyzeSamples(samples, sourceLabel = 'Buffer') {
  const texts = samples.map(s => String(s.text || '').trim()).filter(Boolean);
  const n = texts.length;
  if (!n) return { sampleCount: 0, styleTags: [], syncedAt: new Date().toISOString(), sourceLabel };
  let wordsSum = 0, sentWordsSum = 0, sentCount = 0, parasSum = 0, emojiSum = 0;
  let qEnd = 0, numbered = 0, bulleted = 0, emDash = 0, arrows = 0, shortHook = 0;
  const emojiRe = /[\p{Extended_Pictographic}]/gu;
  for (const t of texts) {
    const ws = t.split(/\s+/).filter(Boolean);
    wordsSum += ws.length;
    const sents = t.split(/(?<=[.!?])\s+|\n+/).map(x => x.trim()).filter(x => x.length >= 6);
    for (const s of sents) { sentWordsSum += s.split(/\s+/).length; sentCount++; }
    const paras = t.split(/\n\s*\n/).filter(Boolean);
    parasSum += paras.length;
    emojiSum += (t.match(emojiRe) || []).length;
    if (/\?\s*$/.test(t)) qEnd++;
    if (/^\d+[.)]\s/m.test(t)) numbered++;
    if (/^[•▪\-]\s/m.test(t)) bulleted++;
    if (/—/.test(t)) emDash++;
    if (/[→↳]/.test(t)) arrows++;
    const firstLine = t.split('\n')[0] || '';
    if (firstLine.length <= 95) shortHook++;
  }
  const avgWords = Math.round(wordsSum / n);
  const avgSentenceWords = sentCount ? +(sentWordsSum / sentCount).toFixed(1) : 12;
  const avgParas = +(parasSum / n).toFixed(1);
  const emojiPerPost = +(emojiSum / n).toFixed(1);
  const pct = x => Math.round((x / n) * 100);
  const styleTags = [
    `~${avgWords} words/post`,
    avgSentenceWords <= 12 ? 'short punchy sentences' : avgSentenceWords <= 17 ? 'crisp balanced sentences' : 'detailed analytical sentences',
    avgParas >= 6 ? 'airy line breaks' : 'compact paragraphs',
    emojiPerPost < 0.4 ? 'minimal emojis' : emojiPerPost <= 2 ? 'light emojis' : 'expressive emojis'
  ];
  if (pct(numbered) >= 35) styleTags.push('uses numbered lists');
  else if (pct(bulleted) >= 35) styleTags.push('uses bullet points');
  if (pct(emDash) >= 35) styleTags.push('uses em-dashes (—)');
  if (pct(arrows) >= 25) styleTags.push('uses arrows (→/↳)');
  if (pct(qEnd) >= 45) styleTags.push('ends with a question');
  return {
    sampleCount: n, avgWords, avgSentenceWords, avgParas, emojiPerPost,
    questionEndPct: pct(qEnd), numberedPct: pct(numbered), bulletPct: pct(bulleted),
    emDashPct: pct(emDash), arrowPct: pct(arrows), shortHookPct: pct(shortHook),
    styleTags, syncedAt: new Date().toISOString(), sourceLabel
  };
}

async function queryPosts(apiKey, orgId, channelId, statuses, first, withMetrics) {
  const statusLit = statuses.join(', ');
  const q = `query {
    posts(first: ${first}, input: {
      organizationId: ${JSON.stringify(orgId)},
      filter: { status: [${statusLit}], channelIds: [${JSON.stringify(channelId)}] },
      sort: [{ field: createdAt, direction: desc }]
    }) {
      edges {
        node {
          id
          text
          status
          sentAt
          dueAt
          createdAt
          ${withMetrics ? 'metrics { type value }' : ''}
        }
      }
    }
  }`;
  const data = await gql(apiKey, q);
  return (data?.posts?.edges || []).map(e => e.node).filter(Boolean);
}

async function main() {
  const apiKey = String(process.env.BUFFER_API_KEY || '').trim();
  if (!apiKey) {
    console.error('Missing BUFFER_API_KEY. Get one at https://publish.buffer.com/settings/api');
    process.exit(1);
  }
  const opts = parseArgs(process.argv.slice(2));
  const orgData = await gql(apiKey, 'query { account { email organizations { id name } } }');
  const orgs = orgData?.account?.organizations || [];
  const orgId = process.env.BUFFER_ORG_ID || orgs[0]?.id;
  if (!orgId) throw new Error('No Buffer organization found for this API key.');

  let channelId = process.env.BUFFER_CHANNEL_ID || '';
  if (!channelId) {
    const chData = await gql(apiKey, `query($organizationId: OrganizationId!) { channels(input: { organizationId: $organizationId }) { id name displayName service isDisconnected } }`, { organizationId: orgId });
    const channels = chData?.channels || [];
    const li = channels.find(c => String(c.service).toLowerCase() === 'linkedin' && !c.isDisconnected) || channels[0];
    if (!li) throw new Error('No connected Buffer channel found.');
    channelId = li.id;
    console.log(`Using channel: [${li.service}] ${li.displayName || li.name || li.id}`);
  }

  let nodes = [];
  let metricsUsed = true;
  try {
    nodes = await queryPosts(apiKey, orgId, channelId, ['sent'], opts.limit, true);
  } catch (err) {
    metricsUsed = false;
    console.warn(`Note: Buffer metrics field unavailable (${err.message.slice(0, 80)}); fetching text only.`);
    nodes = await queryPosts(apiKey, orgId, channelId, ['sent'], opts.limit, false);
  }
  if (nodes.length < 3) {
    try {
      const sched = await queryPosts(apiKey, orgId, channelId, ['scheduled'], Math.min(20, opts.limit), false);
      nodes = nodes.concat(sched);
    } catch {}
  }

  const seen = new Set();
  let skippedShort = 0, skippedSensitive = 0;
  const cleaned = [];
  for (const n of nodes) {
    const text = String(n.text || '').trim();
    if (text.length < 80) { skippedShort++; continue; }
    const sig = text.slice(0, 90).toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(sig)) continue;
    seen.add(sig);
    if (isSensitive(text)) { skippedSensitive++; continue; }
    cleaned.push({
      id: `buf_${n.id || cleaned.length}`,
      text,
      source: 'buffer',
      status: n.status || 'sent',
      date: n.sentAt || n.dueAt || n.createdAt || null,
      score: metricsUsed ? metricScore(n.metrics) : 0
    });
  }

  cleaned.sort((a, b) => (b.score - a.score) || String(b.date || '').localeCompare(String(a.date || '')));
  const samples = cleaned.slice(0, opts.keep);
  const dna = analyzeSamples(samples, `Buffer (${samples.length} posts)`);
  const profile = {
    version: 1,
    exportedAt: new Date().toISOString(),
    samples,
    rules: {
      bio: 'AI Product Leader building Gemini & AI agents (15+ years in product, 4x Google Cloud Next speaker).',
      always: '',
      never: ''
    },
    dna
  };

  const outPath = resolve(opts.out);
  writeFileSync(outPath, JSON.stringify(profile, null, 2));
  console.log(`✔ Saved ${samples.length} Buffer LinkedIn post(s) to ${outPath} (skipped ${skippedShort} short, ${skippedSensitive} flagged sensitive).`);
  if (dna.styleTags.length) console.log(`  Learned DNA: ${dna.styleTags.join(' · ')}`);
  console.log('  Next: open Signal50 -> Tab 6 (Profile & DMs) -> "Import voice-profile.json".');
}

main().catch(err => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
