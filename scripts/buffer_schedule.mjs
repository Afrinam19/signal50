#!/usr/bin/env node
/**
 * Signal50 → Buffer GraphQL API Scheduler (2026 API: https://api.buffer.com)
 *
 * Schedules finalized posts from data/buffer-queue.json (or a custom JSON file exported
 * from Signal50 Studio) to a connected LinkedIn channel on Buffer, including optional
 * LinkedIn firstComment metadata and PNG/GIF image upload via https://uploads.buffer.com.
 *
 * Usage:
 *   BUFFER_API_KEY=... node scripts/buffer_schedule.mjs --list-channels
 *   BUFFER_API_KEY=... node scripts/buffer_schedule.mjs --dry-run
 *   BUFFER_API_KEY=... node scripts/buffer_schedule.mjs --draft
 *   BUFFER_API_KEY=... node scripts/buffer_schedule.mjs --only Monday,Thursday
 *   BUFFER_API_KEY=... node scripts/buffer_schedule.mjs --file path/to/buffer-queue.json
 *
 * Env vars:
 *   BUFFER_API_KEY       Personal API key from https://publish.buffer.com/settings/api
 *   BUFFER_CHANNEL_ID    Optional LinkedIn channelId (auto-detected if omitted)
 *   BUFFER_ORG_ID        Optional organizationId (auto-detected if omitted)
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const GRAPHQL_URL = 'https://api.buffer.com';
const UPLOAD_URL = 'https://uploads.buffer.com/uploads';
const LINKEDIN_POST_LIMIT = 3000;
const LINKEDIN_COMMENT_LIMIT = 1250;

// Mirror of Signal50's data-safety guard (blocks revenue, internal Google metrics, or scoring notes).
const SENSITIVE_RULES = [
  { id: 'money', label: 'Dollar figure tied to a business', re: /\$\s?\d[\d.,]*\s?(?:k|m|mm|b|bn|million|billion)\b\+?/gi },
  { id: 'scale', label: 'Revenue-scale claim', re: /\b(?:scal(?:e|ed|ing)|grew|grow|took|take)\b[^.\n]{0,40}\$\s?\d/gi },
  { id: 'usage', label: 'Internal usage metric (MAU/DAU/WAU)', re: /\b\d[\d.,]*\s?(?:k|m)?\+?\s?(?:MAU|DAU|WAU|monthly active|daily active|weekly active)\b|\b(?:MAU|DAU|WAU)\b/gi },
  { id: 'target', label: 'Quota / target attainment', re: /(?:>|≥|over|above)?\s?\d{2,3}%\s?(?:of\s+)?(?:annual\s+|quarterly\s+)?(?:target|quota|plan|goal)s?\b/gi },
  { id: 'growth', label: 'Internal growth rate (YoY/QoQ/MoM)', re: /[+-]?\d{1,3}%\s?(?:YoY|QoQ|MoM|year[- ]over[- ]year|quarter[- ]over[- ]quarter)\b/gi },
  { id: 'csat', label: 'Internal rating / CSAT', re: /\b\d(?:\.\d)?\s?\/\s?5\b(?!\s?(?:steps?|days?|posts?))|\bCSAT\b/gi },
  { id: 'headcount', label: 'Internal stakeholder / customer count', re: /\b\d{1,3}(?:,\d{3})+\+?\s+(?:global\s+)?(?:stakeholders|employees|sellers|engineers|customers|users|seats|accounts)\b|\b\d+\+?\s+Fortune\s+\d{2,3}s?\b/gi },
  { id: 'customer_story', label: 'Private customer quote/role', re: /\b(?:our|the|a)\s+(?:customer|client)(?:'s)?\s+(?:CISO|CIO|CTO|VP|SVP|EVP|architect|director)\b|\bFortune\s+\d{2,3}\s+(?:architect|customer|client|CISO|CIO|CTO|VP)\b/gi },
  { id: 'internal_links', label: 'Internal Google link or ID', re: /\bgo\/[\w-]+|\bgoogle3\b|\bb\/\d{6,}\b|\bcl\/\d{6,}\b|\bcritique\b|\bbuganizer\b|\bmoma\b|\bcorp\.google\.com\b/gi },
  { id: 'confidential', label: 'Confidentiality / NDA marker', re: /\b(?:confidential|internal[- ]only|need[- ]to[- ]know|do not distribute|not yet announced|unannounced|pre-?announce|under NDA|embargo(?:ed)?)\b/gi },
  { id: 'pipeline', label: 'Pipeline / bookings / ARR figure', re: /\b(?:pipeline|bookings|ARR|ACV|TCV|NRR|GRR)\b[^.\n]{0,20}\$?\d/gi },
  { id: 'method', label: 'Internal Studio scoring note', re: /\bHarvestAPI\b|\bOutlier Vault\b|\bz\s*(?:≥|>=|>)\s*\d|\bz[- ]?scores?\b|\b(?:weighted\s+)?median of \d|\b\d+(?:\.\d+)?x\s+outlier\b|\bscan date\b/gi }
];

function parseArgs(argv) {
  const args = {
    file: 'data/buffer-queue.json',
    week: null,
    only: null,
    dryRun: false,
    draft: false,
    all: false,
    force: false,
    listChannels: false,
    allowFlagged: false,
    mode: null
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file' && argv[i + 1]) args.file = argv[++i];
    else if (a === '--week' && argv[i + 1]) args.week = Number(argv[++i]) || null;
    else if (a === '--only' && argv[i + 1]) args.only = argv[++i].split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    else if (a === '--mode' && argv[i + 1]) args.mode = argv[++i];
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--draft') args.draft = true;
    else if (a === '--all') args.all = true;
    else if (a === '--force') args.force = true;
    else if (a === '--list-channels') args.listChannels = true;
    else if (a === '--allow-flagged') args.allowFlagged = true;
    else if (a === '-h' || a === '--help') {
      console.log(`Usage: node scripts/buffer_schedule.mjs [options]
  --list-channels        List Buffer organizations and connected channels
  --file <path>          Queue JSON file (default: data/buffer-queue.json)
  --week <1|2>           Filter by execution calendar week (1 or 2)
  --only <slots>         Comma-separated days or week:day slots, e.g. Monday,Thursday or W1:Monday,W2:Friday
  --draft                Save posts as Buffer drafts (saveToDraft: true)
  --mode <mode>          Override share mode: addToQueue | customScheduled
  --all                  Include posts not yet marked finalized: true
  --force                Re-schedule posts even if bufferPostId is already set
  --dry-run              Validate safety, limits, and print payloads without calling Buffer writes`);
      process.exit(0);
    }
  }
  return args;
}

function itemLabel(item) {
  return item.week ? `W${item.week} · ${item.day}` : String(item.day || 'Post');
}

function matchesOnlyFilter(item, onlyList) {
  const day = String(item.day || '').toLowerCase();
  const wk = item.week ? String(item.week) : '1';
  return onlyList.some(tok => {
    if (tok.includes(':')) {
      const [wPart, dPart] = tok.split(':').map(s => s.trim());
      const cleanW = wPart.replace(/^w(?:eek)?/i, '');
      return cleanW === wk && (dPart === day || day.startsWith(dPart));
    }
    return tok === day || day.startsWith(tok);
  });
}

// Buffer counts LinkedIn text in UTF-16 code units, with every URL normalized to 24 chars.
function bufferLinkedInLength(text) {
  const normalized = String(text || '').replace(/https?:\/\/\S+/g, 'x'.repeat(24));
  return normalized.length;
}

function scanSensitive(text) {
  const src = String(text || '');
  const hits = [];
  for (const rule of SENSITIVE_RULES) {
    const rx = new RegExp(rule.re.source, rule.re.flags);
    let m;
    while ((m = rx.exec(src)) !== null) {
      hits.push({ id: rule.id, label: rule.label, match: m[0].trim() });
      if (m[0].length === 0) rx.lastIndex++;
    }
  }
  return hits;
}

async function bufferGraphQL(apiKey, query, variables = {}) {
  const resp = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({ query, variables })
  });
  const text = await resp.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Buffer returned non-JSON HTTP ${resp.status}: ${text.slice(0, 200)}`);
  }
  if (!resp.ok || (Array.isArray(json.errors) && json.errors.length)) {
    const errMsg = (json.errors || []).map(e => e.message).join('; ') || `HTTP ${resp.status}`;
    throw new Error(`Buffer GraphQL error: ${errMsg}`);
  }
  return json.data;
}

async function resolveOrganizationAndChannel(apiKey) {
  const orgData = await bufferGraphQL(apiKey, `
    query GetOrganizations {
      account {
        email
        timezone
        organizations { id name }
      }
    }
  `);
  const orgs = orgData?.account?.organizations || [];
  if (!orgs.length) throw new Error('No Buffer organizations found for this API key.');

  const orgId = process.env.BUFFER_ORG_ID || orgs[0].id;
  const chData = await bufferGraphQL(apiKey, `
    query GetChannels($organizationId: OrganizationId!) {
      channels(input: { organizationId: $organizationId }) {
        id
        name
        displayName
        service
        type
        isDisconnected
        isLocked
      }
    }
  `, { organizationId: orgId });

  const channels = chData?.channels || [];
  const requestedId = process.env.BUFFER_CHANNEL_ID;
  const linkedin = requestedId
    ? channels.find(c => c.id === requestedId)
    : channels.find(c => String(c.service).toLowerCase() === 'linkedin' && !c.isDisconnected && !c.isLocked);

  return { account: orgData.account, orgs, orgId, channels, linkedin };
}

async function uploadMediaFile(apiKey, orgId, filePath) {
  const abs = resolve(filePath);
  if (!existsSync(abs)) throw new Error(`Media file not found: ${abs}`);
  const bytes = readFileSync(abs);
  const b64 = s => Buffer.from(String(s), 'utf8').toString('base64');
  const metadata = `filename ${b64(basename(abs))},organizationId ${b64(orgId)}`;

  const resp = await fetch(UPLOAD_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Tus-Resumable': '1.0.0',
      'Content-Type': 'application/offset+octet-stream',
      'Upload-Length': String(bytes.length),
      'Upload-Metadata': metadata
    },
    body: bytes
  });
  const body = await resp.text();
  if (!resp.ok) {
    throw new Error(`Buffer media upload failed (HTTP ${resp.status}): ${body.slice(0, 240)}`);
  }
  const asset = JSON.parse(body);
  if (!asset?.id) throw new Error(`Buffer upload did not return an asset ID: ${body.slice(0, 240)}`);
  return asset;
}

async function createBufferPost(apiKey, input) {
  const data = await bufferGraphQL(apiKey, `
    mutation CreateSignal50Post($input: CreatePostInput!) {
      createPost(input: $input) {
        ... on PostActionSuccess {
          post {
            id
            status
            dueAt
            text
          }
        }
        ... on MutationError {
          message
        }
      }
    }
  `, { input });

  const result = data?.createPost;
  if (!result) throw new Error('Empty createPost response from Buffer.');
  if (result.message) throw new Error(`Buffer rejected post: ${result.message}`);
  if (!result.post?.id) throw new Error(`Unexpected createPost response: ${JSON.stringify(result)}`);
  return result.post;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const apiKey = (process.env.BUFFER_API_KEY || '').trim();

  if (args.listChannels) {
    if (!apiKey) {
      console.error('Missing BUFFER_API_KEY. Create one at https://publish.buffer.com/settings/api');
      process.exit(1);
    }
    const { account, orgs, orgId, channels } = await resolveOrganizationAndChannel(apiKey);
    console.log(`Buffer Account: ${account.email || '(unknown)'} · Timezone: ${account.timezone || 'UTC'}`);
    console.log('Organizations:', orgs.map(o => `${o.name} (${o.id})`).join(', '));
    console.log(`\nChannels in org ${orgId}:`);
    for (const c of channels) {
      const status = c.isDisconnected ? 'DISCONNECTED' : c.isLocked ? 'LOCKED' : 'connected';
      console.log(`  - [${c.service}/${c.type}] ${c.displayName || c.name} · id=${c.id} (${status})`);
    }
    return;
  }

  const filePath = resolve(args.file);
  if (!existsSync(filePath)) {
    console.error(`Queue file not found: ${filePath}`);
    process.exit(1);
  }
  const queueDoc = JSON.parse(readFileSync(filePath, 'utf8'));
  const items = Array.isArray(queueDoc) ? queueDoc : (queueDoc.posts || []);

  const candidates = items.filter(item => {
    if (args.week && Number(item.week || 1) !== args.week) return false;
    if (args.only && !matchesOnlyFilter(item, args.only)) return false;
    if (!args.all && !item.finalized) return false;
    if (!args.force && item.bufferPostId) return false;
    return true;
  });

  if (!candidates.length) {
    console.log('No eligible posts to schedule.');
    console.log('Tip: mark finalized: true in Signal50 (or pass --all for a --dry-run preview).');
    return;
  }

  // Validate every post BEFORE making any API writes.
  let hasErrors = false;
  for (const item of candidates) {
    const label = itemLabel(item);
    const fullText = [item.hook, item.body].filter(Boolean).join('\n\n').trim();
    const comment = (item.comment || '').trim();
    const textLen = bufferLinkedInLength(fullText);
    const commentLen = bufferLinkedInLength(comment);
    const hits = scanSensitive(`${fullText}\n${comment}`);
    const hasBrackets = /(?<!["'“])\[[^\]\n]{3,140}\](?!["'”])/.test(fullText);

    if (textLen > LINKEDIN_POST_LIMIT) {
      console.error(`FAIL [${label}]: Post exceeds Buffer LinkedIn limit (${textLen}/${LINKEDIN_POST_LIMIT} UTF-16 chars).`);
      hasErrors = true;
    }
    if (comment && commentLen > LINKEDIN_COMMENT_LIMIT) {
      console.error(`FAIL [${label}]: First comment exceeds Buffer LinkedIn limit (${commentLen}/${LINKEDIN_COMMENT_LIMIT} UTF-16 chars).`);
      hasErrors = true;
    }
    if (hasBrackets) {
      console.error(`FAIL [${label}]: Post still contains unfilled [brackets].`);
      hasErrors = true;
    }
    if (hits.length && !args.allowFlagged) {
      console.error(`FAIL [${label}]: Data-safety guard flagged: ${hits.map(h => `"${h.match}" (${h.label})`).join(', ')}`);
      hasErrors = true;
    }
  }
  if (hasErrors) {
    console.error('\nAborted before contacting Buffer. Fix flagged items above and re-run.');
    process.exit(1);
  }

  let orgId = process.env.BUFFER_ORG_ID || 'dry-run-org';
  let channelId = process.env.BUFFER_CHANNEL_ID || 'dry-run-linkedin-channel';

  if (!args.dryRun) {
    if (!apiKey) {
      console.error('Missing BUFFER_API_KEY. Create one at https://publish.buffer.com/settings/api');
      process.exit(1);
    }
    const resolved = await resolveOrganizationAndChannel(apiKey);
    orgId = resolved.orgId;
    if (!resolved.linkedin) {
      console.error('No connected LinkedIn channel found in Buffer. Run with --list-channels to inspect your channels.');
      process.exit(1);
    }
    channelId = resolved.linkedin.id;
    console.log(`Target LinkedIn channel: ${resolved.linkedin.displayName || resolved.linkedin.name} (${channelId})`);
  }

  let scheduledCount = 0;
  for (const item of candidates) {
    const label = itemLabel(item);
    const fullText = [item.hook, item.body].filter(Boolean).join('\n\n').trim();
    const comment = (item.comment || '').trim();
    const saveToDraft = args.draft || item.bufferMode === 'draft';
    const desiredMode = args.mode || (item.bufferMode === 'customScheduled' && item.dueAt ? 'customScheduled' : 'addToQueue');

    const input = {
      text: fullText,
      channelId,
      schedulingType: 'automatic',
      mode: saveToDraft ? 'addToQueue' : desiredMode
    };
    if (saveToDraft) {
      input.saveToDraft = true;
    } else if (desiredMode === 'customScheduled' && item.dueAt) {
      input.dueAt = new Date(item.dueAt).toISOString();
    }
    if (comment && item.includeFirstComment !== false) {
      input.metadata = { linkedin: { firstComment: comment } };
    }

    if (args.dryRun) {
      console.log(`\n[DRY RUN] ${label} (${item.funnel || 'POST'} · ${item.goal || ''})`);
      console.log(`  chars: post=${bufferLinkedInLength(fullText)}/${LINKEDIN_POST_LIMIT}, firstComment=${bufferLinkedInLength(comment)}/${LINKEDIN_COMMENT_LIMIT}`);
      console.log(`  mode: ${saveToDraft ? 'draft (saveToDraft=true)' : input.mode}${input.dueAt ? ` @ ${input.dueAt}` : ''}`);
      if (item.mediaPath) console.log(`  mediaPath: ${item.mediaPath}`);
      console.log(`  hook: ${String(item.hook || '').replace(/\n/g, ' / ')}`);
      scheduledCount++;
      continue;
    }

    if (item.mediaPath) {
      const asset = await uploadMediaFile(apiKey, orgId, item.mediaPath);
      input.assets = [{ image: { id: asset.id } }];
      console.log(`  Uploaded media ${item.mediaPath} → asset ${asset.id}`);
    }

    const created = await createBufferPost(apiKey, input);
    item.bufferPostId = created.id;
    item.bufferStatus = created.status || (saveToDraft ? 'draft' : 'scheduled');
    item.bufferDueAt = created.dueAt || input.dueAt || null;
    item.scheduledAt = new Date().toISOString();
    scheduledCount++;
    console.log(`✓ [${label}] Buffer post ${created.id} (${item.bufferStatus}${item.bufferDueAt ? ` · due ${item.bufferDueAt}` : ''})`);
  }

  if (!args.dryRun && scheduledCount > 0) {
    if (!Array.isArray(queueDoc)) queueDoc.updatedAt = new Date().toISOString();
    writeFileSync(filePath, JSON.stringify(queueDoc, null, 2) + '\n', 'utf8');
    console.log(`\nSaved Buffer receipts to ${args.file}`);
  }
  console.log(`\nDone: ${scheduledCount} post(s) ${args.dryRun ? 'validated (dry run)' : args.draft ? 'saved as Buffer drafts' : 'scheduled via Buffer API'}.`);
}

main().catch(err => {
  console.error(`✕ ${err.message}`);
  process.exit(1);
});
