/* Signal50 Converter v2: from a breakout post to a draft in Afrina's voice.
   - Hook model: technique detector + per-technique lift measured on the live corpus + exemplar retrieval + scorer.
   - Draft: grounded in what the source post actually argues; anything only Afrina can know is left as a [bracket], never invented.
   - Never emits internal terms (outlier, multiplier, HarvestAPI, z-score, rarity) in anything meant for LinkedIn. */
window.Signal50Converter = (() => {
  'use strict';

  // ------------------------------------------------------------------ techniques
  const TECHNIQUES = {
    specific_surprise: { name: 'Specific surprise', what: 'A named company or person plus one concrete number that breaks an expectation.', when: 'The source post has a real number tied to a real name.', needs: ['concrete'] },
    stakes_first: { name: 'Stakes first', what: 'Open on the decision or cost the reader is about to make, then the one fact that changes it.', when: 'The reader is about to spend money, time or headcount on this.', needs: [] },
    insider_access: { name: 'Insider access', what: 'A first-hand moment with a named person, company or room most readers never get into.', when: 'You were actually there. Never borrow someone else\'s access.', needs: ['firsthand'] },
    news_take: { name: 'News plus take', what: 'Something just shipped or broke, then the one thing most people will miss about it.', when: 'The source is under a week old and names what happened.', needs: ['entity'] },
    story_open: { name: 'Story cold open', what: 'A line of dialogue or a scene, then why it matters.', when: 'You have a real moment to tell, in one line.', needs: ['firsthand'] },
    contrarian_reveal: { name: 'Contrarian reveal', what: 'Name the belief most people in the role hold, then what the evidence says instead.', when: 'The source overturns a common assumption.', needs: [] },
    shift_observation: { name: 'Shift observation', what: 'Name a change that happened in the last year, in plain words, then what it means.', when: 'The source is about a trend rather than one event.', needs: [] },
    scale_vs_gap: { name: 'Scale, then the gap', what: 'Line one: a big public number. Line two: the gap nobody has closed. Afrina\'s house pattern.', when: 'Default when the source gives you a scale fact.', needs: ['concrete'] }
  };
  const ORDER = Object.keys(TECHNIQUES);
  const ANNOUNCE = /\b(happy to share|excited to (share|announce)|thrilled to|i['’]m (now )?(joining|working at)|i['’]ve joined|i have joined|new chapter|woo hoo|congrats|congratulations|we['’]re hiring|i['’]m hiring)\b/i;
  const BRANDS = /\b(Google|Gemini|OpenAI|ChatGPT|GPT-?\d?\w*|Anthropic|Claude|Meta|Llama|Microsoft|Copilot|Amazon|AWS|Apple|Nvidia|NVIDIA|DeepSeek|Mistral|Cursor|Perplexity|Notion|Figma|Stripe|Spotify|Walmart|Netflix|Airbnb|Uber|Shopify|HubSpot|Salesforce|Slack|LinkedIn|YouTube|MIT|Stanford|Harvard|Y Combinator|Sam Altman|Jensen Huang|Satya Nadella|Sundar Pichai|Demis Hassabis|Andrej Karpathy|Dario Amodei)\b/g;
  const JARGON = /\b(outliers?|harvest ?api|multiplier|z[- ]?score|rarity|baseline median|weighted score|replicable|subagent|archetype|alchemi[sz]e)\b|\(\s*\d+(?:\.\d+)?x[^)]*\)|\b\d+(?:\.\d+)?x\s+(?:their|its|his|her)\b|\b\d+(?:\.\d+)?x\b(?=[^\n]{0,30}\b(?:baseline|median|usual|engagement)\b)/i;
  const BANNED = ['delve', 'tapestry', 'testament', 'game-changer', 'game changer', 'unlock', 'landscape', 'thrilled to announce', 'leverage', 'seamless', 'cutting-edge', 'revolutionary', 'in today\'s fast-paced', 'navigate the', 'elevate'];
  const NUM_RE = /(?:\$|€|£)?\d[\d,]*(?:\.\d+)?\s?(?:%|percent|x\b|k\b|m\b|bn?\b|million|billion|trillion|hours?|hrs?|days?|weeks?|months?|years?|yrs?|minutes?|mins?|seconds?|secs?|ms\b|engineers?|PMs?|people|users?|customers?|companies|tokens?|lines?|steps?|rows?|requests?|calls?|prompts?|evals?|points?|slides?|words?)?/g;

  // ------------------------------------------------------------------ feature extraction
  function firstLine(text) { return String(text || '').replace(/\r/g, '').split('\n').map(s => s.trim()).find(Boolean) || ''; }
  function sentences(s) { return String(s || '').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])|(?<=[\u{1F300}-\u{1FAFF}\u2600-\u27BF]\uFE0F?)\s+(?=[A-Z])/u).map(x => x.trim()).filter(Boolean); }
  function words(s) { return String(s || '').trim().split(/\s+/).filter(Boolean); }
  function cap(s) { s = String(s || '').trim(); return s ? s[0].toUpperCase() + s.slice(1) : s; }
  function stripEnd(s) { return String(s || '').trim().replace(/[\s.:;,–—-]+$/, ''); }
  function clean(s) { return String(s || '').replace(/\s+/g, ' ').replace(/\s([,.;:!?])/g, '$1').trim(); }

  function numberFacts(text) {
    const out = []; const t = String(text || '').replace(/\s+/g, ' ');
    let m; const re = new RegExp(NUM_RE.source, 'g');
    while ((m = re.exec(t))) {
      const raw = m[0].trim().replace(/[,.;:]+$/, ''); if (!raw || /^\d{1,2}$/.test(raw)) continue;
      if (/^(19|20)\d\d$/.test(raw)) continue;
      const start = Math.max(0, m.index - 48), end = Math.min(t.length, m.index + raw.length + 56);
      let ctx = t.slice(start, end).trim();
      ctx = ctx.replace(/^\S*\s/, m.index - 48 > 0 ? '' : '').replace(/\s\S*$/, end < t.length ? '' : '');
      out.push({ value: raw, context: ctx });
      if (out.length >= 6) break;
    }
    return out;
  }
  function entities(text) {
    const found = new Map(); const t = String(text || '');
    let m; const re = new RegExp(BRANDS.source, 'g');
    while ((m = re.exec(t))) found.set(m[0], (found.get(m[0]) || 0) + 2);
    // capitalised words not at a sentence start (names, products)
    const re2 = /(?<=[a-z0-9,;]\s)([A-Z][a-zA-Z0-9+.-]{2,}(?:\s[A-Z][a-zA-Z0-9+.-]{2,})?)/g;
    while ((m = re2.exec(t))) { const w = m[1]; if (!/^(The|And|But|Here|This|That|What|When|Why|How|If|In|On|At|For|With|Most|Every|Your|You|It|We|My|Our|AI|PM|PMs|CEO|CTO|API|LLM|LLMs|OK)$/.test(w)) found.set(w, (found.get(w) || 0) + 1); }
    return [...found.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]).slice(0, 5);
  }
  function hookFeatures(hook, full) {
    const h = String(hook || ''); const f = firstLine(h) || h; const low = f.toLowerCase();
    const ents = entities(h); const nums = numberFacts(h);
    return {
      line: f, lines: h.split('\n').filter(s => s.trim()).length, len: h.length,
      entity: ents.length > 0, entities: ents, number: nums.length > 0, numbers: nums,
      firstPerson: /^(i|i'm|i’m|i've|i’ve|my|we|we've|we’ve|our|had|spent|met|asked|sat|watched|talked|shipped|built)\b/i.test(f),
      firsthandVerb: /\b(had a|met|asked|sat (down|in)|talked (to|with)|spent \d+|i (ran|built|shipped|watched|tested|interviewed)|q&a|at (google|openai|anthropic|meta|microsoft|amazon|apple|nvidia|stripe)\b)/i.test(h),
      stakes: /^(before you|if you('re| are| want| plan)|don't|stop|read this|think twice|warning)/i.test(f) || /\bbefore you\b|\bread this\b/i.test(f),
      news: /\b(just|today|this morning|announced|announces|released|releases|launched|launches|quietly|breaking|dropped|shipped)\b/i.test(f),
      story: /^["“]/.test(f) || /\b(asked|said|told me|whispered|replied)\b/.test(f) || /\b(last (week|month|night|year)|yesterday|this morning|in 20\d\d|years ago|months ago)\b/i.test(f),
      contrarian: /\b(secret|unpopular|myth|wrong|nobody tells you|no one tells you|stop|isn['’]t|aren['’]t|don['’]t need|doesn['’]t|not the|never|overrated|the truth|lie|still (think|believe|treat|assume)|the opposite)\b/i.test(f) && !/^before you/i.test(f),
      absolute: /\b(most|every|everyone|all|always|nobody|no one|the only)\b/i.test(f),
      shift: /\b(changed|changing|shift|shifted|moment|era|is here|no longer|used to|past (year|12 months|few months)|this year|in the last)\b/i.test(f),
      question: /\?/.test(f),
      colon: /:\s*$/.test(f),
      short: f.length <= 60,
      announce: ANNOUNCE.test(f),
      gapWords: /\b(and yet|yet|but|still|only|meanwhile|while most|most teams|nobody|no one)\b/i.test(h.split('\n').slice(1).join(' ') || '')
    };
  }

  function detect(hook) {
    const F = hookFeatures(hook);
    const s = {}; const ev = {}; const add = (id, pts, why) => { s[id] = (s[id] || 0) + pts; (ev[id] = ev[id] || []).push(why); };
    if (F.entity && F.number) add('specific_surprise', 3, `names ${F.entities[0]} and gives a number (${F.numbers[0].value})`);
    else if (F.number && F.absolute) add('specific_surprise', 1.5, `a number (${F.numbers[0].value}) framed against "${F.line.match(/\b(most|every|everyone|all|always|nobody|no one|the only)\b/i)[0]}"`);
    if (F.stakes) add('stakes_first', 3, 'opens on the reader\'s decision or cost');
    if (F.firsthandVerb && (F.entity || F.firstPerson)) add('insider_access', 3, 'first-hand access to a named person or company');
    else if (F.firstPerson && F.entity) add('insider_access', 1.5, 'first person plus a named entity');
    if (F.news && F.entity) add('news_take', 3, 'something a named company just did');
    else if (F.news) add('news_take', 1.5, 'time-sensitive wording');
    if (F.story) add('story_open', F.line.startsWith('"') || F.line.startsWith('“') ? 3 : 2, F.line.startsWith('"') || F.line.startsWith('“') ? 'opens on dialogue' : 'opens inside a moment in time');
    if (F.contrarian) add('contrarian_reveal', F.absolute ? 3 : 2, 'pushes against a common belief');
    else if (F.absolute && /\b(only|never|no one|nobody|without)\b/i.test(F.line)) add('contrarian_reveal', 1.5, 'an absolute claim about what most people do');
    if (F.shift) add('shift_observation', 2.5, 'names a change over time');
    if (F.lines >= 2 && F.number && F.gapWords) add('scale_vs_gap', 3, 'scale fact, then a gap line');
    else if (F.number && F.lines >= 2) add('scale_vs_gap', 1, 'two lines with a number first');
    const ranked = ORDER.filter(id => s[id]).map(id => ({ id, name: TECHNIQUES[id].name, score: s[id], evidence: ev[id] })).sort((a, b) => b.score - a.score);
    return { ranked, top: ranked[0] || null, announcement: F.announce, features: F };
  }

  // ------------------------------------------------------------------ corpus stats + exemplars
  let CORPUS = []; let STATS = null;
  function setCorpus(list) {
    CORPUS = (list || []).filter(o => o && (o.text || o.hook)).map(o => {
      const hook = String(o.hook || firstLine(o.text)).slice(0, 210);
      const d = detect(hook);
      return { id: String(o.id || o.url || ''), creator: o.creator || o.creatorName || '', role: o.role || '', url: o.url || o.sourceUrl || '', mult: Number(o.mult || o.multiplier || 0), text: o.text || '', hook, type: o.type || 'playbook', announcement: d.announcement || (o.type === 'announcement'), technique: d.top ? d.top.id : null, postedAt: o.postedAt || '' };
    });
    const pool = CORPUS.filter(o => !o.announcement && o.mult > 0);
    const med = arr => { const a = arr.slice().sort((x, y) => x - y); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : 0; };
    const base = med(pool.map(o => o.mult));
    STATS = { n: pool.length, baseline: base, techniques: ORDER.map(id => { const S = pool.filter(o => o.technique === id); return { id, name: TECHNIQUES[id].name, n: S.length, median: S.length ? med(S.map(o => o.mult)) : 0, share3: S.length ? S.filter(o => o.mult >= 3).length / S.length : 0 }; }), untagged: pool.filter(o => !o.technique).length };
    return STATS;
  }
  function stats() { return STATS; }
  function exemplars(techId, k = 4, excludeCreator = '') {
    const seen = new Set(); const out = [];
    for (const o of CORPUS.filter(o => !o.announcement && o.technique === techId && o.creator !== excludeCreator).sort((a, b) => b.mult - a.mult)) {
      if (seen.has(o.creator)) continue; seen.add(o.creator); out.push(o); if (out.length >= k) break;
    }
    return out;
  }

  // ------------------------------------------------------------------ what the source post argues
  const THEMES = [
    { id: 'agents', re: /\b(agents?|agentic|tool calls?|mcp|orchestrat|autonom|workflow|automation)/i, audience: 'teams building agents', decision: 'ship your next agent', belief: 'a better model fixes a flaky agent', shift: 'what an agent is trusted to do without a person watching', gap: 'Most agent demos never meet a real workflow.', actions: ['Put the human check at the one irreversible step, not on every step.', 'Log every tool call so a failure can be replayed instead of guessed at.'], couplet: ['An agent that cannot be checked will not be trusted.', 'Trust is the feature.'], question: 'Where does the human check sit in your agent workflow today?' },
    { id: 'cost', re: /\b(tokens?|latency|bill|cost|spend|p95|cheaper|expensive|budget|margin|inference)/i, audience: 'AI product teams', decision: 'pay next month\'s model bill', belief: 'the model is the expensive part', shift: 'how AI teams pay for inference', gap: 'Most teams never look at where the tokens actually go.', actions: ['Trace one real task end to end and count where the tokens go before touching a prompt.', 'Route the reading and filtering to a cheap model; keep the frontier model for judgment.'], couplet: ['The model is rarely the expensive part.', 'The workflow around it is.'], question: 'Where is your AI workflow leaking the most tokens or time right now?' },
    { id: 'evals', re: /\b(evals?|evaluation|benchmark|test set|golden set|accuracy|hallucinat|regression)/i, audience: 'AI teams', decision: 'ship your next prompt change', belief: 'evals are a QA step you add at the end', shift: 'how AI teams decide a change is safe to ship', gap: 'Most teams still ship on vibes.', actions: ['Write five pass or fail checks from real failures before the next prompt change.', 'Run them on every change, in the pull request, not in a quarterly review.'], couplet: ['Evals are not a QA step.', 'They are how you know what you shipped.'], question: 'What does your team check before a prompt or model change goes live?' },
    { id: 'pm', re: /\b(product managers?|PMs?|roadmaps?|strategy|prioriti|stakeholders?|discovery|ratio)\b/i, audience: 'product managers', decision: 'write your next roadmap', belief: 'AI makes the PM less important', shift: 'what a PM is expected to do on an AI team', gap: 'Most roadmaps still assume the model is the hard part.', actions: ['Write the eval before the PRD; it is the clearest spec you will ever ship.', 'Own the failure cases, not just the happy-path demo.'], couplet: ['Product judgment did not get automated.', 'It got more expensive to skip.'], question: 'How has AI changed what you expect from a PM on your team?' },
    { id: 'career', re: /\b(hiring|hired|interviews?|careers?|jobs?|promotion|resume|layoffs?|salary|headcount)\b/i, audience: 'people in tech', decision: 'take the next AI role', belief: 'the old career ladder applies', shift: 'what companies hire for in AI roles', gap: 'Most career advice was written for a job market that no longer exists.', actions: ['Show one shipped thing instead of one more certificate.', 'Learn to read an eval and a cost trace; both are now part of the job.'], couplet: ['The title matters less every year.', 'What you can ship matters more.'], question: 'What has changed about how you are hiring or being hired this year?' },
    { id: 'learning', re: /\b(courses?|tutorials?|resources?|curriculum|bootcamp|certif\w*|docs|documentation|learn(ing)? (ai|directly|from)|free)\b/i, audience: 'people learning AI', decision: 'pay for an AI course', belief: 'you need a paid course to learn AI properly', shift: 'where the best AI learning material comes from', gap: 'Most of the best material is free and written by the teams shipping the models.', actions: ['Start from the official docs of one model provider and build one real thing with it.', 'Keep a running list of what you built, not what you watched.'], couplet: ['The best AI education is not behind a paywall.', 'It is in the docs of the people shipping the models.'], question: 'Which free resource taught you the most this year?' },
    { id: 'launch', re: /\b(released?|releasing|launch(ed|ing)?|announc\w*|new model|open[- ]sourc\w*|open-weight|sota|state of the art|version|v\d)\b/i, audience: 'people watching AI news', decision: 'switch models again', belief: 'every new release is worth switching for', shift: 'how fast model releases turn into product changes', gap: 'Most teams will read the headline and change nothing.', actions: ['Run the new model against your own eval set before you believe any benchmark.', 'Change one workflow, measure it for a week, then decide.'], couplet: ['Every launch moves the frontier.', 'Few of them move your product.'], question: 'Which recent launch actually changed something in your stack?' },
    { id: 'writing', re: /\b(writing|write|communicat\w*|memos?|decks?|slides|presentation|storytell\w*)\b/i, audience: 'builders', decision: 'send that memo', belief: 'AI makes writing skill matter less', shift: 'how much of the thinking happens in the writing', gap: 'Most AI output still reads like nobody owned it.', actions: ['Write the one-line claim first; if it does not hold alone, the memo will not either.', 'Cut every sentence the reader could have predicted.'], couplet: ['Clear writing is a product skill.', 'AI raised the floor and the bar.'], question: 'What is the one writing habit that still saves you the most time?' }
  ];
  const GENERAL = { id: 'general', audience: 'AI product teams', decision: 'ship your next AI feature', belief: 'the hard part is the model', shift: 'what it takes to ship an AI feature people keep using', gap: 'Most teams are still solving the wrong half of the problem.', actions: ['Pick one real workflow and measure it before and after.', 'Make the failure visible to the user instead of hiding it.'], couplet: ['The hard part was never the demo.', 'It is what happens after.'], question: 'Where is this showing up in your work right now?' };
  function themeOf(text) { const t = String(text || ''); let best = null, bestN = 0; for (const th of THEMES) { const n = (t.match(new RegExp(th.re.source, 'gi')) || []).length; if (n > bestN) { best = th; bestN = n; } } return best || GENERAL; }

  function normText(t) { return String(t || '').replace(/\r/g, '').replace(/([a-z][.!?])([A-Z])/g, '$1 $2'); }
  const BULLET = /^(\d+[.)]|[-•→↳✅✔▪●◦*]|[\u{1F300}-\u{1FAFF}])\s*/u;
  function isListLine(l) { return BULLET.test(l); }
  function stripBullet(l) { return l.replace(BULLET, ''); }
  function lower1(s, context) {
    s = String(s || ''); if (!s) return s;
    const first = (s.match(/^[^\s]+/) || [''])[0].replace(/[^A-Za-z0-9'’-]/g, '');
    const second = (s.match(/^\S+\s+(\S+)/) || [])[1] || '';
    if (/^[A-Z][A-Z0-9]/.test(first) || /\d/.test(first) || first === 'I' || /^\d/.test(second)) return s;
    if (context) { const capN = (context.match(new RegExp('\\b' + first + '\\b', 'g')) || []).length; const lowN = (context.match(new RegExp('\\b' + first.toLowerCase() + '\\b', 'g')) || []).length; if (capN >= 2 && lowN === 0) return s; }
    if (new RegExp(BRANDS.source).test(first)) return s;
    if (/^[A-Z]/.test(second) && !/^(I|AI|PM|PMs|LLM|LLMs)$/.test(second)) return s;
    if (context && new RegExp('[a-z,;]\\s' + first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(context)) return s;
    return s[0].toLowerCase() + s.slice(1);
  }
  function endDot(s) { s = stripEnd(s); return /[.!?"”]$/.test(s) ? s : s + '.'; }
  function possessive(n) { return /s$/i.test(n) ? n + '’' : n + '’s'; }

  const CLAIM_RE = /\b(but|instead|actually|really|the real|the truth|don['’]t need|doesn['’]t|isn['’]t|aren['’]t|wasn['’]t|never|most|should|stop|wrong|matters|because|means|turns out|the problem|the point|the lesson|the difference|here['’]s why|not about|no longer)\b/i;
  const NOISE_RE = /https?:\/\/|\b(big thanks|shoutout|shout-out|link in|comments? below|in the comments|repost|follow me|dm me|newsletter|subscribe|save this|bookmark this|share this|sign up|link below|check it out|try it|watch me|let me know|thoughts\?)\b/i;
  const PRONOUN_START = /^(?:\S+\s+){0,5}(it|they|them|this|these|those|he|she|that)\b/i;
  function claimScore(s, idx) {
    const w = words(s).length; if (w < 5 || w > 30) return -1;
    if (/\?$/.test(s) || NOISE_RE.test(s)) return -1;
    if (/^(here|so|also|plus|p\.?s\b|ps\b|follow|comment|repost|like|share|dm|link|👇|👉|if you|when you)\b/i.test(s)) return -1;
    let sc = 0;
    if (CLAIM_RE.test(s)) sc += 2;
    if (/\b(i|we|my|our|me)\b/i.test(s)) sc -= 1.5;
    if (PRONOUN_START.test(s)) sc -= 1.5;
    else if (w < 12 && /\b(it|they|them)\b/i.test(s)) sc -= 1;
    if (/^(probably|maybe|perhaps|i think|i guess|honestly)\b/i.test(s)) sc -= 0.5;
    if (numberFacts(s).length) sc += 1;
    if (entities(s).length) sc += 0.5;
    if (w >= 8 && w <= 22) sc += 1;
    return sc - idx * 0.15;
  }
  function pickClaim({ hookLines, bodySentences, proseLines, structure }) {
    const cands = [];
    hookLines.slice(1).forEach((l, i) => sentences(l).forEach(s => cands.push({ s, idx: i })));
    if (structure === 'list') proseLines.forEach((l, i) => sentences(l).forEach(s => cands.push({ s, idx: i + 1 })));
    else bodySentences.slice(0, 8).forEach((s, i) => cands.push({ s, idx: i + 1 }));
    let bi = -1, bestSc = -Infinity;
    cands.forEach((c, i) => { const sc = claimScore(c.s, c.idx); if (sc > bestSc) { bi = i; bestSc = sc; } });
    let best = bi >= 0 ? cands[bi].s : '';
    // a claim that leans on a pronoun needs the sentence before it
    if (bi > 0 && PRONOUN_START.test(best) && words(cands[bi - 1].s).length + words(best).length <= 32 && claimScore(cands[bi - 1].s, 0) >= 0) best = `${endDot(cands[bi - 1].s)} ${best}`;
    if (!best || bestSc < 1) best = hookLines.slice(0, 2).join(' ');
    return clean(best).replace(/^[\-•→↳]\s*/, '').replace(/^(but honestly|honestly|the truth is|here['’]s the thing)[,:]?\s+/i, m => '');
  }

  function extract(item) {
    const text = normText(item.text);
    const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
    const srcLines = lines.length ? lines : normText(item.hook || item.topic || '').split(/\n|\s\/\s/).map(s => s.trim()).filter(Boolean);
    const hookLines = [srcLines[0] || ''];
    if (srcLines[1] && hookLines[0].length < 90 && !isListLine(srcLines[1]) && srcLines[1].length <= 150 && !NOISE_RE.test(srcLines[1])) hookLines.push(srcLines[1]);
    const hook = hookLines.join('\n');
    const truncated = text.length >= 690;
    const letters = w => words(w).filter(x => /[a-z]{2,}/i.test(x)).length;
    const usable = letters(hook) >= 4 && letters(text) >= 25 && !/\b(this meme|made? a meme)\b/i.test(hook);
    const reason = usable ? '' : (item.media && item.media !== 'text' ? 'This is mostly an image or video post. The text we have is too thin to rebuild from, so read the original instead.' : 'The text we have is too thin to rebuild from. Read the original instead.');
    let rest = lines.length ? lines.slice(hookLines.length) : [];
    if (!rest.length && item.insight) rest = [String(item.insight)];
    const listLines = rest.filter(isListLine); const proseLines = rest.filter(l => !isListLine(l));
    const structure = listLines.length >= 3 ? 'list' : (hookFeatures(hook).story ? 'story' : 'prose');
    const bodySentences = proseLines.flatMap(l => sentences(l));
    let points = structure === 'list'
      ? listLines.map(l => clean(stripBullet(l))).filter(l => words(l).length >= 3)
      : bodySentences.filter(s => words(s).length >= 6 && !/\?$/.test(s) && !NOISE_RE.test(s));
    points = points.filter(p => !/https?:\/\//.test(p));
    if (truncated && points.length && !/[.!?)"”]$/.test(points[points.length - 1])) points.pop();
    points = points.map(p => cap(stripEnd(p.replace(/\s*[\u{1F300}-\u{1FAFF}\u2600-\u27BF]\uFE0F?\s*$/u, '')).replace(/^(and|but|so|also|plus)\s+/i, ''))).filter(Boolean).slice(0, 5);
    // fact lines: whole sentences (hook first, then body) that carry a number; never cut mid-sentence
    const factLines = []; const seenF = new Set();
    for (const s of hookLines.flatMap(l => sentences(l)).concat(bodySentences, structure === 'list' ? points : [])) {
      const nums = numberFacts(s); if (!nums.length) continue; const c = clean(s);
      if (c.length < 18 || c.length > 125 || seenF.has(c) || NOISE_RE.test(c)) continue; seenF.add(c);
      factLines.push({ text: stripEnd(c), number: nums[0].value, entity: entities(c)[0] || null }); if (factLines.length >= 6) break;
    }
    const family = (text.match(/\b(my (son|daughter|kid|kids|wife|husband|mom|dad|mother|father|family|parents)|our (son|daughter|kids|child|children)|empty nest\w*|birthday|wedding|anniversary|funeral|passed away|moved? (him|her|them) in|vacation|holiday)\b/gi) || []).length;
    const work = (text.match(/\b(ai|model|models|agents?|product|prompt|eval\w*|tokens?|code|engineer\w*|startup|team|teams|customer\w*|launch\w*|data|llm\w*)\b/gi) || []).length;
    const personal = family >= 1 && work <= 2;
    const idea = personal ? '' : pickClaim({ hookLines, bodySentences, proseLines, structure });
    const ideaFirstPerson = /\b(I|I'm|I’m|I've|I’ve|I'd|I’d|my|me|we|we're|we’re|we've|we’ve|our|us)\b/.test(idea);
    const prose = rest.join(' ');
    const nums = numberFacts(hook + ' ' + prose); const ents = entities(hook + ' ' + prose);
    const theme = themeOf(hook + ' ' + prose);
    const d = detect(hook);
    const topic = clean(hookLines[0] || '').replace(/^["“]|["”]$/g, '').replace(/[.!?:]+$/, '');
    const age = item.age != null && item.age !== '' ? Number(item.age) : (item.postedAt ? Math.round((Date.now() - new Date(item.postedAt).getTime()) / 864e5) : null);
    const when = age == null || Number.isNaN(age) ? 'recently' : age <= 7 ? 'this week' : age <= 35 ? 'recently' : 'a while back';
    return { hook, hookLines, text, usable, reason, personal, ideaFirstPerson, idea: stripEnd(idea), points: personal ? [] : points, factLines: personal ? [] : factLines, numbers: nums, entities: ents, theme, structure, truncated, detection: d, when, topic: topic.length > 90 ? topic.slice(0, 88).replace(/\s+\S*$/, '') : topic };
  }
  function suggestFormat(ex) { if (ex.personal) return 'story'; if (ex.structure === 'list') return /\b(how to|steps?|checklist|runbook|setup|guide|playbook)\b/i.test(ex.hook + ' ' + ex.points.join(' ')) ? 'runbook' : 'teardown'; if (ex.structure === 'story') return 'story'; return 'thesis'; }
  function applicable(id, ex, angle) {
    if (id === 'specific_surprise' || id === 'scale_vs_gap') return !!bestFact(ex, false);
    if (id === 'news_take') { const F = hookFeatures(ex.hookLines[0] || ''); return F.news && F.entity && (ex.hookLines[0] || '').length <= 120; }
    if (id === 'insider_access') return /\b(I|I'm|I’m|I've|I’ve|my|we|we've|we’ve|our)\b/.test(angle || '');
    if (id === 'story_open') return /["“”]|\b(said|asked|told me|replied|texted|wrote me)\b/i.test(angle || '');
    return true;
  }

  // ------------------------------------------------------------------ hook generation + scoring
  function fit(line, max) {
    line = clean(line); if (line.length <= max) return line;
    const head = line.slice(0, max); const sb = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
    if (sb >= max * 0.4) return head.slice(0, sb + 1);
    return stripEnd(head.replace(/\s+\S*$/, '')) + '.';
  }
  function twoLines(a, b, alt) {
    const dot = x => /[.!?:"”\]]$/.test(x) ? x : x + '.';
    a = dot(stripEnd(cap(a))); b = dot(cap(clean(b)));
    let out = `${a}\n${b}`;
    if (out.length > 210 && alt) { const b2 = dot(cap(clean(alt))); if (a.length + 1 + b2.length <= 210) return `${a}\n${b2}`; }
    if (out.length > 210) { b = fit(b, 210 - a.length - 1); out = `${a}\n${b}`; }
    if (out.length > 210) { a = fit(a, 120); b = fit(b, 210 - a.length - 1); out = `${a}\n${b}`; }
    return out;
  }
  function firstSentence(s, max = 120) { const x = sentences(s)[0] || clean(s); return x ? fit(x, max) : ''; }
  function bestFact(ex, needEntity) { const f = ex.factLines.find(f => (!needEntity || f.entity) && !/^(i|we|my|our|before you|if you|read this)\b/i.test(f.text)); return f ? f.text : ''; }

  function hashStr(s) {
    let h = 2166136261 >>> 0;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }
  function postSeedFor(item, ex) {
    return hashStr([
      (item && item.id) || '',
      (ex && ex.hook) || '',
      (ex && ex.topic) || '',
      ((ex && ex.text) || '').slice(0, 140)
    ].join('|'));
  }
  function normTokens(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/([a-z0-9])['’]([a-z0-9])/g, '$1$2')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  }
  function checkSourceOverlap(draftText, sourceText, minRun = 6) {
    const dToks = normTokens(draftText);
    const sToks = normTokens(sourceText);
    if (dToks.length < minRun || sToks.length < minRun) {
      return { matchedPhrases: [], overlapPct: 0, maxRun: 0 };
    }
    const ngrams = new Set();
    for (let i = 0; i <= sToks.length - minRun; i++) {
      ngrams.add(sToks.slice(i, i + minRun).join(' '));
    }
    const srcPad = ` ${sToks.join(' ')} `;
    const matchedIdx = new Set();
    const matchedPhrases = [];
    const seenPhrases = new Set();
    let maxRun = 0;
    let lastEnd = -1;
    let i = 0;
    while (i <= dToks.length - minRun) {
      const seedGram = dToks.slice(i, i + minRun).join(' ');
      if (!ngrams.has(seedGram)) { i++; continue; }
      let len = minRun;
      while (i + len < dToks.length && srcPad.includes(` ${dToks.slice(i, i + len + 1).join(' ')} `)) {
        len++;
      }
      if (len > maxRun) maxRun = len;
      for (let k = i; k < i + len; k++) matchedIdx.add(k);
      if (i + len > lastEnd) {
        const phrase = dToks.slice(i, i + len).join(' ');
        if (!seenPhrases.has(phrase)) {
          seenPhrases.add(phrase);
          matchedPhrases.push(phrase);
        }
        lastEnd = i + len;
      }
      i += Math.max(1, len - minRun + 1);
    }
    const overlapPct = dToks.length ? Math.round((matchedIdx.size / dToks.length) * 100) : 0;
    return { matchedPhrases, overlapPct, maxRun };
  }

  // Original, concept-specific [technique, line1, line2] hook banks (zero clichés, zero source-copying).
  const CONCEPT_HOOKS = {
    security: [
      ['stakes_first', 'Before granting an agent write access, audit every key it can touch', 'The fastest way to trigger an all-hands code red is skipping permission boundaries'],
      ['shift_observation', 'Every engineering org that sprinted on AI is now opening the security bill', 'Unreviewed tool scopes and shared tokens are becoming the top rollout blocker'],
      ['contrarian_reveal', 'Most teams treat AI security as a legal checkbox before launch', 'In practice, least-privilege sandboxing is what lets you ship autonomously at all'],
      ['stakes_first', 'Speed without permission boundaries is not velocity', 'It is a vulnerability backlog waiting for your first real customer incident'],
      ['contrarian_reveal', 'Prompt rules will not stop a compromised tool call', 'Only hard allowlists, short-lived credentials, and isolated runtimes hold up']
    ],
    harness: [
      ['contrarian_reveal', 'Most teams blame the model checkpoint when a workflow feels brittle', 'Nine times out of ten, the missing piece is the harness wrapped around it'],
      ['shift_observation', 'Raw model intelligence jumped ahead while daily reliability lagged behind', 'The teams winning now invest in state machines, clean context, and retry loops'],
      ['stakes_first', 'Before swapping to a newer model, inspect the scaffolding around your current one', 'Tight inputs and deterministic checks between steps usually beat a checkpoint upgrade'],
      ['contrarian_reveal', 'A frontier model dropped into a messy workflow still makes messy mistakes', 'Wrapping an ordinary model in crisp guardrails beats raw intelligence every week'],
      ['shift_observation', 'The real moat quietly moved from the prompt to the control loop', 'How you constrain tools, catch drift, and recover from errors decides everything']
    ],
    reflection: [
      ['shift_observation', 'Twelve months of shipping AI products taught one humbling lesson', 'Almost none of the lasting wins came from chasing launch-day headlines'],
      ['contrarian_reveal', 'Most year-end AI recaps obsess over which model topped the chart', 'The real story sits in the quiet habits that kept workflows alive past week one'],
      ['shift_observation', 'Half the AI tools people hyped in January have already been replaced', 'Three operating instincts stayed undefeated across every single quarter'],
      ['stakes_first', 'Strip away the launch noise from the past year and check your retention', 'Only workflows a team opens unprompted every Monday actually moved the needle'],
      ['contrarian_reveal', 'The hardest lessons of the past year were not about prompts at all', 'They were about eval discipline, security cleanup, and saying no to noisy demos']
    ],
    coding: [
      ['contrarian_reveal', 'Writing code got ten times faster, yet shipping safely did not', 'Review rigor, test coverage, and system boundaries are the new bottleneck'],
      ['shift_observation', 'AI coding tools changed what senior engineering judgment looks like', 'Drafting lines is cheap; knowing which abstraction survives six months is priceless'],
      ['stakes_first', 'Hand a coding agent a fuzzy ticket and an untested repo at your own risk', 'It will turn unclear requirements into subtle production debt in minutes'],
      ['contrarian_reveal', 'Most teams measure coding tools by lines generated per developer', 'The metric that matters is how many changes survive review without rework']
    ],
    pricing: [
      ['contrarian_reveal', 'Per-seat pricing quietly punishes your best AI features', 'When one workflow saves five logins, flat seat math shrinks your own upside'],
      ['shift_observation', 'CFOs stopped approving AI renewals on excitement alone', 'Every renewal now comes down to verifiable hours saved and clean unit economics'],
      ['stakes_first', 'Check your gross margin per completed task before celebrating usage spikes', 'Heavy adoption should strengthen your economics, not squeeze them'],
      ['contrarian_reveal', 'Most AI pricing debates start with what competitors charge', 'They should start with the measurable outcome the customer refuses to lose']
    ],
    ux: [
      ['contrarian_reveal', 'A blank chat box is the laziest interface you can ship', 'Users want a tedious step finished cleanly inside the screen they already open'],
      ['shift_observation', 'The best AI products stopped looking like chatbots', 'They put smart defaults, inline edits, and clear confidence cues right where work happens'],
      ['stakes_first', 'Make users write a four-paragraph prompt and adoption dies on day two', 'Collapse the friction into one structured click with a fast way to correct mistakes'],
      ['contrarian_reveal', 'Hiding how an AI reached an answer does not make it feel magical', 'Showing sources and quick undo controls is what earns repeat daily trust']
    ],
    trust: [
      ['stakes_first', 'One silent wrong action erases ten hours of saved time', 'Put human sign-off on irreversible calls and instant undo on everything else'],
      ['contrarian_reveal', 'Users do not need an AI system to be right 100% of the time', 'They need clear boundaries, inspectable steps, and a painless override when it slips'],
      ['shift_observation', 'Trust calibration became a first-class product design problem', 'Great teams match autonomy directly to the blast radius of a mistake'],
      ['stakes_first', 'Before letting a workflow send an email or mutate data, ask one question', 'How many seconds does it take a human to spot and reverse a bad run?']
    ],
    prd: [
      ['contrarian_reveal', 'A 20-page PRD cannot specify a probabilistic product', 'A clickable prototype and 20 graded pass/fail examples align a team in one afternoon'],
      ['shift_observation', 'Static requirement docs are giving way to living eval sheets', 'Teams get sharper feedback reacting to real model outputs than reading prose'],
      ['stakes_first', 'Stop spending three weeks polishing a spec nobody has tested against real inputs', 'Build the smallest working slice first and let edge cases write the document']
    ],
    factory: [
      ['contrarian_reveal', 'Shipping twice as many AI features is not a product strategy', 'When building is cheap, picking the wrong problem just burns trust faster'],
      ['shift_observation', 'The feature factory model broke the moment output stopped being scarce', 'Product teams now win on problem selection, failure ownership, and weekly retention'],
      ['stakes_first', 'Count how many features shipped last quarter are still used every week', 'That ratio tells you more about product health than any sprint velocity chart']
    ],
    waterfall: [
      ['contrarian_reveal', 'Locked upfront plans break on the first messy customer prompt', 'Ship to a small opt-in cohort, grade real runs, and tighten weekly'],
      ['shift_observation', 'Big-bang AI launches quietly turned into the riskiest bet on the roadmap', 'Short learning loops with real traffic catch failure modes while stakes are small']
    ],
    roadmap: [
      ['contrarian_reveal', 'Rigid feature-date roadmaps assume the model behaves predictably upfront', 'Anchor quarters on pass-rate targets, latency budgets, and repeat adoption instead'],
      ['stakes_first', 'Keep the customer problem fixed and the technical path flexible', 'Underlying capabilities shift too fast to lock implementation details six months out']
    ],
    discovery: [
      ['stakes_first', 'Automating a broken workflow only creates bad output faster', 'Watch five real users do the task manually before wiring up a single model call'],
      ['contrarian_reveal', 'Faster prototyping did not make customer discovery optional', 'It made skipping discovery the fastest way to ship polished noise']
    ],
    eval: [
      ['contrarian_reveal', 'Public benchmarks tell you what a model does in a lab, not in your product', 'Twenty messy rows from your own users tell you if a change is safe to ship'],
      ['stakes_first', 'Tweaking prompts without a regression suite is guesswork in disguise', 'You fix one headline case and quietly break three workflows users depend on'],
      ['shift_observation', 'Serious AI teams moved evals straight into the pull request', 'Every production bug now becomes a permanent pass/fail check that never returns'],
      ['contrarian_reveal', 'Most teams delay evals until after launch, calling them polish', 'In reality, evals are the cheapest spec you will ever write']
    ],
    cost: [
      ['contrarian_reveal', 'When an AI bill spikes, the culprit is rarely the price per token', 'Nine times out of ten, unguarded loops are re-reading massive files repeatedly'],
      ['stakes_first', 'Enforce file-size and token ceilings in code, not polite prompt notes', 'Models ignore gentle suggestions under load; deterministic guards never do'],
      ['shift_observation', 'Smart teams stopped running one expensive model for every single step', 'Route routine reading cheaply and save frontier reasoning for the final call'],
      ['contrarian_reveal', 'Downgrading to a smaller model without rerunning evals is false economy', 'You trim the invoice today and pay for it in churn next quarter']
    ],
    context: [
      ['contrarian_reveal', 'Most apparent model hallucinations are actually messy context bugs', 'Trim noisy history, tighten retrieval, and accuracy jumps without changing models'],
      ['stakes_first', 'Dumping an entire folder into the prompt rarely helps the answer', 'Fewer, cleaner facts with inline source traces cut latency and raise quality'],
      ['shift_observation', 'Context engineering quietly passed prompt wording in daily impact', 'What you leave out of the window often matters more than what you put in']
    ],
    career: [
      ['contrarian_reveal', 'A polished resume no longer clears the AI PM interview bar alone', 'One live weekend tool paired with a crisp eval note beats ten lines of buzzwords'],
      ['shift_observation', 'Hiring panels got sharp at separating AI talkers from builders', 'They now ask how you scoped ambiguity, graded failures, and capped blast radius'],
      ['stakes_first', 'Do not collect another passive certificate before applying to AI roles', 'Put one working workflow in front of five real users and document what broke'],
      ['contrarian_reveal', 'Your non-AI product track record is not obsolete', 'It just needs to be translated into quality bars, trade-offs, and shipped proof']
    ],
    learn: [
      ['contrarian_reveal', 'The best AI curriculum is free and published by the teams building the models', 'Yet people still drop thousands on repackaged slide decks that age in a month'],
      ['stakes_first', 'Stop queuing up another ten hours of AI explainer videos', 'Ship one messy workflow against real files this weekend and grade twenty runs'],
      ['shift_observation', 'Passive learning falls behind faster than ever in AI', 'Keeping a short build log of real experiments compounds across every tool shift']
    ],
    org: [
      ['contrarian_reveal', 'Top-down AI manifestos rarely change what a team does on Monday', 'Saving one group three hours on a task they dread spreads ten times faster'],
      ['shift_observation', 'Real adoption happens when a solo prompt becomes a shared team habit', 'Fixed inputs, clean output templates, and clear ownership close the gap'],
      ['stakes_first', 'Stop tracking AI adoption by seat activations and login counts', 'Measure repeat weekly usage and actual rework eliminated instead']
    ],
    prototype: [
      ['contrarian_reveal', 'An AI demo takes an afternoon; a dependable product takes months of restraint', 'The last 10% is handling ugly inputs, partial failures, and graceful fallbacks'],
      ['stakes_first', 'Judge a prototype on day fourteen, not during the launch-day applause', 'If nobody opens it unprompted twice in a row, it is still a toy'],
      ['shift_observation', 'The barrier to building an impressive demo dropped to almost zero', 'The barrier to earning repeat weekly trust barely moved at all']
    ],
    agent: [
      ['contrarian_reveal', 'Adding more tools to a flaky agent rarely fixes it', 'Narrower scope, replayable logs, and crisp exit conditions do'],
      ['shift_observation', 'An agent that passes once on a clean prompt is a party trick', 'An agent a team trusts every Monday morning is a disciplined product'],
      ['stakes_first', 'Log every tool call and input before expanding an agent to the whole team', 'If you cannot replay a failure, you cannot fix it systematically'],
      ['contrarian_reveal', 'Full autonomy is usually the wrong first milestone for an AI workflow', 'Automate the noisy prep work and keep a human at the single irreversible step']
    ],
    launch: [
      ['contrarian_reveal', 'Every new model launch moves the leaderboard; few move your product', 'Run it on your own pass/fail set before spending a week migrating traffic'],
      ['shift_observation', 'Model releases arrive too fast for rewrite-heavy architectures', 'Keep routing swappable behind one clean layer and upgrade only when evals agree'],
      ['stakes_first', 'Before chasing the newest headline release, fix your top five user failures', 'Workflow discipline almost always outperforms a rushed model swap']
    ],
    writing: [
      ['contrarian_reveal', 'Polished generic prose is now the fastest way to get scrolled past', 'Readers stop for earned specifics, sharp trade-offs, and your real voice'],
      ['stakes_first', 'If someone can predict your next sentence, cut it', 'Rebuild every takeaway from your own operating lens instead of summarizing others']
    ]
  };

  function generateHooks({ techniques, ex, angle, proof, creator, creditMode = 'credit', max = 3, seed = null, variant = 'mirror', excludeL1 = null, excludeL2 = null }) {
    const th = (ex && ex.theme) || THEMES[THEMES.length - 1];
    const s = seed != null ? Number(seed) : postSeedFor(null, ex);
    const srcText = String((ex && ex.text) || (ex && ex.hook) || '');
    const concepts = extractConcepts(ex, 4);
    const whole = (txt, lim) => { const x = sentences(clean(txt))[0] || clean(txt); return x && x.length <= lim ? x : ''; };
    const take = angle ? whole(angle, 130) : '';
    const proofLine = proof ? whole(proof, 120) : '';
    const ent = (ex && ex.entities && ex.entities[0]) ? String(ex.entities[0]).trim() : '';
    const numObj = (ex && ex.numbers || []).find(n => {
      const v = String(n && n.value || '').trim();
      if (!v || v.length > 12) return false;
      if (!/^(?:[$€£]\d[\d.,]*(?:k|m|bn|b|\+)?|\d[\d.,]*(?:%|x|k|m|bn|b|\+)|\d{2,})$/i.test(v)) return false;
      if (/^(?:19|20)\d\d$/.test(v)) return false;
      const ctx = String(n && n.context || '');
      if (new RegExp(`\\b(?:gpt|claude|gemini|llama|qwen|deepseek|mistral|grok|v)\\s*-?\\s*${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(ctx)) return false;
      return true;
    });
    const cleanEnt = ent && ent.length >= 2 && ent.length <= 28 && !findJargon(ent) ? ent : '';
    const cleanNum = numObj ? String(numObj.value).trim() : '';

    const rawCands = [];
    const pushCand = (tech, a, b, priority = 1) => {
      if (!a || !b) return;
      rawCands.push({ tech, a: clean(a), b: clean(b), priority });
    };

    // 1. User-authored take/proof (at most 2 fresh framings so user words anchor without duplicating all hooks)
    if (take) {
      pushCand('contrarian_reveal', take, proofLine || 'Most teams only discover that once real users hit edge cases', 4);
      pushCand('story_open', `One pattern keeps repeating in production: ${lower1(stripEnd(take))}`, 'The fix starts with workflow discipline, not a bigger prompt', 3.4);
    } else if (proofLine) {
      pushCand('stakes_first', proofLine, 'Here is the operating lesson worth locking in before your next release', 3.6);
    }

    // 2. Concept-specific hooks matched to this exact post (highest topical specificity)
    concepts.forEach((c, ci) => {
      const bank = CONCEPT_HOOKS[c.id];
      if (!bank || !bank.length) return;
      const prio = 3.2 - ci * 0.35;
      bank.forEach(([tech, a, b]) => pushCand(tech, a, b, prio));
    });
    if (CONCEPT_HOOKS[th.id] && !concepts.some(c => c.id === th.id)) {
      CONCEPT_HOOKS[th.id].forEach(([tech, a, b]) => pushCand(tech, a, b, 2.2));
    }

    // 3. Entity / number anchored original hooks (rephrased, never verbatim source sentence)
    if (cleanEnt && cleanNum) {
      pushCand('specific_surprise', `${cleanEnt} just put a striking number on the board: ${cleanNum}`, 'The real lesson sits in the workflow discipline behind the headline', 2.9);
      pushCand('scale_vs_gap', `${cleanNum} around ${cleanEnt} grabs every feed`, 'Yet most teams still skip the guardrails needed to replicate that outcome', 2.7);
      pushCand('specific_surprise', `Everyone is quoting ${cleanNum} from ${cleanEnt} this week`, 'Very few teams are copying the operating habits that actually produced it', 2.6);
    } else if (cleanEnt) {
      pushCand('news_take', `${cleanEnt} just raised the bar again`, 'The smart move is testing one bounded workflow, not ripping out your stack', 2.5);
      pushCand('news_take', `Look past the latest ${cleanEnt} headline for a second`, 'The durable product shift sits in how teams measure reliability, not the press release', 2.3);
      pushCand('contrarian_reveal', `Every ${cleanEnt} update sparks a wave of rushed migrations`, 'Stronger teams run their own eval set first and keep calm', 2.2);
    } else if (cleanNum) {
      pushCand('scale_vs_gap', `${cleanNum} is the number grabbing attention right now`, 'The quiet gap is how few teams have the evals to hold that line at scale', 2.4);
      pushCand('specific_surprise', `Forget the hype around ${cleanNum} for a moment`, 'Ask what actually breaks the week real users rely on it every day', 2.2);
    }

    // 4. Broad theme-aware technique pool (6+ distinct hooks per theme/technique, zero stale clichés)
    const techBanks = {
      contrarian_reveal: [
        [`Most ${th.audience} still assume ${th.belief}`, 'In production, the opposite shows up by week two'],
        [`The consensus among ${th.audience} is that ${th.belief}`, 'Real-world reliability usually comes from fixing the workflow around it'],
        ['Buying better models rarely solves an operating problem', th.gap],
        ['Teams keep tuning prompts for a problem that lives in the product design', 'Clear constraints, grounded inputs, and human review carry far more weight'],
        ['The loudest AI debates miss the bottleneck sitting right in front of them', 'Execution fails on missing feedback loops, not missing ambition'],
        ['Chasing novelty feels like momentum until renewal season arrives', 'Steady weekly habits beat flashy prototypes every single quarter']
      ],
      shift_observation: [
        ['A quiet line just separated teams experimenting with AI from teams shipping it', 'One side talks capabilities; the other owns evals, latency, and trust'],
        [`The standard for ${th.audience} moved faster than most playbooks`, 'Habits that worked in a demo barely survive real Monday traffic'],
        ['Watch how seasoned AI teams spend their week compared to a year ago', 'Less time chasing launches, far more time hardening inputs and guards'],
        ['The gap between solo AI power users and full-team adoption is widening', 'Turning one private shortcut into a shared workflow is the real craft'],
        ['Capability stopped being the scarce resource on AI product teams', 'Sharp judgment on what to automate and where to pause took its place'],
        ['Most teams learned the hard way that demos are not milestones', 'Repeat unprompted usage is the only scoreboard that holds up']
      ],
      stakes_first: [
        [`Before you ${th.decision}, pressure-test the failure path first`, 'Happy-path screenshots never tell you how a product behaves under stress'],
        ['One avoidable regression costs more trust than five features can earn back', 'Build your pass/fail checks before widening traffic past a small cohort'],
        ['Speed magnifies whatever operating discipline you already have', 'With weak scoping and loose guards, AI only scales rework'],
        ['Every unguarded shortcut you ship today becomes next quarter\'s cleanup', 'Tight boundaries take an hour now and save an entire sprint later'],
        ['Ask one question before greenlighting the next AI initiative', 'How will a reviewer catch a wrong answer in under ten seconds?'],
        ['Do not scale a workflow from one champion to fifty people on gut feel', 'Run twenty messy real inputs through it and grade every single result']
      ],
      scale_vs_gap: [
        ['1 afternoon builds a flashy demo; 20 real test cases build a product', 'Almost every stalled rollout skipped the second half'],
        ['90% of teams spend their energy picking the model', 'The other 10% win by designing the context, checks, and fallback UX'],
        ['10 private prompts help 10 individuals move slightly faster', '1 shared, source-traced workflow transforms how an entire team ships'],
        ['5 minutes on a bad failure log beats 5 hours debating strategy slides', 'Real user friction is always the clearest roadmap'],
        ['100% accuracy is a myth with generative models', '100% clear recovery paths are completely within your control'],
        ['3 clear guardrails outperform a 30-page policy document', 'Put rules in code and UX where people actually work']
      ],
      specific_surprise: [
        ['20 graded rows of real customer data beat a 50-slide launch deck', 'Yet most teams still ship changes without a single regression check'],
        ['14 days of repeat usage is the only launch metric I trust', 'Day-one applause fades fast the moment edge cases appear'],
        ['1 irreversible mistake can undo 100 smooth automated runs', 'Always tie human approval directly to the blast radius'],
        ['5 real user interviews prevent 5 weeks of automating the wrong step', 'Faster building never rescues fuzzy problem framing'],
        ['2 minutes inspecting raw traces reveals more than 2 hours of guessing', 'Treat observability as part of the core product, not an afterthought'],
        ['30 days after launch, most AI features quietly lose half their users', 'The ones that stick cut a recurring task inside an existing workflow']
      ],
      news_take: [
        ['A fresh headline drops every week, yet the winning playbook barely budges', 'Tight scope, clean context, and measurable outcomes still decide who keeps users'],
        ['Everyone reacts to the announcement; few stop to check their own constraints', 'Test what actually improves your core workflow before changing direction'],
        ['Ignore the launch-day victory laps and inspect the day-thirty metrics', 'Durability under messy real traffic is the only verdict that counts'],
        ['When the whole feed debates a single release, zoom back out to the user', 'Did the underlying workflow actually get faster, safer, or easier to trust?'],
        ['New capabilities arrive fast; team habits adjust slowly', 'The advantage goes to leaders who turn noise into one repeatable experiment'],
        ['Most breaking AI updates change the ceiling, not the floor', 'Your real risk still lives in unhandled edge cases and weak onboarding']
      ],
      story_open: [
        ['"It worked great in the demo, so why did the team stop using it?"', 'That single question uncovers almost every real gap in AI product work'],
        ['"Can we just put a stricter sentence in the system prompt?"', 'No — put the guardrail in code and show the user what happened'],
        ['"Wait — how do we know the update did not break last week\'s wins?"', 'Silence in that room is the fastest case for a 20-row eval sheet'],
        ['"Who approved sending that output straight to a customer?"', 'If nobody can answer in five seconds, the workflow needs a gate'],
        ['"Two people love this tool; the other forty will not touch it."', 'That is not a model gap — that is a missing shared workflow'],
        ['"We saved two hours drafting, then spent three checking for errors."', 'Inline source traces turn that equation around immediately']
      ],
      insider_access: [
        ['Sitting through dozens of AI product reviews changed how I judge readiness', 'I skip the slick recording and ask to see the five ugliest failures'],
        ['Across real teams shipping AI, one contrast jumps out within ten minutes', 'Builders measure failure rates; tourists collect benchmark screenshots'],
        ['The sharpest product reviews I have joined this year lasted fifteen minutes', 'One live flow, twenty real inputs, and a blunt pass/fail scorecard'],
        ['Watching operators adopt new AI workflows up close reveals a simple truth', 'People keep tools that feel predictable, not tools that try to sound clever'],
        ['Every mature AI team I have seen eventually builds the same three habits', 'Clean input specs, replayable traces, and explicit human approval gates'],
        ['Inside high-trust teams, AI launches look surprisingly calm', 'They roll out to ten users, fix what breaks, and only then invite everyone']
      ]
    };
    Object.entries(techBanks).forEach(([tech, pairs]) => {
      pairs.forEach(([a, b]) => pushCand(tech, a, b, 1.0));
    });

    const wantedOrder = (Array.isArray(techniques) && techniques.length ? techniques : ORDER);
    const wantedRank = new Map(wantedOrder.map((id, i) => [id, wantedOrder.length - i]));
    const variantBoost = variant === 'contrarian' ? { contrarian_reveal: 1.1, stakes_first: 0.5 }
      : variant === 'playbook' ? { stakes_first: 0.9, scale_vs_gap: 0.8, specific_surprise: 0.7 }
      : {};

    // Deterministic jitter keyed by seed + variant + candidate index so posts & variants & regens rotate cleanly
    const scored = rawCands.map((c, idx) => {
      const jitter = (hashStr(`${s}|${variant}|${idx}|${c.a}`) % 1000) / 1000;
      const tBoost = (wantedRank.get(c.tech) || 0) * 0.25 + (variantBoost[c.tech] || 0);
      return { ...c, rank: c.priority + tBoost + jitter * 1.4 };
    }).sort((a, b) => b.rank - a.rank);

    // Format and apply hard quality + zero-overlap filter (NEVER relaxed)
    const valid = [];
    for (const c of scored) {
      const text = twoLines(c.a, c.b);
      if (text.length < 40 || text.length > 210) continue;
      const ls = text.split('\n');
      if (ls.length !== 2 || ls[0].length > 150 || ls[1].length > 150) continue;
      if (findJargon(text) || findBanned(text)) continue;
      if (srcText && checkSourceOverlap(text, srcText, 5).matchedPhrases.length > 0) continue;
      valid.push({ tech: c.tech, text, l1: ls[0].trim().toLowerCase(), l2: ls[1].trim().toLowerCase() });
    }

    const out = [];
    const extL1 = excludeL1 instanceof Set ? excludeL1 : new Set();
    const extL2 = excludeL2 instanceof Set ? excludeL2 : new Set();
    const localL1 = new Set();
    const localL2 = new Set();
    const usedTech = new Set();

    const tryPick = (allowSameTech, allowExternal) => {
      for (const c of valid) {
        if (out.length >= max) break;
        if (localL1.has(c.l1) || localL2.has(c.l2)) continue;
        if (!allowExternal && (extL1.has(c.l1) || extL2.has(c.l2))) continue;
        if (!allowSameTech && usedTech.has(c.tech)) continue;
        localL1.add(c.l1);
        localL2.add(c.l2);
        usedTech.add(c.tech);
        out.push({ technique: c.tech, text: c.text, score: scoreHook(c.text, c.tech) });
      }
    };
    tryPick(false, false);
    if (out.length < max) tryPick(true, false);
    if (out.length < max) tryPick(false, true);
    if (out.length < max) tryPick(true, true);
    return out;
  }

  function findJargon(text) { const m = String(text || '').match(JARGON); return m ? m[0] : null; }
  function findBanned(text) { const low = String(text || '').toLowerCase(); return BANNED.find(w => low.includes(w)) || null; }
  function scoreHook(text, techId) {
    const t = String(text || ''); const lines = t.split('\n').filter(s => s.trim()); const d = detect(t); const F = d.features;
    const need = (TECHNIQUES[techId] || {}).needs || [];
    const techOk = !techId || d.ranked.slice(0, 2).some(r => r.id === techId) || (techId === 'scale_vs_gap' && F.number && lines.length >= 2) || (techId === 'insider_access' && /\[/.test(t)) || (techId === 'story_open' && /^["“]/.test(t));
    const checks = [
      { ok: t.length >= 40 && t.length <= 210, label: `Fits above the fold (${t.length}/210)` },
      { ok: lines.length === 2 && lines.every(l => l.length <= 150), label: 'Two lines' },
      { ok: techOk, label: techId ? `Follows "${TECHNIQUES[techId].name}"` : 'Follows a technique' },
      { ok: !need.includes('concrete') || F.number || F.entity, label: 'Has a concrete number or name' },
      { ok: !findJargon(t), label: 'No internal terms' },
      { ok: !findBanned(t), label: 'No filler words' },
      { ok: !/\[[^\]]+\]/.test(t), label: /\[[^\]]+\]/.test(t) ? 'Fill the [bracket] with your own moment' : 'Nothing left to fill' }
    ];
    return { ok: checks.every(c => c.ok), checks, score: Math.round(checks.filter(c => c.ok).length / checks.length * 100) };
  }

  // ------------------------------------------------------------------ body + comment
  const POINT_LENSES = [
    {
      id: 'security', weight: 1.35,
      re: /\b(cyber|security|vuln(?:erabilit(?:y|ies))?|code red|permission|sandbox|least privilege|authz?|prompt injection|attack surface|breach|soc ?2|compliance|secret|credential|exfiltrat|exploit|lock ?down|shut down|patch)\b/i,
      label: 'Security debt comes due',
      shifts: [
        'Fast AI adoption multiplies unreviewed permissions and tool scopes — lock down least-privilege access, sandbox execution, and audit every write path.',
        'Treat every model tool call like an untrusted client: enforce strict allowlists, short-lived credentials, and explicit approval before touching production data.',
        'Teams that bolted agents onto shared API keys are hitting code-red cleanup now. Ship permission boundaries alongside the first prototype, not six months later.'
      ]
    },
    {
      id: 'harness', weight: 1.35,
      re: /\b(harness|scaffold(?:ing)?|wrapper|still so dumb|orchestrat\w*|tool[- ]use|retry loop|state machine|eval loop|runtime|guardrail|steering|control plane|control loop)\b/i,
      label: 'The harness beats the checkpoint',
      shifts: [
        'Raw model intelligence keeps climbing while unguided runs still stumble — tight state management, tool constraints, and recovery loops do the real heavy lifting.',
        'Before swapping to a newer model, tighten the wrapper around it: clean context windows, deterministic checks between steps, and clear failure exits.',
        'Strong teams stop asking how smart the model looks on a benchmark and start investing in the scaffolding that makes it predictable at 9 a.m. Monday.'
      ]
    },
    {
      id: 'reflection', weight: 1.25,
      re: /\b(reflections?|year in review|comes to an end|coming to an end|end of (?:the )?year|looking back|lessons? from|what i learned|hindsight|2025|2026|2027|over the past year|this past year)\b/i,
      label: 'Compounding lessons over hype',
      shifts: [
        'Strip away the headline launches from the past twelve months and the durable edge stayed boring: clear problem framing, tight evals, and repeatable team habits.',
        'The tools we celebrated six months ago have already rotated; the operating instincts that survived are workflow clarity, failure ownership, and user trust.',
        'End-of-year scorecards look very different from launch-day excitement — only workflows people open every single week actually moved the business.'
      ]
    },
    {
      id: 'coding', weight: 1.25,
      re: /\b(coding agent|staff eng|senior eng|pull request|code review|repo(?:sitor(?:y|ies))?|vibe cod\w*|cursor|claude code|codex|copilot|ide|refactor|codebase|compiler|typescript|python|git\b)\b/i,
      label: 'Code generation shifts review',
      shifts: [
        'When writing code gets near-instant, review discipline, architecture judgment, and automated test coverage become the real engineering bottleneck.',
        'AI coding tools boost throughput fastest on well-scoped changes with clear specs and tight tests — hand them a messy repo and they multiply subtle debt.',
        'The winning workflow is not blind autopilot; it is crisp task slicing, deterministic CI checks, and senior eyes on system boundaries.'
      ]
    },
    {
      id: 'pricing', weight: 1.25,
      re: /\b(pricing|per[- ]seat|seats?\b|usage[- ]based|outcome[- ]based|gross margin|unit economics|saas|renewal|churn|arr\b|acv\b|roi\b|payback|monetiz)\b/i,
      label: 'Pricing must match value',
      shifts: [
        'When one automated workflow does the work of five logins, per-seat pricing erodes your own upside — tie billing to completed work or measurable throughput.',
        'Healthy AI unit economics require pairing transparent usage caps with clear customer ROI so heavier adoption strengthens both retention and margin.',
        'Finance teams now scrutinize AI renewals against real hours saved; surface concrete outcome receipts inside the product instead of relying on novelty.'
      ]
    },
    {
      id: 'ux', weight: 1.2,
      re: /\b(ux\b|user experience|interface|design(?:er|ing)?|chat box|chatbot|friction|invisible|onboarding|blank page|inline|latency feels|streaming|canvas)\b/i,
      label: 'Design past the chat box',
      shifts: [
        'A blank text box pushes all the cognitive load onto the user — embed AI directly inside the decision surface with smart defaults and one-click edits.',
        'Great AI interfaces hide model complexity and surface confidence clearly: show what ran, highlight uncertain fields, and make correcting a mistake effortless.',
        'Users rarely want another conversation tab; they want the tedious twenty-minute step collapsed into a reviewable result inside the tool they already open.'
      ]
    },
    {
      id: 'trust', weight: 1.2,
      re: /\b(trust|human[- ]in[- ]the[- ]loop|undo|override|audit(?:abilit|able| trail)?|rollback|blast radius|irreversible|reliab(?:le|ility)|calibrat|accountab|sign[- ]off|approval gate)\b/i,
      label: 'Calibrate trust by blast radius',
      shifts: [
        'Put human approval gates only on irreversible actions — auto-draft the low-risk work and offer instant undo so speed and confidence grow together.',
        'One silent wrong action erases ten saved hours. Make every assumption inspectable, keep an audit trail, and let users override cleanly without starting over.',
        'Trust is earned through predictability, not perfection: show clear boundaries on what the system can handle and hand off cleanly when certainty drops.'
      ]
    },
    {
      id: 'prd', weight: 1.2,
      re: /\b(prd|prds|spec|specs|documenting everything|requirements doc|20-page|design doc)\b/i,
      label: 'Prototypes over heavy specs',
      shifts: [
        'Trade 20-page static specs for a clickable prototype and a 20-row pass/fail eval so stakeholders react to real behavior instead of abstract prose.',
        'A short problem memo paired with a working demo surfaces edge cases in one hour that a month of document comments will miss.',
        'For probabilistic products, the clearest spec you can write is twenty concrete inputs with explicit pass/fail grading rules.'
      ]
    },
    {
      id: 'factory', weight: 1.2,
      re: /\b(feature factory|implement the requirements|don['’]t ask why|ticket|backlog|output over outcome|story points|velocity)\b/i,
      label: 'Outcomes over raw output',
      shifts: [
        'Generating features is cheap now — PM value sits in choosing the right problem, owning failure modes, and proving repeat customer adoption.',
        'Shipping twice as many tickets with AI only accelerates waste unless every release is tied to a measurable workflow outcome.',
        'Measure your team by friction removed and weekly retention, not the length of the sprint changelog.'
      ]
    },
    {
      id: 'waterfall', weight: 1.15,
      re: /\b(waterfall|initial phase|upfront|locked plan|big bang|six[- ]month plan)\b/i,
      label: 'Tight loops over locked plans',
      shifts: [
        'Probabilistic models break rigid upfront plans — ship to a small opt-in cohort, inspect real outputs, and refine prompts and guards weekly.',
        'Big-bang launches hide edge cases until reputation is on the line; short learning cycles with real customer inputs compound much faster.',
        'Treat the first release as a controlled field study: capture failures, turn them into eval cases, and widen rollout only as quality climbs.'
      ]
    },
    {
      id: 'roadmap', weight: 1.15,
      re: /\b(gantt|roadmap|timeline|milestone|date[- ]driven|quarter|annual plan)\b/i,
      label: 'Outcome-led roadmaps',
      shifts: [
        'Commit to measurable workflow outcomes, latency budgets, and quality gates instead of rigid feature dates written before testing the model.',
        'When underlying capabilities shift every quarter, keep the customer problem fixed and leave the exact technical path flexible.',
        'Anchor quarterly reviews on pass-rate targets and repeat adoption rather than checking off boxes for features users ignore.'
      ]
    },
    {
      id: 'discovery', weight: 1.15,
      re: /\b(discovery|validate|customer interview|user research|problem framing|pain point|jobs to be done)\b/i,
      label: 'Validate before automating',
      shifts: [
        'Faster building only delivers the wrong product faster — validate the painful weekly workflow before automating a single step.',
        'Shadow five real users completing the task manually first; the weird workarounds they skip mentioning in surveys are where AI fails.',
        'Automating a broken process just produces messy outputs at higher speed. Simplify the step, then decide what the model should own.'
      ]
    },
    {
      id: 'eval', weight: 1.25,
      re: /\b(eval|evals|accuracy|hallucinat\w*|benchmark|regression|quality gate|test set|golden set|vibes|grading|rubric)\b/i,
      label: 'Evals beat shipping on vibes',
      shifts: [
        'Grade 20 to 30 real user prompts pass/fail before every release, and rerun them automatically whenever a prompt or model changes.',
        'Public benchmarks tell you what a model can do in a lab; a small spreadsheet of your own ugly customer edge cases tells you if it is safe to ship.',
        'Every production bug should become a permanent regression case so the exact same failure never slips past twice.'
      ]
    },
    {
      id: 'cost', weight: 1.25,
      re: /\b(token|tokens|cost|spend|bill|budget|cache|caching|cheap|small model|latency|p95|inference|rate limit|expensive)\b/i,
      label: 'Guard tokens in code',
      shifts: [
        'Split heavy reading from deep reasoning — route bulk intake to fast, low-cost models and enforce payload ceilings in code rather than polite prompt notes.',
        'Cache repeated system instructions, trim bloated history loops, and measure cost per completed task before assuming you need a smaller model.',
        'Rerun your pass/fail evals after every model downgrade so lower inference bills never quietly erode customer quality.'
      ]
    },
    {
      id: 'context', weight: 1.15,
      re: /\b(prompt|context|memory|rag\b|citation|source|trace|grounding|retrieval|chunk|hallucinat)\b/i,
      label: 'Context drives accuracy',
      shifts: [
        'Most apparent model errors are actually missing or noisy context — tighten retrieval, prune stale notes, and trace every key figure back to a source line.',
        'Give the model fewer, sharper facts rather than dumping an entire folder; clean input boundaries lift accuracy and cut latency at the same time.',
        'Inline citations let reviewers verify an answer in seconds instead of re-reading forty pages to decide whether to believe it.'
      ]
    },
    {
      id: 'career', weight: 1.2,
      re: /\b(resume|resumes|hiring|get hired|got hired|job (?:search|market|title|hunt|offer|interview|application)|career|careers|portfolio|interview(?:s|ing)?|callback|callbacks|promotion|layoff|layoffs|salary|recruiter|recruiters|cs degree|ai pm role)\b/i,
      label: 'Proof of work over titles',
      shifts: [
        'Hiring panels filter for visible proof — one live browser tool paired with a 20-row eval note travels farther than a buzzword-heavy resume.',
        'Translate prior ownership into AI-ready signals: scoping fuzzy problems, setting quality bars, pricing error risk, and driving real team adoption.',
        'In frontier PM loops, panels test how you reason through trade-offs between quality, speed, cost, and user trust under ambiguity.'
      ]
    },
    {
      id: 'learn', weight: 1.15,
      re: /\b(course|courses|learn|tutorial|bootcamp|docs|documentation|academy|guide|study|certificate|curriculum|free)\b/i,
      label: 'Build instead of binge-watching',
      shifts: [
        'Skip passive lecture queues — open one primary lab guide and ship a tiny working workflow against a real task this weekend.',
        'One afternoon debugging real inputs teaches more about context, latency, and failure modes than ten hours of polished explainer slides.',
        'Keep a short build log of what you shipped and what broke; that record doubles as both your study notes and your portfolio.'
      ]
    },
    {
      id: 'org', weight: 1.05,
      re: /\b(leader|exec|strategy|org\b|culture|adopt|adoption|resist|stakeholder|alignment|direction|rollout|multiplayer|single[- ]player)\b/i,
      label: 'Turn solo tricks into team habits',
      shifts: [
        'Real adoption starts when one team saves hours on a weekly task they dread — never from a top-down manifesto slide.',
        'Package a power user\'s private prompt into a shared workflow with fixed inputs, a clean output template, and clear ownership.',
        'Celebrate reduced rework and faster turnaround, not raw tool sign-ups; login counts tell you nothing about durable behavior change.'
      ]
    },
    {
      id: 'prototype', weight: 0.95,
      re: /\b(prototype|demo|demos|ship|mvp|experiment|hackathon|weekend)\b/i,
      label: 'Close the demo-to-prod gap',
      shifts: [
        'Impressive demos take an afternoon; dependable products need clear guardrails, fast feedback loops, and repeat weekly usage.',
        'The hardest ten percent of any AI feature is handling weird inputs, partial failures, and graceful fallbacks when confidence is low.',
        'Judge a prototype by whether someone returns to use it unprompted on day fourteen, not by the applause on day one.'
      ]
    },
    {
      id: 'agent', weight: 0.9,
      re: /\b(agent|agents|agentic|workflow|workflows|automate|automation|tool call|mcp\b|pipeline|autonom\w*)\b/i,
      label: 'Scope autonomy narrowly',
      shifts: [
        'Start agents on narrow, repeatable steps with clear inputs and replayable logs before granting them open-ended multi-step authority.',
        'Log every tool call, input, and decision so failures can be reproduced and fixed systematically instead of guessed at.',
        'Reliable workflows keep deterministic code in charge of rules and permissions, using the model only where judgment actually adds value.'
      ]
    }
  ];

  function extractConcepts(ex, max = 6) {
    if (!ex) return [];
    const hookTxt = String(ex.hook || '');
    const bodyTxt = `${(ex.points || []).join(' ')} ${ex.text || ''}`;
    const scored = [];
    for (const lens of POINT_LENSES) {
      const re = new RegExp(lens.re.source, 'gi');
      const hHits = (hookTxt.match(re) || []).length;
      const bHits = (bodyTxt.match(re) || []).length;
      if (hHits === 0 && bHits === 0) continue;
      const score = (hHits * 2.5 + Math.min(bHits, 6)) * (lens.weight || 1);
      scored.push({ lens, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, max).map(x => x.lens);
  }

  const FALLBACK_ITEMS = {
    pm: [
      { title: 'Eval before spec', detail: 'Write a 20-row pass/fail check before drafting the spec so quality is concrete from day one.' },
      { title: 'Prototype with real users', detail: 'Put a clickable version in front of customers before locking engineering time into a quarter-long roadmap.' },
      { title: 'Track repeat weekly usage', detail: 'Measure sustained adoption and hours saved rather than counting how many AI features shipped.' },
      { title: 'Gate irreversible calls', detail: 'Place human review only on high-stakes steps so speed and user confidence scale together.' },
      { title: 'Own the product trade-off', detail: 'Speed, cost, and error tolerance are explicit product decisions — never leave them buried in defaults.' }
    ],
    agents: [
      { title: 'Trace every tool call', detail: 'Record inputs, actions, and outputs so every failure can be replayed and fixed instead of guessed at.' },
      { title: 'Gate high-stakes actions', detail: 'Require human approval before writes or external sends while letting low-risk drafting run automatically.' },
      { title: 'Standardize team inputs', detail: 'Wrap a working flow in fixed inputs and a predictable output format so anyone on the team can trust it.' },
      { title: 'Test before scaling out', detail: 'Run a 20-case pass/fail check before moving an agent from one champion to the full org.' },
      { title: 'Route work by difficulty', detail: 'Use fast reader models for intake and reserve stronger models strictly for final judgment.' }
    ],
    cost: [
      { title: 'Separate read from reason', detail: 'Measure intake tokens apart from synthesis tokens before editing a single line of the prompt.' },
      { title: 'Cap payload sizes in code', detail: 'Block oversized file reads and trim retry loops programmatically instead of asking the model politely.' },
      { title: 'Set per-task budgets', detail: 'Define clear latency and spend ceilings so rising adoption improves margin instead of eroding it.' },
      { title: 'Tier your model routing', detail: 'Send extraction and classification to smaller models and keep frontier models for complex synthesis.' },
      { title: 'Guard every downgrade', detail: 'Rerun pass/fail evals after swapping to a cheaper model so savings never quietly break quality.' }
    ],
    evals: [
      { title: 'Start with 20 real cases', detail: 'Pull twenty messy examples from actual users and score each pass/fail before tuning prompts.' },
      { title: 'Run checks on every PR', detail: 'Automate regression tests inside the release loop instead of running manual audits once a quarter.' },
      { title: 'Capture every field failure', detail: 'Turn each real user bug into a permanent test row so fixed errors stay fixed.' },
      { title: 'Grade behavior, not prose', detail: 'Check accuracy, formatting, and tool-call safety rather than whether the reply sounds polished.' },
      { title: 'Pair metrics with review', detail: 'Automated judges catch drift fast, while weekly human inspection spots subtle blind spots.' }
    ],
    career: [
      { title: 'Link one shipped build', detail: 'Pair resume claims with a live tool that proves you can frame a problem and deliver a working workflow.' },
      { title: 'Reframe prior ownership', detail: 'Show how past scoping, quality bars, and rollout wins translate directly to AI product judgment.' },
      { title: 'Attach a plain eval sheet', detail: 'Include a short 20-row pass/fail rubric beside your project so hiring managers see rigor fast.' },
      { title: 'Practice explicit trade-offs', detail: 'Rehearse explaining blast radius, cost ceilings, and latency calls out loud — that is what loops test.' },
      { title: 'Ship for real feedback', detail: 'Put a small workflow in front of five real users instead of collecting another passive certificate.' }
    ],
    learning: [
      { title: 'Start with primary docs', detail: 'Read official guides from the teams shipping the models before buying a repackaged overview.' },
      { title: 'Ship one weekend flow', detail: 'Build against one real recurring task so you hit actual context, latency, and edge-case lessons.' },
      { title: 'Debug your own outputs', detail: 'Grading twenty runs of your own mini-tool teaches faster than watching five hours of tutorials.' },
      { title: 'Keep a crisp build log', detail: 'Write three lines after each experiment: what you tried, what broke, and what changed next.' },
      { title: 'Focus on durable habits', detail: 'Frameworks rotate quickly; problem framing, evals, and grounding carry across every stack.' }
    ],
    launch: [
      { title: 'Test on your own data', detail: 'Run any new release against your internal pass/fail suite before trusting a launch-day chart.' },
      { title: 'Check latency and spend', detail: 'Measure real-world response time and cost per task alongside accuracy before switching traffic.' },
      { title: 'Keep routing swappable', detail: 'Abstract model calls behind a clean interface so upgrades take hours instead of a rewrite.' },
      { title: 'Move one workflow first', detail: 'Migrate a single bounded task, observe it for a week, and expand only after results hold up.' },
      { title: 'Fix workflows before models', detail: 'Often a cleaner input or sharper guardrail beats jumping to the newest checkpoint.' }
    ],
    writing: [
      { title: 'Lead with earned tension', detail: 'Open on a real decision or concrete mistake readers recognize immediately, not a warm-up line.' },
      { title: 'Write in your own words', detail: 'Keep only the core takeaway from your research and rebuild every sentence from your own experience.' },
      { title: 'Cut predictable phrasing', detail: 'If a reader can finish a sentence before reading it, trim it or replace it with a sharper example.' },
      { title: 'Favor airy mobile beats', detail: 'Break dense paragraphs into crisp one- and two-line thoughts so readers stay to the closing line.' },
      { title: 'End with one real question', detail: 'Close with a crisp synthesis and a specific question that invites peers to share how they operate.' }
    ],
    general: [
      { title: 'Pick one weekly bottleneck', detail: 'Start with a single repeatable task your team dreads instead of a broad strategy deck.' },
      { title: 'Define pass/fail quality', detail: 'Turn vague quality debates into a 20-row grading table tested against real customer inputs.' },
      { title: 'Trace outputs to sources', detail: 'Link key claims back to primary source lines so reviewers can verify accuracy in seconds.' },
      { title: 'Protect high-stakes steps', detail: 'Put a human approval gate on irreversible actions and automate the routine prep work around it.' },
      { title: 'Measure repeat adoption', detail: 'Track weekly return usage and hours saved so real impact stays visible well past the first demo.' }
    ]
  };
  const FALLBACK_SHIFTS = Object.fromEntries(Object.entries(FALLBACK_ITEMS).map(([k, arr]) => [k, arr.map(x => `AI-era move: ${lower1(x.detail)}`)]));

  function angleStartersFor(ex, item) {
    const g = classifyGoal(item || {});
    const th = (ex && ex.theme) ? ex.theme.id : 'general';
    const reachByTheme = {
      pm: 'Speed is no longer the bottleneck in AI product work — deciding what is worth building, how to grade outputs with evals, and driving real adoption is.',
      agents: 'Most AI workflows stall between a slick solo demo and a system a whole team trusts every week.',
      cost: 'Most runaway AI bills are not a model problem — they are unguarded file reads and bloated context loops.',
      evals: 'Zero percent error does not exist for generative models — great AI teams design grounding UX and pass/fail evals around the blast radius.',
      career: 'Titles are staying the same while the interview bar quietly shifted to working prototypes, plain-English evals, and model trade-offs.',
      learning: 'Watching AI lectures feels productive; shipping one small working workflow with a pass/fail eval teaches ten times faster.'
    };
    return [
      { id: 'reach', label: '🎯 100K Reach take', text: reachByTheme[th] || 'Shipping an AI demo takes an afternoon — turning it into a traced workflow people trust every week is the real product craft.' },
      { id: 'smb', label: '🏢 SMB Consulting angle', text: 'I see this in growing businesses every week: two sharp operators save hours with private prompts while the rest of the team stalls until it becomes a shared workflow with human QA.' },
      { id: 'career', label: '🧭 AI Career angle', text: 'This is exactly what separates callbacks from silence in AI PM interviews right now: panels look for shipped prototypes, clear evals, and sharp problem framing over buzzwords.' }
    ].sort((a, b) => (g.track.includes('SMB') && a.id === 'smb' ? -1 : g.track.includes('Career') && a.id === 'career' ? -1 : 0));
  }
  function enrichPoint(rawPoint, idx, themeId, isAntiPattern, usedLenses, seed = 0) {
    const cleanP = clean(stripEnd(rawPoint));
    const used = usedLenses || new Set();
    let bestLens = null;
    let bestWeight = -1;
    for (const lens of POINT_LENSES) {
      if (used.has(lens.id)) continue;
      const hits = (cleanP.match(new RegExp(lens.re.source, 'gi')) || []).length;
      if (hits > 0) {
        const w = hits * (lens.weight || 1);
        if (w > bestWeight) { bestWeight = w; bestLens = lens; }
      }
    }
    if (bestLens) {
      used.add(bestLens.id);
      return {
        title: bestLens.label,
        detail: pickBy(bestLens.shifts, seed, idx)
      };
    }
    const primaryPool = FALLBACK_ITEMS[themeId] || FALLBACK_ITEMS.general;
    const combined = primaryPool.concat(FALLBACK_ITEMS.general);
    const start = Math.abs(Math.floor(seed + idx)) % primaryPool.length;
    for (let step = 0; step < combined.length; step++) {
      const cand = combined[(start + step) % combined.length];
      const key = 'fb:' + cand.title;
      if (!used.has(key)) {
        used.add(key);
        return { title: cand.title, detail: cand.detail };
      }
    }
    const fb = pickBy(FALLBACK_ITEMS.general, seed, idx);
    return { title: fb.title, detail: fb.detail };
  }
  // ------------------------------------------------------------------ originality, structure & AI Product Leader lens
  const AI_LEADER_PROMPT_BLOCK = `AI PRODUCT LEADER OPERATING LENS (THINK & WRITE LIKE A PEER, NEVER A SUMMARIZER):
- Frame from first principles: name the underlying system constraint (not just the tool headline).
- Expose the Demo -> Production gap: what shines for 10 users vs. breaks at 10,000 (evals, latency, drift, reliability, fallback UX).
- Name concrete product trade-offs: cost/latency ceilings, model routing, error blast radius, and where the human approval gate belongs.
- Ground in org & adoption reality: why prototypes stall as solo tricks until workflow integration, trust calibration, and incentives align.
- Reflect the real AI PM bar: working prototypes, plain-English pass/fail evals, failure-mode ownership, and crisp product judgment over buzzwords.
- Sound like an executive peer who builds and ships AI products — NEVER write deferential commentary like "X made a great point", "As X noted", "I loved X's post", or "Here is what X argues" unless explicitly instructed to credit a primary research source.`;

  function assessOriginality(item) {
    const raw = `${(item && item.hook) || ''}\n${(item && item.topic) || ''}\n${(item && item.text) || ''}`;
    const isCuration = /\b(free (?:ai )?courses?|before you spend \$\d|best ai tools|\d+\s+(?:free |best |top )?(?:resources|tools|courses|prompts|books|things|ways|lessons)|here(?:'s| is) (?:a |the )?(?:list|summary|cheat sheet|guide) of|steal (?:these|this))\b/i.test(raw);
    const isPrimary = !isCuration && /\b(we(?:'ve| have)? (?:just |officially )?(?:open[- ]sourced|released|launched|published|built|measured|analyzed|surveyed|interviewed|tested|benchmarked|shipped)|we(?:'re| are) (?:now |excited to |proud to |happy to |officially )?(?:open[- ]sourcing|releasing|launching|publishing|introducing|shipping|open[- ]source|release|launch|publish|introduce|ship)|our (?:new )?(?:study|report|survey|benchmark|paper|dataset|research|open[- ]source|team measured|engineering team)|i (?:just )?(?:wrote|published) (?:a |my )?(?:book|paper)|we (?:studied|analyzed|reviewed|talked to|interviewed)\s+\d+|arxiv\.org|github\.com\/)/i.test(raw);
    const isThirdPartyNews = /\b(openai|anthropic|google|deepmind|meta|microsoft|spotify|nvidia|apple|amazon|deepseek|perplexity|cursor|stripe)\s+(?:just |released|launched|cut|announced|published|shared|reported|open[- ]sourced)/i.test(raw);
    if (isPrimary) {
      return {
        level: 'primary',
        defaultCredit: 'credit',
        badge: 'Primary work / release',
        reason: 'Looks like first-party research, data, or a release — credit recommended.'
      };
    }
    if (isThirdPartyNews && !isCuration) {
      return {
        level: 'news',
        defaultCredit: 'none',
        badge: 'Public news (not original to poster)',
        reason: 'Covers a public company/launch — own the take; only cite a primary source if you quote a specific stat.'
      };
    }
    return {
      level: 'commentary',
      defaultCredit: 'none',
      badge: 'General commentary / curation',
      reason: 'Not original IP to the poster — write as your own original AI Product Leader POV with no credit line.'
    };
  }

  function extractStructureBlueprint(ex, item) {
    const raw = String((item && item.text) || (ex && ex.text) || '').trim();
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
    const paras = raw.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
    const hookLines = (ex && ex.hookLines && ex.hookLines.length) ? ex.hookLines : lines.slice(0, 2);
    const hookChars = hookLines.slice(0, 2).join('\n').length;
    const numCount = (raw.match(/^\d+[.)]\s/gm) || []).length;
    const bulCount = (raw.match(/^[•▪\-→↳]\s/gm) || []).length;
    const hasContrast = /\b(vs\.?|instead of|old|new|most teams|best teams|not .+, (?:it'?s|but))\b/i.test(raw);
    const topTech = (ex && ex.detection && ex.detection.top && !ex.detection.announcement) ? TECHNIQUES[ex.detection.top.id] : null;
    const shape = numCount >= 3 ? `numbered_list (${numCount} items)` : bulCount >= 3 ? `bullet_list (${bulCount} items)` : hasContrast ? 'contrast_thesis' : (ex && ex.structure === 'story') ? 'story_arc' : 'short_punchy_prose';
    const wordCount = raw.split(/\s+/).filter(Boolean).length;
    const avgLineLen = lines.length ? Math.round(lines.reduce((s, l) => s + l.length, 0) / lines.length) : 65;
    const summary = [
      `Hook pattern: ${topTech ? `${topTech.name} — ${topTech.what}` : 'Sharp 2-line tension'} (${Math.min(2, hookLines.length)} lines, ~${hookChars} chars).`,
      `Body shape: ${shape} · ${paras.length || lines.length} blocks · ~${avgLineLen} chars/line · target ~${Math.max(150, Math.min(290, wordCount || 190))} words.`,
      `Pacing: ${avgLineLen <= 75 ? 'airy 1-line punchy beats with white space' : 'crisp 1-2 sentence mobile blocks'}${hasContrast ? ' with clear old-vs-new contrast' : ''}.`,
      `Ending: 2-line memorable synthesis + 1 sharp question (no emoji footer wall, no link in body).`
    ].join('\n');
    return { shape, numCount, bulCount, hasContrast, hookChars, wordCount, avgLineLen, topTech: topTech ? topTech.name : '', summary };
  }

  function applyVoiceCadence(text, dna) {
    if (!dna || !dna.sampleCount) return text;
    let out = String(text || '');
    if (dna.arrowPct < 15 && dna.emDashPct >= 40) {
      out = out.replace(/^(\d+\..+)\n↳\s+/gm, '$1 — ');
    }
    if (dna.emojiPerPost < 0.3) {
      out = out.replace(/[🚀🔥💡✨🎯📌📖🧭🏢👇👉]+/gu, '').replace(/^[ \t]+/gm, '');
    }
    return out.replace(/\n{3,}/g, '\n\n').trim();
  }

  function pickBy(arr, seed, offset = 0) {
    if (!arr || !arr.length) return '';
    return arr[Math.abs(Math.floor(seed + offset)) % arr.length];
  }

  function leaderOpenersFor(thId, concepts, isAntiPattern, seed = 0) {
    const mirror = {
      security: [
        'Fast AI adoption just handed every engineering org a massive security bill — and most teams are only opening the envelope now.',
        'When code and workflows ship ten times faster, unreviewed vulnerability debt multiplies at the exact same rate.',
        'The quietest bottleneck in AI products this year was not model quality. It was locking down permissions, tool scopes, and exposed attack surfaces.'
      ],
      harness: [
        'Frontier models are already smart enough to surprise senior engineers. Without a solid harness around them, they still fail on basic tasks.',
        'Raw model capability keeps climbing while real-world reliability lags behind — because the harness, not the checkpoint, does the heavy lifting.',
        'Handing a strong model a messy workflow produces confident mistakes. Wrap that same model in tight scaffolding and everything changes.'
      ],
      reflection: [
        'Looking back on a full year of shipping AI products, the biggest surprises were never the benchmark announcements — they were the habits that broke in production.',
        'After watching teams ship, stall, and rebuild AI workflows all year, a handful of hard operational lessons stand out clearly.',
        'The year started with debates over which model would win. It ended with teams realizing discipline around workflows and evals decides everything.'
      ],
      pm: [
        isAntiPattern ? 'AI did not eliminate the product mindset — it stripped away the slow cycles that used to hide weak product habits.' : 'Shipping AI products demands tighter product judgment than deterministic software ever did.',
        'When generating output gets nearly free, the scarce skill on a product team is deciding what never deserves to be built.',
        'Faster execution exposes fuzzy thinking almost immediately. The strongest PMs now spend less time writing specs and more time defining pass/fail quality.',
        'AI compressed the time from idea to clickable prototype into hours — which makes problem framing and customer adoption the real differentiators.'
      ],
      agents: [
        'An agent that succeeds once on a clean prompt is a party trick. An agent a team depends on every Monday morning is a product.',
        'Teams keep adding more tools to their agents when the real failure is missing boundaries, unclear state, and zero replayability.',
        'The gap between an autonomous agent pitch and a dependable daily workflow almost always comes down to how it handles edge cases.',
        'Every agent team eventually learns the same lesson: users will forgive a slower flow long before they forgive a silent wrong action.'
      ],
      cost: [
        'When an AI bill spikes unexpectedly, instinct says swap to a cheaper model. Usually the leak sits inside the workflow feeding it.',
        'Inference spend rarely blows up because of final answers. It blows up because unguarded loops keep re-reading massive files.',
        'Healthy AI margins come from architecture, not wishful thinking: route routine reading cheaply and guard every retry in code.'
      ],
      evals: [
        'Shipping an AI change without an eval suite feels fast for about a week — right until a silent regression breaks a workflow users rely on.',
        'Prompt tweaks without pass/fail test cases are guesswork dressed up as iteration.',
        'Every serious AI team reaches the same turning point: replacing "looks good to me" with twenty concrete inputs graded pass or fail.'
      ],
      career: [
        'The job title still reads Product Manager, yet the interview bar quietly shifted to working prototypes, plain-English evals, and real trade-offs.',
        'Hiring panels have gotten much better at spotting candidates who talk about AI versus operators who have actually shipped with it.',
        'A polished resume used to carry PM candidates to the final round. Today, one working weekend tool with clear failure analysis travels much farther.'
      ],
      learning: [
        'The strongest AI education right now is not locked inside a pricey bootcamp. It sits inside primary documentation and small shipped builds.',
        'Watching ten hours of AI explainers feels productive. Shipping one messy workflow against real files teaches you far more in an afternoon.',
        'Most people collect AI tutorials when they actually need one concrete problem, a strict rubric, and twenty real test cases.'
      ],
      launch: [
        'Every week brings another loud model release. Only a tiny fraction actually change what succeeds or breaks inside your product.',
        'Benchmark leaderboards move fast; the messy workflow constraints inside customer organizations move slowly.',
        'The sharpest product teams treat a new model launch as an input to their own eval suite — never as a reason to rewrite the roadmap.'
      ],
      writing: [
        'AI made fluent prose nearly free. That immediately raised the value of a point of view you actually tested yourself.',
        'The easier it gets to produce ten clean paragraphs, the faster readers abandon writing that says nothing surprising.',
        'Clear writing is still a proxy for clear product thinking — especially when anyone can ask a model to pad a weak memo.'
      ],
      general: [
        'Moving from an exciting AI experiment to a dependable product is less about clever prompts and more about boring operational rigor.',
        'Every team can show an impressive AI demo in a meeting. Very few have wired one into a weekly workflow people refuse to give up.',
        'The loudest debates in AI are about model weights. The real wins are happening in workflow design, verification, and user trust.'
      ]
    };
    const contrarian = {
      security: [
        'Unpopular view: slowing down for a security pause after a year of AI-assisted shipping is not bureaucracy — it is the price of staying trustworthy.',
        'Hot take: shipping agentic workflows without strict permission boundaries is technical debt you pay back in public.'
      ],
      harness: [
        'Stop waiting for the next model release to rescue a shaky workflow. Ninety percent of the time, the missing piece is the harness around the model you already have.',
        'Hot take: a strong engineer with a disciplined harness beats a bigger model bolted onto a sloppy prompt every single week.'
      ],
      reflection: [
        'Everyone writes tidy year-end AI predictions. The far more useful exercise is naming the assumptions that quietly fell apart in production.',
        'Hot take: the biggest AI story of the year was not intelligence — it was how few teams knew how to operationalize what already existed.'
      ],
      pm: [
        'Unpopular product take: AI does not lower the bar for PMs — it makes passive ticket-taking obsolete twice as fast.',
        'Hot take: teams that still write twenty-page specs before testing a working prototype are optimizing for the wrong era.',
        'Unpopular view: speeding up delivery with AI is useless if nobody changed how the team validates which problem matters.'
      ],
      agents: [
        'Unpopular take: full autonomy is rarely the first feature users want. Predictability, visibility, and an easy undo button are.',
        'Hot take: most teams calling their product an "agent" would get double the retention from a tight, predictable 3-step workflow.',
        'Stop optimizing for an agent that looks clever in a demo. Optimize for one an operator can audit in thirty seconds.'
      ],
      cost: [
        'Stop cutting intelligence to shrink your inference bill. Cut bloated context and unguarded file reads first.',
        'Hot take: a cheaper model wrapped in a sloppy loop still costs more than a sharp model running a disciplined workflow.'
      ],
      evals: [
        'Chasing zero hallucinations is a trap. Strong AI product leaders design around the exact blast radius of the small slice that will still be wrong.',
        'Hot take: if your team cannot replay a failure from last week in two minutes, you do not have an AI product yet — you have a prototype.'
      ],
      career: [
        'Hot take: another AI certificate will not separate you in a hiring loop. One working browser prototype with a 20-row eval sheet will.',
        'Unpopular view: you do not need a computer science degree to break into AI product roles — you need visible proof of judgment and execution.'
      ],
      learning: [
        'Passive learning is the easiest way to feel busy while falling behind. Ten hours of videos cannot beat one workflow tested on real inputs.',
        'Hot take: bookmarking one hundred AI prompts is procrastination dressed up as upskilling.'
      ],
      launch: [
        'Switching models every time a leaderboard shifts is not strategy — it is thrash. Your real edge is your eval set and adoption loop.',
        'Hot take: most teams would gain more this quarter by fixing five broken edge cases than by migrating to the newest model.'
      ],
      writing: [
        'If a reader can finish your next sentence before reading it, AI could have written the whole post — and nobody will save it.',
        'Hot take: polished generic prose is now the fastest way to signal you have nothing original to say.'
      ],
      general: [
        'Unpopular take: most AI initiatives do not fail because the model is weak. They fail because nobody redesigned the workflow around it.',
        'Hot take: shipping faster only widens the gap between teams with crisp judgment and teams shipping noise.'
      ]
    };
    const topConcept = (concepts || [])[0];
    const key = (topConcept && mirror[topConcept.id]) ? topConcept.id : (mirror[thId] ? thId : 'general');
    return {
      mirror: pickBy(mirror[key], seed, 0),
      contrarian: pickBy(contrarian[key] || contrarian.general, seed, 3)
    };
  }

  function buildBody({ format, ex, angle, proof, creator, creditMode = 'none', variant = 'mirror', dna = null, goal = null, seed = 0 }) {
    const th = ex.theme;
    const name = creator || 'the author';
    const allowCredit = creditMode === 'credit' && Boolean(creator);
    const angleText = angle ? endDot(clean(angle)) : '';
    const proofText = proof ? endDot(clean(proof)) : '';
    const pts = (ex.points.length ? ex.points : [ex.idea]).filter(Boolean).map(p => endDot(p));
    const bullets = pts.length ? pts : [th.gap];
    const credit = allowCredit ? `Credit to ${name} for the primary work. Link in the first comment.` : '';
    const isAntiPattern = /\b(prd|feature factory|waterfall|gantt|no discovery|mistake|fail|avoid|stop|don['’]t|trap|red flag|project|wrong|broken|vuln|hangover|dumb)\b/i.test(`${ex.hook} ${pts.join(' ')}`);
    const concepts = extractConcepts(ex, 6);
    const usedLenses = new Set();
    const enriched = bullets.slice(0, 5).map((p, i) => enrichPoint(p, i, th.id, isAntiPattern, usedLenses, seed + (variant === 'contrarian' ? 5 : variant === 'playbook' ? 11 : 0)));
    // Fill remaining unique detected concepts if the post was prose or had repeated bullets
    for (const c of concepts) {
      if (enriched.length >= 4) break;
      if (!usedLenses.has(c.id)) {
        usedLenses.add(c.id);
        enriched.push({ title: c.label, detail: pickBy(c.shifts, seed, enriched.length + 2) });
      }
    }
    const openers = leaderOpenersFor(th.id, concepts, isAntiPattern, seed);
    const track = (goal && goal.track) || '';
    const subPrefix = (dna && dna.arrowPct >= 20) ? '→' : '↳';

    let parts;
    if (variant === 'contrarian') {
      const debateBullets = enriched.slice(0, 4).map(it => `• ${it.title} — ${it.detail.replace(/^AI-era move:\s*/i, '')}`);
      const lensPool = isAntiPattern
        ? [
            'When AI speeds up execution, outdated product habits do not vanish — they just ship the wrong outcome faster.',
            'Speed only amplifies whatever operating discipline a team already has. Without clear quality gates, it multiplies rework.'
          ]
        : [
            'The headline always goes to the model. The durable advantage goes to the team that owns the evals, latency ceiling, and human review gate.',
            'Capability is increasingly rented. Reliability, workflow fit, and user trust still have to be earned inside the product.'
          ];
      const debateCues = [
        'Here is what actually separates durable execution from noise:',
        'Four shifts I keep seeing on teams that make this work:',
        'Look underneath the hype and the real constraints are clear:'
      ];
      const debateQ = /SMB/i.test(track)
        ? 'For founders and operators: is your bigger blocker picking the right AI workflow, or getting your team to trust and run it every week?'
        : /Career/i.test(track)
          ? 'Which signal carries more weight when you evaluate an AI PM today — a live shipped prototype, or a crisp pass/fail eval rubric?'
          : pickBy([
              'Where are you seeing the biggest gap right now: capability of the model, or discipline of the workflow around it?',
              'Which of these four shifts is proving hardest inside your own org this quarter?',
              'Are teams around you still optimizing demos, or tightening the rails for production?'
            ], seed, 1);
      parts = [
        openers.contrarian,
        angleText || pickBy(lensPool, seed, 2),
        `${pickBy(debateCues, seed, 4)}\n${debateBullets.join('\n')}`,
        proofText,
        `${th.couplet[0]}\n${th.couplet[1]}`,
        credit,
        debateQ
      ];
    } else if (variant === 'playbook') {
      const goalLead = /SMB/i.test(track)
        ? pickBy([
            'In growing teams, AI wins rarely start with a six-month strategy deck. They start with one repeatable weekly bottleneck and a shared workflow everyone trusts.',
            'Smaller teams beat larger competitors by picking one painful recurring task and turning it into a dependable, source-traced habit.'
          ], seed, 0)
        : /Career/i.test(track)
          ? pickBy([
              'If you want to stand out in AI product roles right now, trade abstract buzzwords for concrete proof of judgment you can walk through in five minutes.',
              'The fastest way to signal readiness for an AI PM loop is showing how you frame a problem, test failures, and decide what is safe to ship.'
            ], seed, 0)
          : pickBy([
              'To move an AI initiative from an interesting experiment into something that holds up under real traffic, run this exact sequence first.',
              'A practical operating sequence I use whenever a team wants an AI workflow to survive past week one:'
            ], seed, 0);
      const cue = /SMB/i.test(track)
        ? 'The 4-step field playbook (save before your next team rollout):'
        : /Career/i.test(track)
          ? 'The 4-step proof-of-work checklist (save before your next AI PM loop):'
          : 'Four concrete moves to put in place first:';
      const pbItems = enriched.slice(0, 4).map((it, i) => `${i + 1}. ${it.title}\n${subPrefix} ${it.detail.replace(/^AI-era move:\s*/i, '')}`);
      const pbClose = /SMB/i.test(track)
        ? 'Which manual weekly workflow are you trying to turn into a shared AI habit right now?'
        : /Career/i.test(track)
          ? 'Which of these four proof-of-work steps feels hardest to demonstrate in an interview loop?'
          : 'Which of these four steps gets skipped most often on your team?';
      parts = [
        angleText || goalLead,
        allowCredit ? `Building on the primary release shared by ${name}, here is how I translate this into weekly execution.` : 'One reliable workflow used every week beats ten impressive demos left in a folder.',
        `${cue}\n\n${pbItems.join('\n\n')}`,
        proofText,
        `Two habits to lock in this week:\n• ${th.actions[0]}\n• ${th.actions[1]}`,
        credit,
        pbClose
      ];
    } else {
      const bridgePool = isAntiPattern
        ? [
            'When building speeds up, the constraint shifts from writing code to picking the right problem, grading quality, and earning user trust.',
            'Faster output does not rescue unclear priorities. It puts an even brighter spotlight on judgment, evals, and accountability.'
          ]
        : [
            'Models move quickly, yet lasting products still depend on tight workflows, plain-English evals, and explicit human ownership.',
            'The teams compounding fastest right now are not chasing every new release — they are hardening the loop between inputs, verification, and adoption.'
          ];
      const lead = allowCredit
        ? `${name} just published primary work worth studying closely. Here are the operational takeaways through a product-leadership lens.`
        : openers.mirror;
      const closer = `${th.couplet[0]}\n${th.couplet[1]}`;
      if (format === 'thesis') {
        const thesisBullets = enriched.slice(0, 3).map(it => `• ${it.title} — ${it.detail.replace(/^AI-era move:\s*/i, '')}`);
        parts = [lead, angleText || pickBy(bridgePool, seed, 1), `What changes in practice:\n${thesisBullets.join('\n')}`, proofText, closer, credit, th.question];
      } else if (format === 'runbook') {
        const steps = enriched.map((it, i) => `${i + 1}. ${it.title}\n${subPrefix} ${it.detail.replace(/^AI-era move:\s*/i, '')}`);
        parts = [lead, angleText || pickBy(bridgePool, seed, 1), `Run through this before your next release:\n\n${steps.join('\n\n')}`, proofText, closer, credit, th.question];
      } else if (format === 'story') {
        const storyBullets = enriched.slice(0, 3).map(it => `• ${it.title} — ${it.detail.replace(/^AI-era move:\s*/i, '')}`);
        parts = [angleText || lead, pickBy(bridgePool, seed, 1), ex.personal ? '' : storyBullets.join('\n'), proofText, closer, credit, th.question];
      } else {
        const items = enriched.map((it, i) => `${i + 1}. ${it.title}\n${subPrefix} ${it.detail.replace(/^AI-era move:\s*/i, '')}`);
        const cue = isAntiPattern
          ? 'The habits worth replacing right now:'
          : 'What actually holds up once real users rely on it:';
        parts = [lead, angleText || pickBy(bridgePool, seed, 1), `${cue}\n\n${items.join('\n\n')}`, proofText, closer, credit, th.question];
      }
    }
    return applyVoiceCadence(scrub(parts.filter(Boolean).join('\n\n')), dna);
  }

  function buildAlternativeDrafts({ ex, item, format, angle, proof, creditMode = 'none', techIds, dna = null, goal = null, seed = null }) {
    const creator = (item && item.creator) || '';
    const url = (item && item.url) || '';
    const g = goal || classifyGoal(item || {});
    const baseSeed = seed != null ? seed : postSeedFor(item, ex);
    const takenL1 = new Set();
    const takenL2 = new Set();
    const recordTaken = arr => (arr || []).forEach(h => {
      const ls = String(h && h.text || '').split('\n');
      if (ls[0]) takenL1.add(ls[0].trim().toLowerCase());
      if (ls[1]) takenL2.add(ls[1].trim().toLowerCase());
    });
    const mirrorHooks = generateHooks({ techniques: techIds, ex, angle, proof, creator, creditMode, seed: baseSeed, variant: 'mirror', excludeL1: takenL1, excludeL2: takenL2 });
    recordTaken(mirrorHooks);
    const contrarianOrder = ['contrarian_reveal', 'shift_observation', 'stakes_first', 'scale_vs_gap', 'specific_surprise', 'news_take'];
    const contrarianHooks = generateHooks({ techniques: contrarianOrder, ex, angle, proof, creator, creditMode, seed: baseSeed + 17, variant: 'contrarian', excludeL1: takenL1, excludeL2: takenL2 });
    recordTaken(contrarianHooks);
    const playbookOrder = ['stakes_first', 'specific_surprise', 'scale_vs_gap', 'shift_observation', 'contrarian_reveal', 'news_take'];
    const playbookHooks = generateHooks({ techniques: playbookOrder, ex, angle, proof, creator, creditMode, seed: baseSeed + 37, variant: 'playbook', excludeL1: takenL1, excludeL2: takenL2 });
    const comment = buildComment({ creator, url, goal: g, creditMode });
    const h1 = mirrorHooks.length ? mirrorHooks : generateHooks({ techniques: ORDER, ex, angle, proof, creator, creditMode, seed: baseSeed });
    const h2 = contrarianHooks.length ? contrarianHooks : h1;
    const h3 = playbookHooks.length ? playbookHooks : h1;
    return [
      {
        id: 'mirror',
        label: '🎯 Outlier Mirror',
        tagline: 'Closest structure & hook match',
        format,
        hooks: h1,
        selectedHook: 0,
        body: buildBody({ format, ex, angle, proof, creator, creditMode, variant: 'mirror', dna, goal: g, seed: baseSeed }),
        comment
      },
      {
        id: 'contrarian',
        label: '🔥 Contrarian Take',
        tagline: 'Sharp debate · comments',
        format: 'thesis',
        hooks: h2,
        selectedHook: 0,
        body: buildBody({ format: 'thesis', ex, angle, proof, creator, creditMode, variant: 'contrarian', dna, goal: g, seed: baseSeed + 17 }),
        comment
      },
      {
        id: 'playbook',
        label: '📌 Field Playbook',
        tagline: `Saveable angle (${g.track || '1M Reach'})`,
        format: 'runbook',
        hooks: h3,
        selectedHook: 0,
        body: buildBody({ format: 'runbook', ex, angle, proof, creator, creditMode, variant: 'playbook', dna, goal: g, seed: baseSeed + 37 }),
        comment
      }
    ];
  }

  function buildComment({ creator, url, goal, creditMode = 'none' }) {
    const track = goal && goal.track ? goal.track : '';
    const cta = /SMB/i.test(track)
      ? 'Running a growing business and want to turn one manual bottleneck into a working AI workflow? Grab my 1-page SMB Workflow Audit checklist via my Featured section: https://www.linkedin.com/in/afrina-m/'
      : /Career/i.test(track)
        ? 'Pivoting into AI Product or prepping for AI PM interviews? Grab my AI PM Eval Rubric & 1:1 coaching slots via my Featured section: https://www.linkedin.com/in/afrina-m/'
        : 'Every Saturday I break down one practical AI product workflow or career playbook in plain English: https://www.linkedin.com/in/afrina-m/';
    if (creditMode === 'credit' && creator) {
      return `Primary source by ${creator}${url ? `: ${url}` : ''}.\n\n${cta}`;
    }
    if (creditMode === 'comment' && url) {
      return `Related reading: ${url}\n\n${cta}`;
    }
    return cta;
  }
  function scrub(text) {
    return String(text || '')
      .replace(/\s*\(\s*\d+(?:\.\d+)?x[^)]*\)/gi, '')
      .replace(/\b\d+(?:\.\d+)?x\s+(?:their|its|his|her)\s+(?:baseline|median|usual)(?:\s+engagement)?/gi, 'well above their usual reach')
      .replace(/\s*[—–-]?\s*verified via HarvestAPI/gi, '')
      .replace(/\bHarvestAPI\b[^.\n]*/gi, '')
      .replace(/\boutlier post\b/gi, 'post').replace(/\boutliers\b/gi, 'breakout posts').replace(/\boutlier\b/gi, 'breakout post')
      .replace(/\b(MAD z[- ]?score|z[- ]?score|rarity|multiplier)\b[^.\n]*/gi, '')
      .replace(/[ \t]{2,}/g, ' ').replace(/ \./g, '.').replace(/\n{3,}/g, '\n\n').trim();
  }
  function qaPost(post) {
    const all = `${(post.hooks || [])[post.selectedHook || 0] || ''}\n${post.body || ''}\n${post.comment || ''}`;
    const j = findJargon(all); const b = findBanned(all);
    return [{ ok: !j, label: j ? `Internal term in the post: "${j}"` : 'No internal terms' }, { ok: !b, label: b ? `Filler word: "${b}"` : 'No filler words' }];
  }

  // ------------------------------------------------------------------ Gemini (optional, BYO key)
  function geminiPrompt({ ex, item, creator, url, format, techIds, angle, proof, exemplarMap, creditMode = 'none', blueprint = null, voiceBlock = '', goal = null }) {
    const techBlock = techIds.map(id => { const t = TECHNIQUES[id]; const exs = (exemplarMap[id] || []).map(e => `   - "${e.hook.replace(/\s+/g, ' ').slice(0, 170)}"`).join('\n'); return `- ${t.name} (id: "${id}"): ${t.what}\n  Cadence examples (match rhythm only, never copy words):\n${exs || '   - (no examples in corpus)'}`; }).join('\n');
    const bp = blueprint || extractStructureBlueprint(ex, item);
    const g = goal || classifyGoal(item || {});
    const creditRule = creditMode === 'credit' && creator
      ? `ATTRIBUTION = CREDIT PRIMARY AUTHOR: Include one crisp peer credit near the end ("Credit to ${creator} for the primary work. Link in the first comment.") and put the link in the 1st comment.`
      : creditMode === 'comment'
        ? `ATTRIBUTION = 1ST COMMENT LINK ONLY: Do NOT mention ${creator || 'the poster'} in the hook or body. Write 100% as Afrina's own original take, and put the link only in the 1st comment.`
        : `ATTRIBUTION = NO CREDIT (ORIGINAL TAKE): The source post is general commentary/news/curation, NOT original IP. Do NOT mention ${creator || 'the poster'} anywhere in the hook, body, or 1st comment, and do NOT write "Credit to..." or "X made a point". Own the take 100% as Afrina's original insight.`;
    const personaHeader = voiceBlock || 'AUTHOR VOICE: Afrina M — AI Product Leader building Gemini & AI agents (15+ years in product, 4x Google Cloud Next speaker, helping SMBs ship practical AI workflows and PMs pivot into AI roles). Plain English, crisp executive-operator voice, direct, zero hype, zero filler.';
    return `You are ghostwriting 3 creative, publish-ready, ALTERNATIVE LinkedIn post drafts for Afrina M.

${personaHeader}

${AI_LEADER_PROMPT_BLOCK}

${creditRule}

TARGET GOAL: ${g.track || '1M Reach'} (${g.stage || 'TOFU'}) — keep the main body 100% pure value; any CTA belongs in the 1st comment only.

HIGH-PERFORMING REFERENCE STRUCTURE TO MIRROR (study the winning rhythm, line breaks, and tension — rewrite completely from scratch with fresh AI Product Leader depth, NEVER copy sentences verbatim):
${bp.summary}
Reference snippet (for topic & argument only):
"""
${String(ex.hook)}
${ex.points.map(p => '- ' + p).join('\n')}
"""
Core tension: ${ex.idea}
Public numbers present (only use if factual and relevant): ${ex.numbers.map(n => n.value + ' (' + n.context + ')').join('; ') || 'none'}

MY OWN WORDS (weave in verbatim if provided):
${[angle, proof].filter(Boolean).join('\n') || 'None provided — be creative! Write 3 genuinely distinct, original, ready-to-publish drafts grounded in real AI product leadership principles. ZERO [bracket] placeholders and ZERO invented private stories or internal metrics.'}

HOOK TECHNIQUES TO USE:
${techBlock}

CREATE 3 DISTINCT ALTERNATIVE DRAFTS:
1. "mirror" (🎯 Outlier Mirror): Closely mimic the reference post's exact structure, hook cadence, and block count, rebuilt completely in Afrina's voice and AI Product Leader lens (preferred format: ${format}).
2. "contrarian" (🔥 Contrarian Take): Sharp, opinionated executive thesis challenging the lazy consensus behind this topic. Short punchy lines, 3-4 "• " contrast bullets (no numbered list), and a polarized debate question.
3. "playbook" (📌 Field Playbook): Creative, saveable operator breakdown tailored to ${g.track || '1M Reach'} — concrete 4-step sequence ("1. Short title\\n↳ Concrete move/trade-off"), natural save cue, and a practical closing question.

HARD RULES:
1. Every hook: exactly 2 crisp lines, strictly <= 200 characters total (fits above LinkedIn mobile "...see more").
2. ZERO [bracket] placeholders anywhere. Every draft must be 100% ready to post immediately with no homework for the user.
3. ZERO outbound URLs and ZERO hashtag spam in the main post body.
4. Never use banned filler or internal words: outlier, multiplier, baseline, HarvestAPI, z-score, rarity, delve, tapestry, testament, game-changer, unlock, leverage, seamless, cutting-edge, thrilled to announce.
5. Never invent private customer quotes, revenue/ARR, usage metrics (MAU/DAU), quotas, CSAT, or internal Google information.
6. ZERO PLAGIARISM: Never repeat 6 or more consecutive words from the reference snippet (except unavoidable proper nouns or exact public numbers). Rewrite every argument, analogy, bullet title, and sentence completely from scratch in Afrina's own words.
7. UNIQUE HOOKS EVERY TIME: All 3 hooks inside each draft AND across Drafts 1, 2, and 3 must have completely distinct Line 1 AND completely distinct Line 2 tailored specifically to THIS post's topic. Never recycle stock templates like "Something shifted in ... this year", "Before you ship your next..., pause and read this", or "In production, the opposite holds".
8. End each draft with a sharp, specific question. No emoji footer wall.

Return JSON ONLY matching this exact schema:
{
  "variants": [
    { "id": "mirror", "label": "🎯 Outlier Mirror", "tagline": "Closest structure match", "format": "${format}", "hooks": [{"technique": "<technique id>", "text": "line 1\\nline 2"}], "body": "...", "comment": "..." },
    { "id": "contrarian", "label": "🔥 Contrarian Take", "tagline": "Sharp executive debate", "format": "thesis", "hooks": [{"technique": "<technique id>", "text": "line 1\\nline 2"}], "body": "...", "comment": "..." },
    { "id": "playbook", "label": "📌 Field Playbook", "tagline": "Saveable operator angle", "format": "runbook", "hooks": [{"technique": "<technique id>", "text": "line 1\\nline 2"}], "body": "...", "comment": "..." }
  ]
}`;
  }
  function parseJsonLoose(raw) {
    const cleaned = String(raw || '').replace(/```json\s*|```/gi, '').trim();
    try { return JSON.parse(cleaned); } catch (_) {}
    const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('Gemini returned non-JSON text');
  }
  function normalizeHooksList(rawHooks, fallbackHooks, techs) {
    const parsed = Array.isArray(rawHooks)
      ? rawHooks.map((h, i) => (typeof h === 'string'
        ? { technique: techs[i] || techs[0], text: scrub(h).trim().slice(0, 210) }
        : { technique: ORDER.includes(h && h.technique) ? h.technique : (techs[i] || techs[0]), text: scrub(String((h && h.text) || '')).trim().slice(0, 210) })).filter(h => h.text)
      : [];
    const scored = parsed.map(h => ({ ...h, score: scoreHook(h.text, h.technique) }));
    const merged = scored.concat((fallbackHooks || []).filter(fb => !scored.some(s => s.text === fb.text))).slice(0, 3);
    return merged.length ? merged : (fallbackHooks || []);
  }
  async function draftWithGemini(ctx, key, model, fallbackVariants = []) {
    const prompt = geminiPrompt(ctx);
    let parsed, usedModel = model;
    if (cfg.callGemini) {
      const res = await cfg.callGemini({ key, prompt, temperature: 0.65 });
      parsed = res.parsed; usedModel = res.model || model;
    } else {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.65, responseMimeType: 'application/json' } }) });
      if (!r.ok) throw new Error(`Gemini HTTP ${r.status}: ${(await r.text()).slice(0, 140)}`);
      const j = await r.json();
      const parts = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought);
      const raw = (parts.length ? parts : (j.candidates?.[0]?.content?.parts || [])).map(p => p.text || '').join('');
      parsed = parseJsonLoose(raw);
    }
    const variants = fallbackVariants.map((fb, idx) => {
      const v = Array.isArray(parsed.variants) ? (parsed.variants.find(x => x && x.id === fb.id) || parsed.variants[idx]) : (idx === 0 ? parsed : null);
      if (!v || typeof v !== 'object') return fb;
      const rawHooks = Array.isArray(v.hooks) ? v.hooks : (typeof v.hook === 'string' && v.hook.trim() ? [v.hook] : []);
      const hooks = normalizeHooksList(rawHooks, fb.hooks, ctx.techIds || ORDER);
      const body = (typeof v.body === 'string' && v.body.trim()) ? scrub(v.body).trim() : fb.body;
      const comment = (typeof v.comment === 'string' && v.comment.trim()) ? scrub(v.comment).trim() : fb.comment;
      return {
        ...fb,
        label: (typeof v.label === 'string' && v.label.trim()) ? v.label.trim() : fb.label,
        tagline: (typeof v.tagline === 'string' && v.tagline.trim()) ? v.tagline.trim() : fb.tagline,
        format: ['teardown', 'runbook', 'thesis', 'story'].includes(v.format) ? v.format : fb.format,
        hooks,
        selectedHook: 0,
        body,
        comment
      };
    });
    const first = variants[0] || fallbackVariants[0] || {};
    return { model: usedModel, variants, hooks: first.hooks || [], body: first.body || '', comment: first.comment || '' };
  }

  // ------------------------------------------------------------------ UI
  let cfg = { esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]), toast: () => {}, getKey: () => '', resolveModel: null, callGemini: null, openKeyBar: null, getVoiceProfile: () => null, getVoicePrompt: () => '', openVoiceStudio: null, onDraft: null, dayNames: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] };
  let selected = null, extracted = null, lastDraft = null, allItems = [], activeFunnelFilter = 'all', regenSeed = 0;
  const $ = id => document.getElementById(id);
  function classifyGoal(o) {
    const txt = `${o.topic || ''} ${o.hook || ''} ${o.text || ''} ${o.insight || ''}`.toLowerCase();
    const isCareer = /\b(pm\b|pms\b|product manag|resume|interview|hiring|job market|jobs\b|career|salary|\$305|\$460|bootcamp|course|degree|github.*pm|exec.*communicat|be brief|playing product|non-technical)\b/i.test(txt);
    const isSmb = /\b(forward deployed|fde\b|multiplayer|100 companies|deployment layer|knowledge factory|b2b gtm|workflow|organization|company|companies|enterprise|client|agency|prd|html tools|adoption|resistance|2-3 people|teams?)\b/i.test(txt);
    const highReach = Number(o.reposts || 0) >= 80 || Number(o.mult || 0) >= 5.5 || Number(o.likes || 0) >= 2000;
    const isBofuPrompt = /\b(interview question|hallucinat|resume|career-ops|forward deployed|deployment layer|interactive page|html tools|github.*pm|workflow|audit|sprint)\b/i.test(txt);
    const tags = [];
    if (highReach) tags.push('tofu');
    if (isSmb) tags.push('smb');
    if (isCareer) tags.push('career');
    if (isBofuPrompt && (isSmb || isCareer)) tags.push('bofu');
    if (!tags.length) tags.push(Number(o.mult || 0) >= 4 ? 'tofu' : 'mofu');
    const stage = tags.includes('bofu') ? 'BOFU' : (isSmb || isCareer) && !highReach ? 'MOFU' : 'TOFU';
    const track = isSmb && isCareer ? 'SMB + Career' : isSmb ? 'SMB Consulting' : isCareer ? 'Career Coaching' : '1M Reach';
    return { stage, track, tags };
  }
  function setFunnelFilter(filter) {
    activeFunnelFilter = filter || 'all';
    document.querySelectorAll('[data-cv-funnel]').forEach(btn => {
      const on = btn.dataset.cvFunnel === activeFunnelFilter;
      btn.className = `px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${on ? 'bg-[var(--primary)] text-[var(--primary-foreground)] border-[var(--primary)]' : 'bg-[var(--background)] border-[var(--border)] text-[var(--muted-foreground)]'}`;
    });
    renderCards(allItems);
  }
  function init(options) {
    cfg = Object.assign(cfg, options || {});
    const f = $('cv-form'); if (f) { f.addEventListener('submit', e => { e.preventDefault(); runDraft(); }); }
    const s = $('cv-search'); if (s) s.addEventListener('input', () => renderCards(allItems));
    const re = $('cv-regen'); if (re) re.onclick = () => { if (lastDraft) { const v = activeVariantOf(lastDraft); v.hooks = regenHooks(); v.selectedHook = 0; renderDraft(lastDraft); } };
    document.querySelectorAll('[data-cv-funnel]').forEach(btn => { btn.onclick = () => setFunnelFilter(btn.dataset.cvFunnel); });
    const vp = $('cv-voice-pill'); if (vp) vp.onclick = () => { if (cfg.openVoiceStudio) cfg.openVoiceStudio(); };
    const cp = $('cv-copy-prompt');
    if (cp) {
      cp.onclick = async () => {
        if (!extracted || !selected) { cfg.toast('Pick a post first.'); return; }
        const angle = ($('cv-angle') || {}).value.trim();
        const proof = ($('cv-proof') || {}).value.trim();
        const fmtPick = ($('cv-format') || {}).value || 'auto';
        const format = fmtPick === 'auto' ? suggestFormat(extracted) : fmtPick;
        const creditMode = ($('cv-credit-mode') || {}).value || assessOriginality(selected).defaultCredit;
        const techs = chosenTechniques();
        const exemplarMap = {}; techs.forEach(id => { exemplarMap[id] = exemplars(id, 3, selected.creator); });
        const prompt = geminiPrompt({
          ex: extracted, item: selected, creator: selected.creator, url: selected.url, format, techIds: techs,
          angle, proof, exemplarMap, creditMode, blueprint: extractStructureBlueprint(extracted, selected),
          voiceBlock: cfg.getVoicePrompt ? cfg.getVoicePrompt() : '', goal: classifyGoal(selected)
        });
        const drawer = $('cv-paste-drawer'); if (drawer) drawer.classList.remove('hidden');
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(prompt);
          else { const ta = document.createElement('textarea'); ta.value = prompt; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); }
        } catch (_) {}
        const st = $('cv-status');
        if (st) st.textContent = '✓ Copied 3-Draft Master Prompt (with your Voice DNA + AI Product Leader lens). Paste into Claude, ChatGPT, or Gemini, then paste the JSON reply below.';
        cfg.toast('✓ Copied 3-Draft Master Prompt!');
      };
    }
    const ap = $('cv-apply-paste');
    if (ap) {
      ap.onclick = () => {
        const inp = $('cv-paste-input');
        const raw = (inp && inp.value || '').trim();
        if (!raw || !extracted || !selected) { cfg.toast('Pick a post and paste the AI reply first.'); return; }
        const creditMode = ($('cv-credit-mode') || {}).value || assessOriginality(selected).defaultCredit;
        const fmtPick = ($('cv-format') || {}).value || 'auto';
        const format = fmtPick === 'auto' ? suggestFormat(extracted) : fmtPick;
        const techs = chosenTechniques();
        const g = classifyGoal(selected);
        const vpObj = cfg.getVoiceProfile ? cfg.getVoiceProfile() : null;
        const fallback = buildAlternativeDrafts({ ex: extracted, item: selected, format, angle: '', proof: '', creditMode, techIds: techs, dna: vpObj && vpObj.dna, goal: g });
        let variants = fallback;
        try {
          const parsed = parseJsonLoose(raw);
          variants = fallback.map((fb, idx) => {
            const v = Array.isArray(parsed.variants) ? (parsed.variants[idx] || null) : (idx === 0 ? parsed : null);
            if (!v) return fb;
            const rawHooks = Array.isArray(v.hooks) ? v.hooks : (typeof v.hook === 'string' ? [v.hook] : []);
            return { ...fb, label: v.label || fb.label, tagline: v.tagline || fb.tagline, hooks: normalizeHooksList(rawHooks, fb.hooks, techs), selectedHook: 0, body: v.body ? scrub(v.body) : fb.body, comment: v.comment ? scrub(v.comment) : fb.comment };
          });
        } catch (_) {
          const labeled = raw.match(/HOOK\s*:\s*([\s\S]*?)\n+\s*BODY\s*:\s*([\s\S]*)/i);
          if (labeled) {
            variants[0].hooks = normalizeHooksList([labeled[1].trim()], variants[0].hooks, techs);
            variants[0].body = scrub(labeled[2].trim());
          } else {
            const paras = raw.split(/\n\s*\n/).filter(Boolean);
            variants[0].hooks = normalizeHooksList([paras[0] || raw.slice(0, 180)], variants[0].hooks, techs);
            variants[0].body = scrub(paras.slice(1).join('\n\n') || raw);
          }
        }
        const dayIdx = Number(($('cv-day') || {}).value || 0);
        const weekIdx = Number(($('cv-week') || {}).value || 0);
        lastDraft = { variants, activeVariant: 0, creditMode, dayIdx, weekIdx, mode: 'pasted AI', myWords: '' };
        syncDraftAliases(lastDraft);
        if (inp) inp.value = '';
        const drawer = $('cv-paste-drawer'); if (drawer) drawer.classList.add('hidden');
        renderDraft(lastDraft);
        cfg.toast('✓ Loaded pasted drafts into Step 4!');
      };
    }
    const cm = $('cv-credit-mode');
    if (cm) {
      cm.onchange = () => {
        if (lastDraft && selected && lastDraft.mode === 'local') runDraft(false);
        else if (lastDraft && selected) {
          lastDraft.creditMode = cm.value;
          const g = classifyGoal(selected);
          lastDraft.variants.forEach(v => { v.comment = buildComment({ creator: selected.creator, url: selected.url, goal: g, creditMode: cm.value }); });
          syncDraftAliases(lastDraft);
          renderDraft(lastDraft);
          cfg.toast('Updated attribution mode — regenerate if you want Gemini to rewrite the body line too.');
        }
      };
    }
  }
  function humanX(m) { m = Number(m || 0); if (!(m > 0)) return 'pasted by you'; return m >= 10 ? `${Math.round(m)}x their usual reach` : `${m.toFixed(1)}x their usual reach`; }
  function renderCards(items) {
    allItems = items || []; const box = $('outlier-cards'); if (!box) return; const esc = cfg.esc;
    const q = ($('cv-search') ? $('cv-search').value : '').trim().toLowerCase();
    const list = allItems.filter(o => {
      const g = classifyGoal(o);
      if (activeFunnelFilter !== 'all') {
        if (activeFunnelFilter === 'tofu' && !g.tags.includes('tofu')) return false;
        if (activeFunnelFilter === 'smb' && !g.tags.includes('smb')) return false;
        if (activeFunnelFilter === 'career' && !g.tags.includes('career')) return false;
        if (activeFunnelFilter === 'bofu' && !g.tags.includes('bofu')) return false;
      }
      if (!q) return true;
      const d = detect(o.topic || o.hook || '');
      return `${o.creator} ${o.role} ${o.topic} ${o.insight} ${g.stage} ${g.track} ${d.top ? d.top.name : ''}`.toLowerCase().includes(q);
    });
    box.innerHTML = list.length ? list.map(o => { const d = detect(o.topic || o.hook || ''); const g = classifyGoal(o); const tech = d.announcement ? null : d.top; const thin = words(String(o.topic || '')).filter(x => /[a-z]{2,}/i.test(x)).length < 4; return `
      <article class="p-3 rounded-xl border ${selected && selected.id === o.id ? 'border-[var(--primary)] bg-[var(--secondary)]' : 'border-[var(--border)]'} space-y-1.5 text-xs">
        <div class="flex flex-wrap justify-between gap-2">
          <span class="font-bold">${esc(o.creator)} <span class="text-[var(--muted-foreground)] font-normal">${esc((o.role || '').split('(')[0].trim())}</span></span>
          <span class="flex flex-wrap items-center gap-1">
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border border-[var(--border)] bg-[var(--background)]">${esc(g.stage)} · ${esc(g.track)}</span>
            ${o.type === 'announcement' || d.announcement ? '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--secondary)] text-[var(--muted-foreground)]">Personal news, not reusable</span>' : thin ? '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--secondary)] text-[var(--muted-foreground)]">Image post, no text hook</span>' : tech ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--primary)] text-[var(--primary-foreground)]">${esc(tech.name)}</span>` : '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--secondary)]">Technique unclear</span>'}
            <span class="px-2 py-0.5 rounded bg-[var(--secondary)] font-semibold">${esc(humanX(o.mult))}</span>
          </span>
        </div>
        <div class="font-semibold text-sm leading-snug">${esc(String(o.topic || '').split(/\s\/\s|\n/)[0])}</div>
        <div class="text-[var(--muted-foreground)]">${Number(o.likes || 0).toLocaleString('en-US')} reactions, ${Number(o.comments || 0).toLocaleString('en-US')} comments, ${Number(o.reposts || 0).toLocaleString('en-US')} reposts. ${o.age != null ? o.age + ' days ago' : esc(o.date || '')}</div>
        <div class="flex flex-wrap gap-2 pt-0.5">
          <button type="button" data-cv-id="${esc(o.id)}" class="px-2.5 py-1 rounded bg-[var(--primary)] text-[var(--primary-foreground)] font-semibold">${selected && selected.id === o.id ? 'Selected' : 'Use this post'}</button>
          ${o.url ? `<a href="${esc(o.url)}" target="_blank" rel="noopener" class="px-2.5 py-1 rounded border border-[var(--border)] font-semibold">Read the original</a>` : ''}
        </div>
      </article>`; }).join('') : `<div class="p-3 rounded-xl border border-dashed border-[var(--border)] text-xs text-[var(--muted-foreground)]">No posts match. Clear the search or filter, or run a new scan.</div>`;
    box.querySelectorAll('[data-cv-id]').forEach(b => { b.onclick = () => { const o = allItems.find(v => v.id === b.dataset.cvId); if (o) select(o); }; });
  }
  function select(item) {
    regenSeed = 0;
    selected = item; extracted = extract(item); lastDraft = null;
    renderCards(allItems); renderWhy();
    const form = $('cv-step3'); if (form) form.classList.toggle('hidden', !extracted.usable);
    const d = $('cv-draft'); if (d) { d.innerHTML = ''; d.classList.add('hidden'); }
    const drawer = $('cv-paste-drawer'); if (drawer) drawer.classList.add('hidden');
    const aEl = $('cv-angle'); if (aEl) aEl.value = '';
    const pEl = $('cv-proof'); if (pEl) pEl.value = '';
    const fmt = $('cv-format'); if (fmt) fmt.value = 'auto';
    const techSel = $('cv-technique'); if (techSel) techSel.value = 'source';
    const orig = assessOriginality(item);
    const cm = $('cv-credit-mode'); if (cm) cm.value = orig.defaultCredit;
    const origPill = $('cv-originality-pill');
    if (origPill) {
      origPill.textContent = `${orig.badge} — ${orig.reason}`;
      origPill.className = orig.level === 'primary'
        ? 'text-[11px] font-medium px-2.5 py-1.5 rounded-lg border border-[#D97706]/50 bg-[#FEF3C7]/60 text-[#92400E]'
        : 'text-[11px] font-medium px-2.5 py-1.5 rounded-lg border border-[#1F5E46]/40 bg-[#E8F5EE]/70 text-[#1F5E46]';
    }
    const bp = extractStructureBlueprint(extracted, item);
    const bpHint = $('cv-blueprint-hint');
    if (bpHint) bpHint.textContent = `Mirroring structure: ${bp.shape} · ~${bp.avgLineLen} chars/line${bp.topTech ? ` · ${bp.topTech}` : ''}`;
    const why = $('cv-why'); if (why) why.scrollIntoView({ behavior: 'smooth', block: 'start' });
    cfg.toast(extracted.usable ? `Loaded ${item.creator}'s post. Click "Generate 3 Alternative Drafts" in step 3!` : `${item.creator}'s post has too little text to rebuild from.`);
  }
  function statLine(id) { const s = STATS && STATS.techniques.find(t => t.id === id); return s && s.n >= 5 ? `${s.n} posts in your corpus use it; median ${s.median.toFixed(1)}x their usual, ${Math.round(s.share3 * 100)}% beat 3x` : 'too few posts in your corpus to measure'; }
  function renderWhy() {
    const box = $('cv-why'); if (!box || !extracted) return; const esc = cfg.esc; const ex = extracted; const d = ex.detection; const top = d.top;
    const exs = top ? exemplars(top.id, 3, selected.creator) : [];
    box.innerHTML = `
      <div class="flex flex-wrap items-baseline justify-between gap-2"><h3 class="text-base font-bold">2. Why it worked</h3><span class="text-xs text-[var(--muted-foreground)]">${esc(selected.creator)}, ${esc(humanX(selected.mult))}</span></div>
      <blockquote class="border-l-2 border-[var(--primary)] pl-3 text-sm whitespace-pre-wrap">${esc(ex.hook)}</blockquote>
      ${ex.usable ? '' : `<div class="p-3 rounded-lg bg-[var(--secondary)] text-xs">${esc(ex.reason)}</div>`}
      ${ex.personal ? '<div class="p-3 rounded-lg bg-[var(--secondary)] text-xs">A personal story. Borrow the move (how it opens, how it lands), not the content. Your draft will lean on your own angle.</div>' : ''}
      <div class="grid md:grid-cols-2 gap-3 text-xs">
        <div class="space-y-1">
          <div class="font-semibold">Hook technique: ${d.announcement ? 'personal news (a spike you cannot reuse)' : top ? esc(top.name) : 'no clear technique'}</div>
          ${top ? `<div class="text-[var(--muted-foreground)]">${esc(TECHNIQUES[top.id].what)}</div><ul class="list-disc pl-4 text-[var(--muted-foreground)]">${top.evidence.map(e => `<li>${esc(cap(e))}</li>`).join('')}</ul><div class="text-[var(--muted-foreground)]">${esc(statLine(top.id))}.</div>` : ''}
          ${d.ranked.length > 1 ? `<div class="text-[var(--muted-foreground)]">Also present: ${d.ranked.slice(1, 3).map(r => esc(r.name)).join(', ')}.</div>` : ''}
          <div class="text-[var(--muted-foreground)]">First line ${ex.hook.split('\n')[0].length} characters, ${ex.hook.length <= 210 ? 'fits' : 'does not fit'} above the fold.</div>
        </div>
        <div class="space-y-1">
          <div class="font-semibold">What the post argues</div>
          <div>${esc(ex.idea)}</div>
          ${ex.points.length ? `<ol class="list-decimal pl-4 text-[var(--muted-foreground)]">${ex.points.map(p => `<li>${esc(p)}</li>`).join('')}</ol>` : ''}
          ${ex.factLines.length ? `<div class="text-[var(--muted-foreground)]">Facts it leans on:</div><ul class="list-disc pl-4 text-[var(--muted-foreground)]">${ex.factLines.slice(0, 3).map(f => `<li>${esc(f.text)}</li>`).join('')}</ul>` : '<div class="text-[var(--muted-foreground)]">No concrete numbers in the text we have, so the number-led hooks are skipped.</div>'}
          ${ex.truncated ? '<div class="text-[var(--muted-foreground)]">We only hold the first 700 characters. Read the original before you publish.</div>' : ''}
        </div>
      </div>
      ${exs.length ? `<div class="text-xs"><div class="font-semibold mb-1">Other hooks that used the same technique</div><ul class="space-y-1">${exs.map(e => `<li class="flex gap-2"><span class="shrink-0 px-1.5 rounded bg-[var(--secondary)] font-semibold">${esc(humanX(e.mult))}</span><span>${esc(e.hook.split('\n')[0].slice(0, 150))} <span class="text-[var(--muted-foreground)]">(${esc(e.creator)})</span></span></li>`).join('')}</ul></div>` : ''}`;
    const sel = $('cv-technique'); if (sel) { sel.innerHTML = `<option value="source">Same as the source${top ? ` (${esc(top.name)})` : ''}</option>` + ORDER.map(id => `<option value="${id}">${esc(TECHNIQUES[id].name)}</option>`).join(''); }
    const fmtHint = $('cv-format-hint'); if (fmtHint) fmtHint.textContent = `Auto picks ${({ teardown: 'a teardown', runbook: 'a runbook', thesis: 'a thesis', story: 'a story' })[suggestFormat(ex)]} because the source reads as ${ex.structure === 'list' ? 'a list' : ex.structure === 'story' ? 'a story' : 'prose'}.`;
    const startersHost = $('cv-angle-starters');
    if (startersHost) {
      const starters = angleStartersFor(ex, selected);
      startersHost.innerHTML = `<span class="text-[11px] font-semibold text-[var(--muted-foreground)] self-center">1-tap angle starters (0 brackets):</span>` + starters.map((st, idx) => `<button type="button" data-angle-starter="${idx}" class="px-2 py-1 rounded-md border border-[var(--border)] bg-[var(--secondary)] hover:border-[var(--primary)] text-[11px] font-semibold">${esc(st.label)}</button>`).join('');
      startersHost.querySelectorAll('[data-angle-starter]').forEach(btn => {
        btn.onclick = () => {
          const st = starters[Number(btn.dataset.angleStarter)];
          const angleEl = $('cv-angle');
          if (angleEl && st) { angleEl.value = st.text; angleEl.focus(); }
          cfg.toast(`Inserted ${st.label} — click "Write the draft" for a zero-bracket post.`);
        };
      });
    }
  }
  function chosenTechniques() {
    const d = extracted.detection; const pick = ($('cv-technique') || {}).value || 'source'; const angle = ($('cv-angle') || {}).value || '';
    const first = pick === 'source' ? (d.top && !d.announcement ? d.top.id : 'scale_vs_gap') : pick;
    const byStat = (STATS ? STATS.techniques.filter(t => t.n >= 8).sort((a, b) => b.median - a.median).map(t => t.id) : ORDER);
    const list = [first];
    for (const id of ['scale_vs_gap'].concat(byStat, ['stakes_first', 'contrarian_reveal', 'shift_observation', 'specific_surprise', 'news_take', 'insider_access', 'story_open'])) if (!list.includes(id) && applicable(id, extracted, angle)) list.push(id);
    return list;
  }
  function activeVariantOf(d) {
    if (!d) return null;
    if (Array.isArray(d.variants) && d.variants.length) return d.variants[d.activeVariant || 0] || d.variants[0];
    return d;
  }
  function syncDraftAliases(d) {
    const v = activeVariantOf(d);
    if (!v || v === d) return;
    d.hooks = v.hooks;
    d.body = v.body;
    d.comment = v.comment;
    d.format = v.format;
    d.selectedHook = v.selectedHook || 0;
    d.technique = (v.hooks && v.hooks[0] && v.hooks[0].technique) || d.technique;
  }
  function regenHooks() {
    const techs = chosenTechniques();
    const creditMode = ($('cv-credit-mode') || {}).value || (lastDraft && lastDraft.creditMode) || 'none';
    const vIdx = (lastDraft && lastDraft.activeVariant) || 0;
    const baseSeed = postSeedFor(selected, extracted) + regenSeed * 13 + vIdx * 7;
    const exL1 = new Set();
    const exL2 = new Set();
    const cur = lastDraft && activeVariantOf(lastDraft);
    if (cur && Array.isArray(cur.hooks)) {
      cur.hooks.forEach(h => {
        const ls = String(h && h.text || '').split('\n');
        if (ls[0]) exL1.add(ls[0].trim().toLowerCase());
        if (ls[1]) exL2.add(ls[1].trim().toLowerCase());
      });
    }
    const variantId = (cur && cur.id) || 'mirror';
    return generateHooks({ techniques: techs, ex: extracted, angle: ($('cv-angle') || {}).value || '', proof: ($('cv-proof') || {}).value || '', creator: selected.creator, creditMode, seed: baseSeed, variant: variantId, excludeL1: exL1, excludeL2: exL2 });
  }
  async function runDraft(requireGemini = false) {
    if (!extracted) { cfg.toast('Pick a post first.'); return; }
    const btn = $('cv-write'); const reBtn = $('cv-rewrite-gemini'); const status = $('cv-status');
    const angle = ($('cv-angle') || {}).value.trim(); const proof = ($('cv-proof') || {}).value.trim();
    const fmtPick = ($('cv-format') || {}).value || 'auto'; const format = fmtPick === 'auto' ? suggestFormat(extracted) : fmtPick;
    const dayIdx = Number(($('cv-day') || {}).value || 0);
    const weekIdx = Number(($('cv-week') || {}).value || 0);
    const orig = assessOriginality(selected);
    const creditMode = ($('cv-credit-mode') || {}).value || orig.defaultCredit;
    const goal = classifyGoal(selected);
    const vpObj = cfg.getVoiceProfile ? cfg.getVoiceProfile() : null;
    const dna = (vpObj && vpObj.dna) || null;
    const voiceBlock = cfg.getVoicePrompt ? cfg.getVoicePrompt() : '';
    const blueprint = extractStructureBlueprint(extracted, selected);
    const key = cfg.getKey ? cfg.getKey() : '';
    if (requireGemini && !key) {
      if (cfg.openKeyBar) cfg.openKeyBar();
      if (status) status.textContent = 'Paste your free Google AI Studio key above, then click Regenerate 3 with Gemini (or use Copy 3-Draft Prompt for Claude/ChatGPT).';
      cfg.toast('Paste your free Gemini key right above to regenerate with Gemini.');
      return;
    }
    const techs = chosenTechniques();
    let variants = buildAlternativeDrafts({ ex: extracted, item: selected, format, angle, proof, creditMode, techIds: techs, dna, goal });
    let mode = 'local', gemErr = '';
    if (key && (cfg.callGemini || cfg.resolveModel)) {
      try {
        if (btn) { btn.disabled = true; btn.textContent = 'Generating 3 drafts…'; }
        if (reBtn) { reBtn.disabled = true; reBtn.textContent = 'Generating 3 drafts…'; }
        if (status) status.textContent = dna && dna.sampleCount
          ? `Gemini is writing 3 alternative drafts in your learned voice (${dna.sampleCount} saved posts) using the AI Product Leader lens…`
          : 'Gemini is writing 3 creative alternative drafts mirroring the winning structure…';
        const model = cfg.callGemini ? 'gemini-2.5-flash' : await cfg.resolveModel(key);
        const exemplarMap = {}; techs.forEach(id => { exemplarMap[id] = exemplars(id, 4, selected.creator); });
        const g = await draftWithGemini({ ex: extracted, item: selected, creator: selected.creator, url: selected.url, format, techIds: techs, angle, proof, exemplarMap, creditMode, blueprint, voiceBlock, goal }, key, model, variants);
        if (Array.isArray(g.variants) && g.variants.length) variants = g.variants;
        mode = g.model || model;
      } catch (e) { gemErr = String(e && e.message || e).slice(0, 400); }
      finally {
        if (btn) { btn.disabled = false; btn.textContent = '✨ Generate 3 Alternative Drafts'; }
        if (reBtn) { reBtn.disabled = false; reBtn.textContent = '✨ Regenerate 3 with Gemini'; }
      }
    }
    const cleanGemErr = gemErr ? (() => {
      const m = gemErr.match(/"message"\s*:\s*"([^"]+)"/);
      return m ? m[1] : gemErr.replace(/\s+/g, ' ').slice(0, 110);
    })() : '';
    const myWords = [angle, proof].filter(Boolean).join(' — ');
    lastDraft = { variants, activeVariant: 0, creditMode, dayIdx, weekIdx, mode, gemErr: cleanGemErr, technique: techs[0], myWords };
    syncDraftAliases(lastDraft);
    renderDraft(lastDraft);
    if (status) {
      const voiceNote = dna && dna.sampleCount ? ` · matched to ${dna.sampleCount} Buffer/saved posts` : '';
      if (mode !== 'local') status.textContent = `Drafted with ${mode} (3 alternatives${voiceNote}). Switch tabs below, edit any line, and send your favorite to the Publishing Desk.`;
      else if (cleanGemErr) status.textContent = `Gemini error (${cleanGemErr}) — showing offline drafts below. Fix your key above or click "Copy 3-Draft Prompt" for custom AI writing.`;
      else status.textContent = `Generated 3 offline original-wording drafts (0 brackets${voiceNote}). Connect a free Gemini key or click "Copy 3-Draft Prompt" for fully custom AI writing.`;
    }
  }
  function renderQaStripHtml(d) {
    const esc = cfg.esc;
    const v = activeVariantOf(d);
    const post = toPost(d, v.selectedHook || 0);
    const qa = qaPost(post);
    const hasBr = /\[[^\]]+\]/.test(v.body || '');
    const creditChip = d.creditMode === 'credit'
      ? `✓ Credits primary author (${selected ? selected.creator : ''})`
      : d.creditMode === 'comment'
        ? '✓ Standalone body (link in 1st comment)'
        : '✓ 100% original take (no forced credit)';
    const draftText = `${(v.hooks[v.selectedHook || 0] || {}).text || ''}\n${v.body || ''}`;
    const srcText = (selected && selected.text) || (extracted && extracted.text) || '';
    const ov = srcText ? checkSourceOverlap(draftText, srcText, 6) : { matchedPhrases: [], overlapPct: 0 };
    const origChip = ov.matchedPhrases.length === 0
      ? `<span class="px-2 py-1 rounded border border-[#1F5E46]/40 bg-[#E8F5EE] text-[#1F5E46] font-semibold">✓ Original wording (0 copied phrases)</span>`
      : `<span class="px-2 py-1 rounded border border-[#B42318]/40 bg-[#FEF2F2] text-[#B42318] font-semibold" title="Matched 6+ consecutive words from source: ${esc(ov.matchedPhrases.join(' | '))}">! Overlap (${ov.matchedPhrases.length}): "${esc(ov.matchedPhrases[0].slice(0, 48))}${ov.matchedPhrases[0].length > 48 ? '…' : ''}"</span>`;
    return origChip +
      qa.map(c => `<span class="px-2 py-1 rounded border border-[var(--border)] ${c.ok ? 'bg-[var(--secondary)]' : ''}">${c.ok ? '✓' : '!'} ${esc(c.label)}</span>`).join('') +
      `<span class="px-2 py-1 rounded border border-[var(--border)] bg-[var(--secondary)]">${esc(creditChip)}</span>` +
      `<span class="px-2 py-1 rounded border border-[var(--border)] ${hasBr ? '' : 'bg-[var(--secondary)]'}">${hasBr ? '! Unfilled [bracket]' : '✓ Ready to publish (0 brackets)'}</span>`;
  }
  function renderDraft(d) {
    const box = $('cv-draft'); if (!box) return; const esc = cfg.esc; box.classList.remove('hidden');
    syncDraftAliases(d);
    const vIdx = Number(d.activeVariant || 0);
    const v = activeVariantOf(d);
    const selIdx = Number(v.selectedHook || 0);
    const activeHookObj = v.hooks[selIdx] || v.hooks[0] || { text: '', technique: d.technique };
    const slotLabel = () => {
      const w = Number(($('cv-week') || {}).value ?? d.weekIdx ?? 0);
      const day = Number(($('cv-day') || {}).value ?? d.dayIdx ?? 0);
      return `Wk ${w + 1} · ${cfg.dayNames[day] || 'Monday'}`;
    };
    const variants = Array.isArray(d.variants) && d.variants.length ? d.variants : [v];
    const hasBracket = /\[[^\]]+\]/.test(v.body || '');
    const modeBanner = d.mode === 'local'
      ? (d.gemErr
        ? `<div class="rounded-lg border border-[#B42318]/40 bg-[#FEF2F2] text-[#7A271A] px-3 py-2 text-xs leading-snug"><strong>⚠️ Gemini didn't run (${esc(d.gemErr)}).</strong> Showing <strong>offline drafts</strong> (no LLM — structured from original AI Product Leader templates with 0 copied sentences). Replace your key via <strong>🔑 Gemini Key</strong> above, or click <strong>📋 Copy 3-Draft Prompt</strong> for Claude / ChatGPT / gemini.google.com.</div>`
        : `<div class="rounded-lg border border-[#D97706]/40 bg-[#FEF3C7]/60 text-[#78350F] px-3 py-2 text-xs leading-snug"><strong>Offline draft mode (no Gemini key connected).</strong> Uses varied original wording (0 copied phrases from the source). For 100% custom writing tailored to every detail of this post, paste a free <strong>🔑 Gemini Key</strong> above or click <strong>📋 Copy 3-Draft Prompt</strong>.</div>`)
      : '';
    box.innerHTML = `
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h3 class="text-base font-bold">4. Pick your favorite draft &amp; send to Publishing Desk</h3>
        <span id="cv-draft-slot-meta" class="text-xs text-[var(--muted-foreground)]">${esc(({ teardown: 'Teardown', runbook: 'Runbook', thesis: 'Thesis', story: 'Story' })[v.format] || 'Post')} · Target: ${esc(slotLabel())}${d.mode && d.mode !== 'local' ? ` · via ${esc(d.mode)}` : ' · offline'}</span>
      </div>
      ${modeBanner}

      <!-- 3 Alternative Draft Switcher -->
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2" role="tablist" aria-label="Alternative generated drafts">
        ${variants.map((item, i) => {
          const on = i === vIdx;
          const wc = `${(item.hooks[item.selectedHook || 0] || {}).text || ''} ${item.body || ''}`.trim().split(/\s+/).filter(Boolean).length;
          return `<button type="button" role="tab" aria-selected="${on ? 'true' : 'false'}" data-cv-variant="${i}" class="text-left p-2.5 rounded-xl border transition ${on ? 'border-2 border-[var(--primary)] bg-[var(--secondary)]' : 'border-[var(--border)] bg-[var(--background)] hover:border-[var(--primary)]'}">
            <div class="flex items-center justify-between gap-1 text-xs font-bold">
              <span>Draft ${i + 1} · ${esc(item.label || `Option ${i + 1}`)}</span>
              <span class="font-mono text-[10px] font-normal text-[var(--muted-foreground)]">${wc}w</span>
            </div>
            <div class="text-[11px] text-[var(--muted-foreground)] mt-0.5 truncate">${esc(item.tagline || '')}</div>
          </button>`;
        }).join('')}
      </div>

      <div class="space-y-2">${v.hooks.map((h, i) => `
        <label data-cv-hook-card="${i}" class="block p-2.5 rounded-lg border ${i === selIdx ? 'border-[var(--primary)] bg-[var(--secondary)]' : 'border-[var(--border)]'} text-xs cursor-pointer">
          <div class="flex flex-wrap justify-between gap-2 text-[var(--muted-foreground)] mb-1"><span><input type="radio" name="cv-hook" value="${i}" ${i === selIdx ? 'checked' : ''} class="mr-1.5 accent-[var(--primary)]" />Hook ${i + 1}: ${esc(TECHNIQUES[h.technique] ? TECHNIQUES[h.technique].name : 'Technique')}</span><span data-cv-hook-meta="${i}">${h.score.score}% · ${h.text.length}/210</span></div>
          <div data-cv-hook-preview="${i}" class="whitespace-pre-wrap text-sm">${esc(h.text)}</div>
          <div class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--muted-foreground)]">${h.score.checks.map(c => `<span>${c.ok ? '✓' : '!'} ${esc(c.label)}</span>`).join('')}</div>
        </label>`).join('')}</div>
      <label class="block text-xs">
        <span class="flex justify-between font-semibold mb-1"><span>Edit Draft ${vIdx + 1} hook (2 lines, ≤210 chars)</span><span id="cv-draft-hook-count" class="font-mono text-[var(--muted-foreground)]">${activeHookObj.text.length}/210</span></span>
        <textarea id="cv-draft-hook" data-cv-hook-edit rows="3" class="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 text-sm">${esc(activeHookObj.text)}</textarea>
      </label>
      <label class="block text-xs">
        <span class="block font-semibold mb-1">Edit Draft ${vIdx + 1} body</span>
        <textarea id="cv-draft-body" data-cv-body rows="12" class="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-3 text-sm leading-relaxed">${esc(v.body)}</textarea>
      </label>
      <label class="block text-xs">
        <span class="block font-semibold mb-1">Edit first comment (${d.creditMode === 'credit' ? 'primary credit + goal CTA' : d.creditMode === 'comment' ? 'optional link + goal CTA' : 'goal CTA — no forced credit'})</span>
        <textarea id="cv-draft-comment" rows="2" class="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs leading-relaxed">${esc(v.comment)}</textarea>
      </label>
      <div id="cv-draft-qa" class="flex flex-wrap gap-2 text-xs">${renderQaStripHtml(d)}</div>
      <div class="flex flex-wrap gap-2">
        <button type="button" id="cv-load" class="px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-foreground)] text-xs font-bold">Send Draft ${vIdx + 1} to ${esc(slotLabel())} on Publishing Desk →</button>
        ${hasBracket ? '<button type="button" id="cv-strip-brackets" class="px-3 py-2 rounded-lg border border-[#1F5E46] bg-[#E8F5EE] text-[#1F5E46] text-xs font-bold">Remove bracket placeholders</button>' : ''}
        <button type="button" id="cv-rewrite-gemini" class="px-3.5 py-2 rounded-lg border border-[var(--primary)] text-[var(--primary)] text-xs font-bold">✨ Regenerate 3 with Gemini</button>
        <button type="button" id="cv-regen" class="px-3.5 py-2 rounded-lg border border-[var(--border)] text-xs font-semibold">New hooks</button>
        <button type="button" id="cv-copy" class="px-3.5 py-2 rounded-lg border border-[var(--border)] text-xs font-semibold">Copy the post</button>
      </div>`;
    const hookInput = $('cv-draft-hook');
    const bodyInput = $('cv-draft-body');
    const commentInput = $('cv-draft-comment');
    const qaBox = $('cv-draft-qa');
    const refreshQa = () => { syncDraftAliases(d); if (qaBox) qaBox.innerHTML = renderQaStripHtml(d); };
    box.querySelectorAll('[data-cv-variant]').forEach(btn => {
      btn.onclick = () => {
        if (hookInput && v.hooks[v.selectedHook || 0]) v.hooks[v.selectedHook || 0].text = hookInput.value;
        if (bodyInput) v.body = bodyInput.value;
        if (commentInput) v.comment = commentInput.value;
        d.activeVariant = Number(btn.dataset.cvVariant);
        syncDraftAliases(d);
        renderDraft(d);
      };
    });
    const stripBtn = $('cv-strip-brackets');
    if (stripBtn) {
      stripBtn.onclick = () => {
        v.body = v.body.replace(/(?<!["'“])\[[^\]\n]{3,160}\](?!["'”])/g, '').replace(/\n{3,}/g, '\n\n').trim();
        if (bodyInput) bodyInput.value = v.body;
        stripBtn.remove();
        refreshQa();
        cfg.toast('✓ Removed bracket placeholders — draft is ready to publish!');
      };
    }
    box.querySelectorAll('input[name="cv-hook"]').forEach(r => r.onchange = () => {
      v.selectedHook = Number(r.value);
      const cur = v.hooks[v.selectedHook] || v.hooks[0];
      if (hookInput && cur) hookInput.value = cur.text;
      const cnt = $('cv-draft-hook-count'); if (cnt && cur) cnt.textContent = `${cur.text.length}/210`;
      box.querySelectorAll('[data-cv-hook-card]').forEach(card => {
        const active = Number(card.dataset.cvHookCard) === v.selectedHook;
        card.className = `block p-2.5 rounded-lg border ${active ? 'border-[var(--primary)] bg-[var(--secondary)]' : 'border-[var(--border)]'} text-xs cursor-pointer`;
      });
      refreshQa();
    });
    if (hookInput) hookInput.addEventListener('input', () => {
      const idx = v.selectedHook || 0;
      const tech = v.hooks[idx] ? v.hooks[idx].technique : d.technique;
      v.hooks[idx] = { technique: tech, text: hookInput.value, score: scoreHook(hookInput.value, tech) };
      const cnt = $('cv-draft-hook-count'); if (cnt) cnt.textContent = `${hookInput.value.length}/210`;
      const prev = box.querySelector(`[data-cv-hook-preview="${idx}"]`); if (prev) prev.textContent = hookInput.value;
      const meta = box.querySelector(`[data-cv-hook-meta="${idx}"]`); if (meta) meta.textContent = `${v.hooks[idx].score.score}% · ${hookInput.value.length}/210`;
      refreshQa();
    });
    if (bodyInput) bodyInput.addEventListener('input', () => { v.body = bodyInput.value; refreshQa(); });
    if (commentInput) commentInput.addEventListener('input', () => { v.comment = commentInput.value; refreshQa(); });
    $('cv-load').onclick = () => {
      if (hookInput && v.hooks[v.selectedHook || 0]) v.hooks[v.selectedHook || 0].text = hookInput.value;
      if (bodyInput) v.body = bodyInput.value;
      if (commentInput) v.comment = commentInput.value;
      syncDraftAliases(d);
      const liveDay = Number(($('cv-day') || {}).value ?? d.dayIdx ?? 0);
      const liveWeek = Number(($('cv-week') || {}).value ?? d.weekIdx ?? 0);
      d.dayIdx = liveDay;
      d.weekIdx = liveWeek;
      const p = toPost(d, v.selectedHook || 0);
      if (cfg.onDraft) cfg.onDraft(p, liveDay, liveWeek);
    };
    $('cv-rewrite-gemini').onclick = () => runDraft(true);
    $('cv-regen').onclick = () => { regenSeed += 1; v.hooks = regenHooks(); v.selectedHook = 0; syncDraftAliases(d); renderDraft(d); };
    $('cv-copy').onclick = async () => { const p = toPost(d, v.selectedHook || 0); const full = `${p.hooks[p.selectedHook]}\n\n${p.body}`; if (window.Signal50Copy) { await window.Signal50Copy(full, `✓ Copied Draft ${vIdx + 1} (LinkedIn line breaks preserved)!`, { rich: true }); return; } try { await navigator.clipboard.writeText(full); cfg.toast(`Copied Draft ${vIdx + 1}!`); } catch { cfg.toast('Copy failed. Select the text and copy it.'); } };
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function toPost(d, selectedHook) {
    const v = activeVariantOf(d);
    const creditMode = d.creditMode || 'none';
    const label = ({ teardown: 'Teardown', runbook: 'Runbook', thesis: 'Thesis', story: 'Story' })[v.format] || 'Post';
    const hooks = (v.hooks || d.hooks || []).map(h => h.text);
    const hookTechniques = (v.hooks || d.hooks || []).map(h => h.technique);
    return {
      day: cfg.dayNames[d.dayIdx],
      archetype: v.format === 'story' ? 'thesis' : v.format,
      track: creditMode === 'credit' && selected ? `${label} · primary source: ${selected.creator}` : `${label} · Original AI Leader POV`,
      isGrowth: creditMode === 'credit',
      creditMode,
      credit: creditMode === 'none' ? '' : ((selected && selected.creator) || ''),
      creditUrl: creditMode === 'none' ? '' : ((selected && selected.url) || ''),
      title: creditMode === 'credit' && selected ? `${extracted.topic} (credit: ${selected.creator})` : `${extracted.topic}`,
      selectedHook: selectedHook || 0,
      hooks,
      hookTechniques,
      technique: hookTechniques[selectedHook || 0] || d.technique,
      body: v.body,
      comment: v.comment,
      sourceId: selected ? selected.id : '',
      myWords: d.myWords || '',
      voiceMode: d.myWords ? 'blend' : 'my_words'
    };
  }

  return { TECHNIQUES, detect, setCorpus, stats, exemplars, extract, suggestFormat, applicable, generateHooks, scoreHook, buildBody, buildAlternativeDrafts, buildComment, assessOriginality, extractStructureBlueprint, checkSourceOverlap, scrub, findJargon, findBanned, qaPost, geminiPrompt, parseJsonLoose, init, renderCards, select, humanX };
})();
