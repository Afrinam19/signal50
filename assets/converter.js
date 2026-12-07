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

  function generateHooks({ techniques, ex, angle, proof, creator, max = 3 }) {
    const th = ex.theme;
    const whole = (txt, lim) => { const x = sentences(clean(txt))[0] || clean(txt); return x && x.length <= lim ? x : ''; };
    const take = angle ? whole(angle, 150) : ''; const proofLine = proof ? whole(proof, 150) : '';
    const claimFor = (lim) => { if (ex.ideaFirstPerson) return th.gap; const c = clean(ex.idea || th.gap); if (c.length <= lim) return c; const f = sentences(c)[0] || c; return f.length <= lim ? f : th.gap; };
    const claimTail = (lim) => { if (ex.ideaFirstPerson) return th.gap; const ss = sentences(clean(ex.idea || '')); const last = ss[ss.length - 1] || ''; return (!last || PRONOUN_START.test(last) || last.length > lim) ? th.gap : last; };
    const gapLine = th.gap;
    const build = {
      specific_surprise: () => { const f = bestFact(ex, true) || bestFact(ex, false); return f ? twoLines(f, take || gapLine, gapLine) : null; },
      scale_vs_gap: () => { const f = bestFact(ex, false); if (!f) return null; const g = /^(and yet|yet|but|still|most|nobody|no one)\b/i.test(take) ? take : gapLine; return twoLines(f, /^(and yet|yet|but|still)\b/i.test(g) ? g : 'And yet ' + lower1(g)); },
      stakes_first: () => twoLines(`Before you ${th.decision}, read this`, proofLine || claimFor(150), gapLine),
      contrarian_reveal: () => twoLines(`Most ${th.audience} still think ${th.belief}`, take || `${creator ? creator + ' makes the opposite case' : 'The evidence points the other way'}: ${lower1(claimTail(110))}`, `${creator ? creator + ' makes the opposite case' : 'The evidence points the other way'}: ${lower1(gapLine)}`),
      shift_observation: () => twoLines(`Something changed in ${th.shift} this year`, take || claimFor(140), gapLine),
      news_take: () => { if (!applicable('news_take', ex, angle)) return null; return twoLines(ex.hookLines[0], take || `What most people will miss: ${lower1(claimFor(120))}`, `What most people will miss: ${lower1(gapLine)}`); },
      insider_access: () => twoLines(take || '[Your first-hand moment: where you saw this while building AI products]', claimFor(120), gapLine),
      story_open: () => { const q = (angle || '').match(/["“]([^"”]{8,140})["”]/); return twoLines(q ? `"${stripEnd(q[1])}"` : (take ? take : '"[One line someone actually said to you about this]"'), claimFor(120), gapLine); }
    };
    const out = []; const seen = new Set();
    for (const id of techniques) { if (!build[id] || out.length >= max) continue; const text = build[id](); if (!text || seen.has(text)) continue; seen.add(text); out.push({ technique: id, text, score: scoreHook(text, id) }); }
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
    { id: 'prd', re: /\b(prd|prds|spec|specs|documenting everything|requirements doc|20-page)\b/i, shift: 'AI-era move: trade 20-page specs for a clickable prototype and a 20-row pass/fail eval so teams react to something real.' },
    { id: 'factory', re: /\b(feature factory|implement the requirements|don['’]t ask why|ticket|backlog|output over outcome)\b/i, shift: 'AI-era move: generating code is cheap now — PM value sits in picking the right problem, owning failure modes, and driving adoption.' },
    { id: 'waterfall', re: /\b(waterfall|initial phase|upfront|locked plan|big bang)\b/i, shift: 'AI-era move: probabilistic models break static specs — ship to a small opt-in cohort, inspect real outputs, and iterate weekly.' },
    { id: 'roadmap', re: /\b(gantt|roadmap|timeline|milestone|date-driven|quarter)\b/i, shift: 'AI-era move: commit to measurable workflow outcomes, latency budgets, and quality gates instead of rigid feature dates.' },
    { id: 'discovery', re: /\b(discovery|validate|customer|user research|interview|problem framing)\b/i, shift: 'AI-era move: faster coding only builds the wrong thing faster — validate the painful workflow before automating a single step.' },
    { id: 'eval', re: /\b(eval|evals|accuracy|hallucinat|benchmark|regression|quality|test set|vibes)\b/i, shift: 'AI-era move: grade 20–30 real user prompts pass/fail and place a human check on the highest-stakes step.' },
    { id: 'cost', re: /\b(token|cost|spend|bill|budget|margin|cache|cheap|small model|latency|read)\b/i, shift: 'AI-era move: split heavy reading from reasoning — route bulk files to fast, low-cost models and enforce ceilings in code.' },
    { id: 'agent', re: /\b(agent|workflow|automate|tool call|mcp|orchestrat|pipeline|multiplayer|single-player)\b/i, shift: 'AI-era move: turn one power user\'s private prompt into a shared team workflow with clear inputs, source traces, and human sign-off.' },
    { id: 'career', re: /\b(resume|hiring|job|career|portfolio|github|degree|interview|callback|skill)\b/i, shift: 'AI-era move: hiring panels filter for visible proof — one live browser tool and a 20-row eval note beat buzzword-heavy resumes.' },
    { id: 'learn', re: /\b(course|learn|tutorial|bootcamp|docs|academy|guide|study)\b/i, shift: 'AI-era move: skip passive lecture queues — pick one official lab guide and ship a working mini-workflow this weekend.' },
    { id: 'context', re: /\b(prompt|context|memory|rag|citation|source|trace|grounding)\b/i, shift: 'AI-era move: most "model failures" are context failures — clean the inputs and trace every key figure back to a source line.' },
    { id: 'prototype', re: /\b(prototype|demo|ship|build|mvp|vibe cod|experiment)\b/i, shift: 'AI-era move: demos take an afternoon; durable products need clear guardrails, fast feedback loops, and repeat weekly usage.' },
    { id: 'org', re: /\b(leader|exec|strategy|org|culture|adopt|resist|stakeholder|alignment|direction)\b/i, shift: 'AI-era move: adoption starts when one team saves real hours on a weekly task they dread — not from a top-down AI manifesto.' }
  ];
  const FALLBACK_SHIFTS = {
    pm: [
      'AI-era move: write the 20-row pass/fail eval before writing the spec so quality is concrete from day one.',
      'AI-era move: test a working prototype with real users before locking engineering time into a long roadmap.',
      'AI-era move: measure repeat weekly adoption and time saved, not how many AI features shipped.',
      'AI-era move: put human review gates only on irreversible decisions so speed and trust scale together.',
      'AI-era move: make the trade-off explicit — speed, cost, and error tolerance are product calls, not just engineering details.'
    ],
    agents: [
      'AI-era move: trace every tool call and input so failures can be fixed systematically instead of guessed at.',
      'AI-era move: gate irreversible actions with human approval while letting low-risk drafting run automatically.',
      'AI-era move: package the workflow with fixed inputs and a clean output template so the whole team can run it.',
      'AI-era move: add a 20-case eval check before expanding an agent from one power user to the whole org.',
      'AI-era move: pair fast reader models for intake with stronger models only where judgment actually matters.'
    ],
    cost: [
      'AI-era move: measure reading tokens separately from reasoning tokens before touching a single prompt.',
      'AI-era move: cache repeated system context and block oversized file reads in code rather than polite prompt rules.',
      'AI-era move: set a per-task latency and cost ceiling so usage growth improves margin instead of eroding it.',
      'AI-era move: route classification and extraction to smaller models and reserve frontier models for final synthesis.',
      'AI-era move: rerun your pass/fail evals after every model downgrade so savings never quietly break quality.'
    ],
    career: [
      'AI-era move: pair every resume claim with one live link that proves you can frame a problem and ship a working workflow.',
      'AI-era move: translate prior non-AI ownership into AI-ready muscles — scoping ambiguity, quality checks, and customer adoption.',
      'AI-era move: publish a plain-English 20-row eval sheet beside your side project so hiring managers see product judgment fast.',
      'AI-era move: practice pricing error blast radius and model trade-offs out loud — that is what frontier loops actually test.',
      'AI-era move: build in public with real users instead of collecting another passive certificate.'
    ],
    general: [
      'AI-era move: start with one repeatable weekly bottleneck instead of a broad strategy deck.',
      'AI-era move: turn subjective quality checks into a 20-row pass/fail eval table tested on real inputs.',
      'AI-era move: trace key outputs back to source lines so reviewers catch mistakes in seconds.',
      'AI-era move: put a human sign-off gate on high-stakes steps and automate the busywork around it.',
      'AI-era move: track repeat weekly usage and hours saved so value is visible beyond the first demo.'
    ]
  };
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
  function enrichPoint(rawPoint, idx, themeId, isAntiPattern, usedLenses) {
    const cleanP = clean(stripEnd(rawPoint));
    const split = cleanP.match(/^([^:—–-]{2,46})\s*(?::|—|–|\s-\s)\s*(.+)$/);
    let title, detail;
    if (split) {
      title = cap(stripEnd(split[1]));
      detail = endDot(cap(split[2]));
    } else {
      const ws = words(cleanP);
      title = ws.length <= 7 ? cap(stripEnd(cleanP)) : cap(stripEnd(ws.slice(0, 6).join(' ')));
      detail = ws.length <= 7 ? '' : endDot(cleanP);
    }
    let shift = '';
    for (const lens of POINT_LENSES) {
      if (!usedLenses.has(lens.id) && lens.re.test(cleanP)) {
        shift = lens.shift;
        usedLenses.add(lens.id);
        break;
      }
    }
    if (!shift) {
      const pool = FALLBACK_SHIFTS[themeId] || FALLBACK_SHIFTS.general;
      shift = pool[idx % pool.length];
    }
    const detailLine = detail
      ? (isAntiPattern && split ? `Old pattern: ${lower1(detail)} ${shift}` : `${detail} ${shift}`)
      : shift;
    return { title, detail: detailLine };
  }
  function buildBody({ format, ex, angle, proof, creator }) {
    const th = ex.theme; const name = creator || 'the author';
    const claim = endDot(ex.idea || th.gap); const ctx = ex.text || (ex.hook + ' ' + ex.points.join(' '));
    const angleText = angle ? endDot(clean(angle)) : '[Optional: add 1 sentence from your own work — or click "Publish as-is" below to remove this line]';
    const proofText = proof ? endDot(clean(proof)) : '';
    const pts = (ex.points.length ? ex.points : [ex.idea]).map(p => endDot(p));
    const fresh = pts.filter(p => !claim.toLowerCase().includes(stripEnd(p).slice(0, 40).toLowerCase()));
    const bullets = (fresh.length ? fresh : pts);
    const credit = `Credit to ${name} for the original post. Link in the first comment.`;
    const closer = `${th.couplet[0]}\n${th.couplet[1]}`;
    const claimText = ex.ideaFirstPerson ? `“${claim}”` : lower1(claim, ctx);
    const isAntiPattern = /\b(prd|feature factory|waterfall|gantt|no discovery|mistake|fail|avoid|stop|don['’]t|trap|red flag|project|wrong|broken)\b/i.test(`${ex.hook} ${pts.join(' ')}`);
    const usedLenses = new Set();
    const enriched = bullets.slice(0, 5).map((p, i) => enrichPoint(p, i, th.id, isAntiPattern, usedLenses));
    const opener = format === 'thesis'
      ? `${name} highlighted a shift ${ex.when} worth pausing on: ${claimText}`
      : `${name} made a point ${ex.when} that hits even harder in the AI era: ${claimText}`;
    const bridge = isAntiPattern
      ? 'When AI makes building faster, outdated habits do not disappear — they just ship the wrong work at 5x speed.'
      : 'Tools and models are moving fast, but durable results still come down to clean workflows, plain-English evals, and human judgment.';
    let parts;
    if (format === 'thesis') {
      const thesisBullets = enriched.slice(0, 3).map(it => `• ${it.title} — ${it.detail}`);
      parts = [opener, angle ? angleText : `${bridge}\n\n${angleText}`, `Here is what actually changes in practice:\n${thesisBullets.join('\n')}`, proofText, `Two habits worth adopting this week:\n• ${th.actions[0]}\n• ${th.actions[1]}`, closer, credit, th.question];
    } else if (format === 'runbook') {
      const steps = enriched.map((it, i) => `${i + 1}. ${it.title.replace(/^(you should|you need to|make sure to)\s+/i, '')}\n↳ ${it.detail}`);
      parts = [`${name} laid out a practical lesson most ${th.audience} learn the expensive way: ${claimText}`, angle ? angleText : `${bridge}\n\n${angleText}`, `Save this playbook before your next rollout:\n\n${steps.join('\n\n')}`, proofText, closer, credit, th.question];
    } else if (format === 'story') {
      const storyBullets = enriched.slice(0, 3).map(it => `• ${it.title} — ${it.detail}`);
      parts = [angle ? angleText : '[Optional: open with 1–2 sentences from your own work — or click "Publish as-is" below to remove this line]', ex.personal ? `${name} shared a sharp reminder ${ex.when}: start with a concrete human moment, then name the principle underneath.` : `It connects straight to ${name}'s point ${ex.when}: ${claimText}`, ex.personal ? '' : storyBullets.join('\n'), proofText, closer, credit, th.question];
    } else {
      const items = enriched.map((it, i) => `${i + 1}. ${it.title}\n↳ ${it.detail}`);
      const cue = isAntiPattern
        ? 'Here is the shift from old habits to AI-era execution (save this for your team):'
        : 'Here is the practical breakdown (save this for your team):';
      parts = [opener, angle ? angleText : `${bridge}\n\n${angleText}`, `${cue}\n\n${items.join('\n\n')}`, proofText, closer, credit, th.question];
    }
    return scrub(parts.filter(Boolean).join('\n\n'));
  }
  function buildComment({ creator, url, goal }) {
    const track = goal && goal.track ? goal.track : '';
    const cta = /SMB/i.test(track)
      ? 'Running a growing business and want to turn one manual bottleneck into a working AI workflow? Grab my 1-page SMB Workflow Audit checklist via my Featured section: https://www.linkedin.com/in/afrina-m/'
      : /Career/i.test(track)
        ? 'Pivoting into AI Product or prepping for AI PM interviews? Grab my AI PM Eval Rubric & 1:1 coaching slots via my Featured section: https://www.linkedin.com/in/afrina-m/'
        : 'Every Saturday I break down one practical AI product workflow or career playbook in plain English: https://www.linkedin.com/in/afrina-m/';
    return `Original post by ${creator || 'the author'}${url ? `: ${url}` : ''}.\n\n${cta}`;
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
  function geminiPrompt({ ex, creator, url, format, techIds, angle, proof, exemplarMap }) {
    const techBlock = techIds.map(id => { const t = TECHNIQUES[id]; const exs = (exemplarMap[id] || []).map(e => `   - "${e.hook.replace(/\s+/g, ' ').slice(0, 170)}" (${e.creator})`).join('\n'); return `- ${t.name}: ${t.what}\n  Hooks that used it well (study the move, do not copy the words):\n${exs || '   - (no examples in corpus)'}`; }).join('\n');
    return `You are co-writing a publish-ready LinkedIn post for Afrina M (AI Product Manager building Gemini & AI agents, 15+ years in product, helping SMBs ship practical AI workflows and PMs pivot into AI roles). Plain English, crisp operator voice, zero hype, zero filler.

SOURCE POST (by ${creator}${url ? ', ' + url : ''}). Borrow the core argument, NEVER copy sentences verbatim:
"""
${String(ex.hook)}
${ex.points.map(p => '- ' + p).join('\n')}
"""
Core argument: ${ex.idea}
Public numbers in source (only these may appear as facts about the source): ${ex.numbers.map(n => n.value + ' (' + n.context + ')').join('; ') || 'none'}

MY OWN WORDS (weave these in verbatim if provided):
${[angle, proof].filter(Boolean).join('\n') || 'None provided — write a complete, publish-ready operator synthesis grounded in public AI product principles (prototypes, pass/fail evals, human checks, adoption). Do NOT fill the post with repetitive [bracket] placeholders and do NOT invent private stories or metrics.'}

HOOK TECHNIQUES TO USE, one per hook, in this order:
${techBlock}

FORMAT: ${format === 'runbook' ? 'Builder runbook: 1 crisp framing sentence, 3-5 numbered steps ("1. Short title" + "↳ Concrete action and AI-era check"), a two-line closer, a credit line, one question.' : format === 'thesis' ? 'Sharp thesis: no numbered list. Two short paragraphs (the claim, why it matters now), 3 bullets on what changes in practice, a two-line closer, a credit line, one question.' : format === 'story' ? 'Story: crisp opening scene or principle, connection to the source\'s point, 3 concrete bullets, a two-line closer, a credit line, one question.' : 'Teardown: 1 crisp framing sentence, 3-5 numbered points ("1. Short title" + "↳ Concrete contrast between the old habit and the AI-era product move"), a two-line closer, a credit line, one question.'}

HARD RULES:
1. Each hook: exactly 2 lines, total <= 200 characters, follows its technique, contains a concrete name or number when the technique calls for one.
2. NEVER output repetitive [bracket] placeholders under bullet points. The post must read as ready to publish immediately.
3. Never use these words: outlier, multiplier, baseline, HarvestAPI, z-score, rarity, delve, tapestry, testament, game-changer, unlock, leverage, seamless, cutting-edge, thrilled to announce. Never mention engagement multiples or how the post was found.
4. Never invent private customer quotes, revenue/ARR, usage metrics (MAU/DAU), quotas, CSAT, or internal Google information. Public facts and general AI product principles only.
5. Credit line in the body: "Credit to ${creator} for the original post. Link in the first comment."
6. End with one specific question. No emoji footer, no hashtags wall.

Return JSON only: {"hooks":[{"technique":"<technique id>","text":"line 1\\nline 2"}],"body":"...","comment":"first comment: credit + link + one-line CTA"}`;
  }
  function parseJsonLoose(raw) {
    const cleaned = String(raw || '').replace(/```json\s*|```/gi, '').trim();
    try { return JSON.parse(cleaned); } catch (_) {}
    const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('Gemini returned non-JSON text');
  }
  async function draftWithGemini(ctx, key, model) {
    const prompt = geminiPrompt(ctx);
    let parsed, usedModel = model;
    if (cfg.callGemini) {
      const res = await cfg.callGemini({ key, prompt, temperature: 0.5 });
      parsed = res.parsed; usedModel = res.model || model;
    } else {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.5, responseMimeType: 'application/json' } }) });
      if (!r.ok) throw new Error(`Gemini HTTP ${r.status}: ${(await r.text()).slice(0, 140)}`);
      const j = await r.json();
      const parts = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought);
      const raw = (parts.length ? parts : (j.candidates?.[0]?.content?.parts || [])).map(p => p.text || '').join('');
      parsed = parseJsonLoose(raw);
    }
    const hooks = Array.isArray(parsed.hooks) ? parsed.hooks.map(h => (typeof h === 'string' ? { technique: null, text: scrub(h).trim().slice(0, 210) } : { technique: ORDER.includes(h.technique) ? h.technique : null, text: scrub(String(h.text || '')).trim().slice(0, 210) })).filter(h => h.text) : [];
    return { model: usedModel, hooks, body: typeof parsed.body === 'string' ? scrub(parsed.body) : '', comment: typeof parsed.comment === 'string' ? scrub(parsed.comment) : '' };
  }

  // ------------------------------------------------------------------ UI
  let cfg = { esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]), toast: () => {}, getKey: () => '', resolveModel: null, callGemini: null, openKeyBar: null, onDraft: null, dayNames: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] };
  let selected = null, extracted = null, lastDraft = null, allItems = [], activeFunnelFilter = 'all';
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
    const re = $('cv-regen'); if (re) re.onclick = () => { if (lastDraft) { lastDraft.hooks = regenHooks(); renderDraft(lastDraft); } };
    document.querySelectorAll('[data-cv-funnel]').forEach(btn => { btn.onclick = () => setFunnelFilter(btn.dataset.cvFunnel); });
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
    selected = item; extracted = extract(item); lastDraft = null;
    renderCards(allItems); renderWhy(); const form = $('cv-step3'); if (form) form.classList.toggle('hidden', !extracted.usable); const d = $('cv-draft'); if (d) { d.innerHTML = ''; d.classList.add('hidden'); }
    const fmt = $('cv-format'); if (fmt) fmt.value = 'auto'; const techSel = $('cv-technique'); if (techSel) techSel.value = 'source';
    const why = $('cv-why'); if (why) why.scrollIntoView({ behavior: 'smooth', block: 'start' });
    cfg.toast(extracted.usable ? `Loaded ${item.creator}'s post. Add your angle in step 3, then write the draft.` : `${item.creator}'s post has too little text to rebuild from.`);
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
  function regenHooks() { const techs = chosenTechniques(); return generateHooks({ techniques: techs, ex: extracted, angle: ($('cv-angle') || {}).value || '', proof: ($('cv-proof') || {}).value || '', creator: selected.creator }); }
  async function runDraft(requireGemini = false) {
    if (!extracted) { cfg.toast('Pick a post first.'); return; }
    const btn = $('cv-write'); const reBtn = $('cv-rewrite-gemini'); const status = $('cv-status');
    const angle = ($('cv-angle') || {}).value.trim(); const proof = ($('cv-proof') || {}).value.trim();
    const fmtPick = ($('cv-format') || {}).value || 'auto'; const format = fmtPick === 'auto' ? suggestFormat(extracted) : fmtPick;
    const dayIdx = Number(($('cv-day') || {}).value || 0);
    const weekIdx = Number(($('cv-week') || {}).value || 0);
    const key = cfg.getKey ? cfg.getKey() : '';
    if (requireGemini && !key) {
      if (cfg.openKeyBar) cfg.openKeyBar();
      if (status) status.textContent = 'Paste your free Google AI Studio key above, then click Rewrite with Gemini.';
      cfg.toast('Paste your free Gemini key right above to rewrite with Gemini.');
      return;
    }
    let hooks = generateHooks({ techniques: chosenTechniques(), ex: extracted, angle, proof, creator: selected.creator });
    const techs = hooks.map(h => h.technique);
    let body = buildBody({ format, ex: extracted, angle, proof, creator: selected.creator });
    let comment = buildComment({ creator: selected.creator, url: selected.url, goal: classifyGoal(selected) });
    let mode = 'local', gemErr = '';
    if (key && (cfg.callGemini || cfg.resolveModel)) {
      try {
        if (btn) { btn.disabled = true; btn.textContent = 'Writing with Gemini…'; }
        if (reBtn) { reBtn.disabled = true; reBtn.textContent = 'Writing with Gemini…'; }
        if (status) status.textContent = 'Gemini is drafting with the technique brief and your own words…';
        const model = cfg.callGemini ? 'gemini-2.5-flash' : await cfg.resolveModel(key);
        const exemplarMap = {}; techs.forEach(id => { exemplarMap[id] = exemplars(id, 4, selected.creator); });
        const g = await draftWithGemini({ ex: extracted, creator: selected.creator, url: selected.url, format, techIds: techs, angle, proof, exemplarMap }, key, model);
        const good = g.hooks.map((h, i) => ({ technique: h.technique || techs[i] || techs[0], text: h.text })).map(h => ({ ...h, score: scoreHook(h.text, h.technique) })).filter(h => h.score.score >= 70);
        if (good.length) hooks = good.concat(hooks.filter(h => !good.some(g2 => g2.technique === h.technique))).slice(0, 3);
        if (g.body) body = g.body; if (g.comment) comment = g.comment; mode = g.model || model;
      } catch (e) { gemErr = String(e && e.message || e).slice(0, 140); }
      finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Write the draft'; }
        if (reBtn) { reBtn.disabled = false; reBtn.textContent = 'Rewrite with Gemini'; }
      }
    }
    const myWords = [angle, proof].filter(Boolean).join(' — ');
    lastDraft = { hooks, body, comment, format, dayIdx, weekIdx, mode, technique: techs[0], selectedHook: 0, myWords };
    renderDraft(lastDraft);
    if (status) {
      if (mode !== 'local') status.textContent = `Drafted with ${mode}. Every hook was checked against its technique, and you can edit any line directly below.`;
      else if (gemErr) status.textContent = `Gemini error (${gemErr}) — showing the publish-ready local draft below.`;
      else status.textContent = 'Drafted in your AI-era operator voice (zero per-bullet brackets). Tweak or send straight to your Publishing Desk.';
    }
  }
  function renderQaStripHtml(d) {
    const esc = cfg.esc;
    const post = toPost(d, d.selectedHook || 0);
    const qa = qaPost(post);
    const hasBr = /\[[^\]]+\]/.test(d.body);
    return qa.map(c => `<span class="px-2 py-1 rounded border border-[var(--border)] ${c.ok ? 'bg-[var(--secondary)]' : ''}">${c.ok ? '✓' : '!'} ${esc(c.label)}</span>`).join('') +
      `<span class="px-2 py-1 rounded border border-[var(--border)] ${hasBr ? '' : 'bg-[var(--secondary)]'}">${hasBr ? '! 1 optional personal-take prompt (fill or click "Publish as-is")' : '✓ Ready to publish (0 brackets)'}</span>`;
  }
  function renderDraft(d) {
    const box = $('cv-draft'); if (!box) return; const esc = cfg.esc; box.classList.remove('hidden');
    const selIdx = Number(d.selectedHook || 0);
    const activeHookObj = d.hooks[selIdx] || d.hooks[0] || { text: '', technique: d.technique };
    const slotLabel = () => {
      const w = Number(($('cv-week') || {}).value ?? d.weekIdx ?? 0);
      const day = Number(($('cv-day') || {}).value ?? d.dayIdx ?? 0);
      return `Wk ${w + 1} · ${cfg.dayNames[day] || 'Monday'}`;
    };
    const hasOptionalBracket = /\[[^\]]+\]/.test(d.body);
    box.innerHTML = `
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h3 class="text-base font-bold">4. Preview &amp; send to Publishing Desk <span class="text-xs font-normal text-[var(--muted-foreground)]">(tweak here or finish in Tab 1)</span></h3>
        <span id="cv-draft-slot-meta" class="text-xs text-[var(--muted-foreground)]">${esc(({ teardown: 'Teardown', runbook: 'Runbook', thesis: 'Thesis', story: 'Story' })[d.format])} · Target: ${esc(slotLabel())}${d.mode && d.mode !== 'local' ? ` · via ${esc(d.mode)}` : ''}</span>
      </div>
      <div class="space-y-2">${d.hooks.map((h, i) => `
        <label data-cv-hook-card="${i}" class="block p-2.5 rounded-lg border ${i === selIdx ? 'border-[var(--primary)] bg-[var(--secondary)]' : 'border-[var(--border)]'} text-xs cursor-pointer">
          <div class="flex flex-wrap justify-between gap-2 text-[var(--muted-foreground)] mb-1"><span><input type="radio" name="cv-hook" value="${i}" ${i === selIdx ? 'checked' : ''} class="mr-1.5 accent-[var(--primary)]" />Hook ${i + 1}: ${esc(TECHNIQUES[h.technique] ? TECHNIQUES[h.technique].name : 'Technique')}</span><span data-cv-hook-meta="${i}">${h.score.score}% · ${h.text.length}/210</span></div>
          <div data-cv-hook-preview="${i}" class="whitespace-pre-wrap text-sm">${esc(h.text)}</div>
          <div class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--muted-foreground)]">${h.score.checks.map(c => `<span>${c.ok ? '✓' : '!'} ${esc(c.label)}</span>`).join('')}</div>
        </label>`).join('')}</div>
      <label class="block text-xs">
        <span class="flex justify-between font-semibold mb-1"><span>Edit active hook (2 lines, ≤210 chars)</span><span id="cv-draft-hook-count" class="font-mono text-[var(--muted-foreground)]">${activeHookObj.text.length}/210</span></span>
        <textarea id="cv-draft-hook" data-cv-hook-edit rows="3" class="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 text-sm">${esc(activeHookObj.text)}</textarea>
      </label>
      <label class="block text-xs">
        <span class="block font-semibold mb-1">Edit post body</span>
        <textarea id="cv-draft-body" data-cv-body rows="12" class="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-3 text-sm leading-relaxed">${esc(d.body)}</textarea>
      </label>
      <label class="block text-xs">
        <span class="block font-semibold mb-1">Edit first comment (creator credit + goal CTA)</span>
        <textarea id="cv-draft-comment" rows="2" class="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs leading-relaxed">${esc(d.comment)}</textarea>
      </label>
      <div id="cv-draft-qa" class="flex flex-wrap gap-2 text-xs">${renderQaStripHtml(d)}</div>
      <div class="flex flex-wrap gap-2">
        <button type="button" id="cv-load" class="px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-foreground)] text-xs font-bold">Send to ${esc(slotLabel())} on Publishing Desk →</button>
        ${hasOptionalBracket ? '<button type="button" id="cv-strip-brackets" class="px-3 py-2 rounded-lg border border-[#1F5E46] bg-[#E8F5EE] text-[#1F5E46] text-xs font-bold">Publish as-is (remove optional bracket)</button>' : ''}
        <button type="button" id="cv-rewrite-gemini" class="px-3.5 py-2 rounded-lg border border-[var(--primary)] text-[var(--primary)] text-xs font-bold">Rewrite with Gemini</button>
        <button type="button" id="cv-regen" class="px-3.5 py-2 rounded-lg border border-[var(--border)] text-xs font-semibold">New hooks</button>
        <button type="button" id="cv-copy" class="px-3.5 py-2 rounded-lg border border-[var(--border)] text-xs font-semibold">Copy the post</button>
      </div>`;
    const hookInput = $('cv-draft-hook');
    const bodyInput = $('cv-draft-body');
    const commentInput = $('cv-draft-comment');
    const qaBox = $('cv-draft-qa');
    const refreshQa = () => { if (qaBox) qaBox.innerHTML = renderQaStripHtml(d); };
    const stripBtn = $('cv-strip-brackets');
    if (stripBtn) {
      stripBtn.onclick = () => {
        d.body = d.body.replace(/(?<!["'“])\[[^\]\n]{3,160}\](?!["'”])/g, '').replace(/\n{3,}/g, '\n\n').trim();
        if (bodyInput) bodyInput.value = d.body;
        stripBtn.remove();
        refreshQa();
        cfg.toast('✓ Removed optional prompt — draft is ready to publish!');
      };
    }
    box.querySelectorAll('input[name="cv-hook"]').forEach(r => r.onchange = () => {
      d.selectedHook = Number(r.value);
      const cur = d.hooks[d.selectedHook] || d.hooks[0];
      if (hookInput && cur) hookInput.value = cur.text;
      const cnt = $('cv-draft-hook-count'); if (cnt && cur) cnt.textContent = `${cur.text.length}/210`;
      box.querySelectorAll('[data-cv-hook-card]').forEach(card => {
        const active = Number(card.dataset.cvHookCard) === d.selectedHook;
        card.className = `block p-2.5 rounded-lg border ${active ? 'border-[var(--primary)] bg-[var(--secondary)]' : 'border-[var(--border)]'} text-xs cursor-pointer`;
      });
      refreshQa();
    });
    if (hookInput) hookInput.addEventListener('input', () => {
      const idx = d.selectedHook || 0;
      const tech = d.hooks[idx] ? d.hooks[idx].technique : d.technique;
      d.hooks[idx] = { technique: tech, text: hookInput.value, score: scoreHook(hookInput.value, tech) };
      const cnt = $('cv-draft-hook-count'); if (cnt) cnt.textContent = `${hookInput.value.length}/210`;
      const prev = box.querySelector(`[data-cv-hook-preview="${idx}"]`); if (prev) prev.textContent = hookInput.value;
      const meta = box.querySelector(`[data-cv-hook-meta="${idx}"]`); if (meta) meta.textContent = `${d.hooks[idx].score.score}% · ${hookInput.value.length}/210`;
      refreshQa();
    });
    if (bodyInput) bodyInput.addEventListener('input', () => { d.body = bodyInput.value; refreshQa(); });
    if (commentInput) commentInput.addEventListener('input', () => { d.comment = commentInput.value; refreshQa(); });
    $('cv-load').onclick = () => {
      const liveDay = Number(($('cv-day') || {}).value ?? d.dayIdx ?? 0);
      const liveWeek = Number(($('cv-week') || {}).value ?? d.weekIdx ?? 0);
      d.dayIdx = liveDay;
      d.weekIdx = liveWeek;
      const p = toPost(d, d.selectedHook || 0);
      if (cfg.onDraft) cfg.onDraft(p, liveDay, liveWeek);
    };
    $('cv-rewrite-gemini').onclick = () => runDraft(true);
    $('cv-regen').onclick = () => { d.hooks = regenHooks(); d.selectedHook = 0; renderDraft(d); };
    $('cv-copy').onclick = async () => { const p = toPost(d, d.selectedHook || 0); try { await navigator.clipboard.writeText(`${p.hooks[p.selectedHook]}\n\n${p.body}`); cfg.toast('Copied the post.'); } catch { cfg.toast('Copy failed. Select the text and copy it.'); } };
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function toPost(d, selectedHook) {
    const label = ({ teardown: 'Teardown', runbook: 'Runbook', thesis: 'Thesis', story: 'Story' })[d.format] || 'Post';
    return { day: cfg.dayNames[d.dayIdx], archetype: d.format === 'story' ? 'thesis' : d.format, track: `${label}, inspired by ${selected.creator}`, isGrowth: true, credit: selected.creator, creditUrl: selected.url || '', title: `${extracted.topic} (inspired by ${selected.creator})`, selectedHook: selectedHook || 0, hooks: d.hooks.map(h => h.text), hookTechniques: d.hooks.map(h => h.technique), technique: d.hooks[selectedHook || 0] ? d.hooks[selectedHook || 0].technique : d.technique, body: d.body, comment: d.comment, sourceId: selected.id, myWords: d.myWords || '', voiceMode: d.myWords ? 'blend' : 'signal' };
  }

  return { TECHNIQUES, detect, setCorpus, stats, exemplars, extract, suggestFormat, applicable, generateHooks, scoreHook, buildBody, buildComment, scrub, findJargon, findBanned, qaPost, geminiPrompt, parseJsonLoose, init, renderCards, select, humanX };
})();
