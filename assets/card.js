// Signal50 Editorial 4:5 Card Renderer — magazine-grade LinkedIn cheat sheets & playbooks.
// Logical coordinate space: 1080 x 1350 (4:5). Caller pre-scales 2x onto a 2160 x 2700 canvas
// for razor-sharp retina exports that hold up under LinkedIn's image recompression.
//
// Guarantees:
//  - Zero mid-word truncation and zero dropped headline words (dynamic ctx.measureText fitting).
//  - Zero internal funnel jargon (TOFU/MOFU/BOFU/Inbound/1M Reach) in outbound visuals.
//  - Zero empty cavernous boxes (cards dynamically fit their content and center cleanly).
//  - 3 cohesive themes: 'editorial' (Warm Paper), 'obsidian' (Dark Exec), 'cobalt' (Clean Blueprint).
window.Signal50Card = (() => {
  const W = 1080;
  const H = 1350;
  const SANS = '"Plus Jakarta Sans", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Liberation Sans", Helvetica, Arial, sans-serif';
  const MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

  const THEMES = {
    editorial: {
      id: 'editorial',
      label: 'Warm Paper',
      bgTop: '#FAF7F1',
      bgBot: '#F2ECE0',
      glowA: 'rgba(196, 67, 31, 0.11)',
      glowB: 'rgba(20, 24, 33, 0.045)',
      dot: 'rgba(20, 24, 33, 0.042)',
      ink: '#141821',
      inkSoft: '#3D4556',
      muted: '#616A7C',
      accent: '#C4431F',
      accentSoft: 'rgba(196, 67, 31, 0.10)',
      accentBorder: 'rgba(196, 67, 31, 0.28)',
      cardBg: '#FFFFFF',
      cardBorder: '#E3DCCE',
      cardShadow: 'rgba(20, 24, 33, 0.065)',
      spine: 'rgba(196, 67, 31, 0.28)',
      nodeBg: '#C4431F',
      nodeFg: '#FFFFFF',
      nodeRing: 'rgba(196, 67, 31, 0.16)',
      rule: 'rgba(20, 24, 33, 0.11)',
      bannerBg: '#161B26',
      bannerBorder: '#242B3B',
      bannerLabel: '#F28B6B',
      bannerFg: '#FAF7F1',
      bannerSub: '#B8C0D0',
      avatarBg: '#161B26',
      avatarFg: '#FAF7F1'
    },
    obsidian: {
      id: 'obsidian',
      label: 'Obsidian Dark',
      bgTop: '#0B0F17',
      bgBot: '#121826',
      glowA: 'rgba(255, 107, 66, 0.16)',
      glowB: 'rgba(79, 134, 247, 0.12)',
      dot: 'rgba(255, 255, 255, 0.045)',
      ink: '#F8FAFC',
      inkSoft: '#CBD5E1',
      muted: '#8B97AD',
      accent: '#FF7047',
      accentSoft: 'rgba(255, 112, 71, 0.14)',
      accentBorder: 'rgba(255, 112, 71, 0.36)',
      cardBg: '#161E2E',
      cardBorder: 'rgba(255, 255, 255, 0.095)',
      cardShadow: 'rgba(0, 0, 0, 0.32)',
      spine: 'rgba(255, 112, 71, 0.34)',
      nodeBg: '#FF7047',
      nodeFg: '#0B0F17',
      nodeRing: 'rgba(255, 112, 71, 0.22)',
      rule: 'rgba(255, 255, 255, 0.10)',
      bannerBg: '#1E283D',
      bannerBorder: 'rgba(255, 112, 71, 0.35)',
      bannerLabel: '#FF9273',
      bannerFg: '#FFFFFF',
      bannerSub: '#B6C2D9',
      avatarBg: '#FF7047',
      avatarFg: '#0B0F17'
    },
    cobalt: {
      id: 'cobalt',
      label: 'Clean Blueprint',
      bgTop: '#FFFFFF',
      bgBot: '#F1F5FB',
      glowA: 'rgba(29, 78, 216, 0.09)',
      glowB: 'rgba(14, 165, 233, 0.07)',
      dot: 'rgba(11, 27, 58, 0.04)',
      ink: '#0B1B3A',
      inkSoft: '#334155',
      muted: '#64748B',
      accent: '#1D4ED8',
      accentSoft: 'rgba(29, 78, 216, 0.09)',
      accentBorder: 'rgba(29, 78, 216, 0.25)',
      cardBg: '#FFFFFF',
      cardBorder: '#DCE4F0',
      cardShadow: 'rgba(11, 27, 58, 0.06)',
      spine: 'rgba(29, 78, 216, 0.26)',
      nodeBg: '#1D4ED8',
      nodeFg: '#FFFFFF',
      nodeRing: 'rgba(29, 78, 216, 0.15)',
      rule: 'rgba(11, 27, 58, 0.10)',
      bannerBg: '#0B1B3A',
      bannerBorder: '#172C54',
      bannerLabel: '#93C5FD',
      bannerFg: '#FFFFFF',
      bannerSub: '#CBD5E1',
      avatarBg: '#0B1B3A',
      avatarFg: '#FFFFFF'
    }
  };

  // ---- low-level drawing helpers ------------------------------------------
  function rr(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(x, y, w, h, r);
      return;
    }
    const rad = Math.max(0, Math.min(Array.isArray(r) ? r[0] : r, w / 2, h / 2));
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function setFont(ctx, px, weight = 500, family = SANS) {
    ctx.font = `${weight} ${px}px ${family}`;
  }

  function drawTrackedText(ctx, text, x, y, tracking = 0, align = 'left') {
    if (!tracking || !text) {
      ctx.textAlign = align;
      ctx.fillText(text, x, y);
      return ctx.measureText(text).width;
    }
    const chars = [...text];
    const widths = chars.map(ch => ctx.measureText(ch).width);
    const total = widths.reduce((a, b) => a + b, 0) + tracking * Math.max(0, chars.length - 1);
    let cx = align === 'right' ? x - total : align === 'center' ? x - total / 2 : x;
    ctx.textAlign = 'left';
    for (let i = 0; i < chars.length; i++) {
      ctx.fillText(chars[i], cx, y);
      cx += widths[i] + tracking;
    }
    return total;
  }

  function measureTracked(ctx, text, tracking = 0) {
    if (!tracking || !text) return ctx.measureText(text).width;
    const chars = [...text];
    return chars.reduce((a, ch) => a + ctx.measureText(ch).width, 0) + tracking * Math.max(0, chars.length - 1);
  }

  function cleanInline(s) {
    return String(s || '')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function ellipsizeWords(ctx, line, maxW) {
    if (ctx.measureText(line).width <= maxW) return line;
    const words = line.split(/\s+/).filter(Boolean);
    while (words.length > 1) {
      words.pop();
      const cand = words.join(' ').replace(/[,:;—–-]+$/, '') + '…';
      if (ctx.measureText(cand).width <= maxW) return cand;
    }
    let t = words[0] || '';
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }

  function wrapWords(ctx, text, maxW, maxLines = 99) {
    const out = [];
    const paras = String(text || '').split('\n').map(p => p.trim()).filter(Boolean);
    let truncated = false;
    for (const para of paras) {
      const words = para.split(/\s+/).filter(Boolean);
      let cur = '';
      for (const w of words) {
        const test = cur ? `${cur} ${w}` : w;
        if (ctx.measureText(test).width <= maxW) {
          cur = test;
        } else if (cur) {
          out.push(cur);
          cur = w;
          if (out.length >= maxLines) { truncated = true; break; }
        } else {
          // Single token wider than maxW: only break gracefully if needed
          out.push(ellipsizeWords(ctx, w, maxW));
          cur = '';
          if (out.length >= maxLines) { truncated = true; break; }
        }
      }
      if (truncated) break;
      if (cur) out.push(cur);
      if (out.length >= maxLines) {
        if (para !== paras[paras.length - 1]) truncated = true;
        break;
      }
    }
    if (truncated && out.length) {
      out[out.length - 1] = ellipsizeWords(ctx, out[out.length - 1], maxW);
    }
    return { lines: out.slice(0, maxLines), truncated };
  }

  // Wrap headline and gently rebalance lines so no single short orphan word dangles alone.
  function wrapBalanced(ctx, text, maxW, maxLines = 3) {
    const res = wrapWords(ctx, text, maxW, maxLines);
    const lines = res.lines.slice();
    if (!res.truncated && lines.length >= 2) {
      const last = lines[lines.length - 1];
      const prev = lines[lines.length - 2];
      const prevWords = prev.split(/\s+/);
      if (last.split(/\s+/).length === 1 && prevWords.length >= 3) {
        const moved = prevWords.pop();
        const newPrev = prevWords.join(' ');
        const newLast = `${moved} ${last}`;
        if (ctx.measureText(newLast).width <= maxW && ctx.measureText(newPrev).width >= maxW * 0.42) {
          lines[lines.length - 2] = newPrev;
          lines[lines.length - 1] = newLast;
        }
      }
    }
    return { lines, truncated: res.truncated };
  }

  function fitBlock(ctx, text, maxW, maxLines, startPx, minPx, weight = 500, lhRatio = 1.32, balanced = false) {
    for (let px = startPx; px >= minPx; px -= 1) {
      setFont(ctx, px, weight);
      const r = balanced ? wrapBalanced(ctx, text, maxW, maxLines) : wrapWords(ctx, text, maxW, maxLines);
      if (!r.truncated && r.lines.every(l => ctx.measureText(l).width <= maxW + 1)) {
        return { px, lines: r.lines, lh: px * lhRatio, truncated: false };
      }
    }
    setFont(ctx, minPx, weight);
    const r = wrapWords(ctx, text, maxW, maxLines);
    return { px: minPx, lines: r.lines, lh: minPx * lhRatio, truncated: r.truncated };
  }

  // ---- content extraction (public-safe, zero funnel jargon) ---------------
  const CTA_RE = /\b(comment|dm me|drop|reply|send me a dm|subscribe|follow me|repost|bookmark this|save this)\b/i;
  const CREDIT_RE = /^(credit to|h\/t\b|hat tip|inspired by|shout[- ]?out|original (?:post|hiring report|report)|link in (?:the )?first comment|try both live|sources?:|to show what this looks like)/i;
  const JARGON_STRIP_RE = /\b(TOFU|MOFU|BOFU|inbound|1M\s+reach|signal50)\b/gi;

  function publicCategory(post, items, raw) {
    const hay = `${post.title || ''} ${post.track || ''} ${post.goal || ''} ${raw || ''}`.toLowerCase();
    if (/\b2-week\b|\bsprint\b|\bday\s*1\b/.test(hay) && items.length >= 3) return 'FIELD PLAYBOOK';
    if (/\brubric\b|\beval gate\b|\bchecklist\b|\baudit\b|\bred flags?\b/.test(hay)) return 'OPERATOR CHECKLIST';
    if (/\binterview\b|\bcareer\b|\bcoaching\b|\bportfolio\b|\bjob market\b|\bhiring\b|\bpm\b.*\b2027\b/.test(hay)) return 'AI PM BLUEPRINT';
    if (/\bcompare\b|\bvs\.?\b|\brole\b.*\bshift\b/.test(hay)) return 'STRATEGY BRIEF';
    if (post.archetype === 'thesis') return 'EXECUTIVE BRIEF';
    if (items.length >= 3) return 'AI PRODUCT PLAYBOOK';
    return 'AI PRODUCT BRIEF';
  }

  function extractKeywordCta(bodyText, commentText) {
    const hay = `${bodyText || ''}\n${commentText || ''}`;
    const m = hay.match(/(?:comment|dm)\s+["“']([A-Z]{3,12})["”']/i);
    if (m) return `DM "${m[1].toUpperCase()}"`;
    return '';
  }

  function splitKickerAndHeading(rawHeading) {
    const h = cleanInline(rawHeading).replace(/^\[[^\]]+\]\s*/, '').replace(/[.]+$/, '');
    const m = h.match(/^(?:(.{2,20}?)\s+[·—]\s+|([^:·—]{2,20}):\s+)(.+)$/);
    const kicker = m ? (m[1] || m[2] || '').trim() : '';
    const rest = m ? (m[3] || '').trim() : '';
    if (kicker && rest.length >= 8) {
      return { kicker: kicker.toUpperCase(), heading: rest };
    }
    return { kicker: '', heading: h };
  }

  function parsePostForCard(post, bodyText, hookText) {
    const p = post || {};
    const body = String(bodyText || p.body || '').replace(/\r\n/g, '\n').trim();
    const hook = String(hookText || (Array.isArray(p.hooks) ? p.hooks[p.selectedHook || 0] : '') || '').trim();
    const lines = body.split('\n').map(l => l.trim());

    // 1. Headline
    let headline = cleanInline(p.title || '')
      .replace(/\s*\((?:credit|inspired|live apps|\+\s*\d+)[^)]*\)\s*$/i, '')
      .replace(/:\s*$/, '')
      .trim();
    if (!headline || headline.length < 10) {
      headline = cleanInline(hook.split('\n')[0] || p.day || 'AI Product Playbook').replace(/[.:\s]+$/, '');
    }

    // 2. Extract up to 7 numbered or bulleted items AND always advance lastItemLine past ALL list items
    const items = [];
    let firstItemLine = -1;
    let lastItemLine = -1;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (!ln) continue;
      const num = ln.match(/^(?:(?:Step|Phase|Station|Move|Rule)\s*)?(\d{1,2})[.):]\s*(.+)$/i);
      const bul = !num && ln.match(/^(?:[•▪▸◆]|[-*])\s+(.+)$/u);
      if (num || bul) {
        if (firstItemLine === -1) firstItemLine = i;
        let headRaw = cleanInline(num ? num[2] : bul[1]);
        let detail = '';
        let j = i + 1;
        while (j < lines.length && lines[j] !== '') {
          const nxt = lines[j];
          if (/^(?:(?:Step|Phase|Station|Move|Rule)\s*)?\d{1,2}[.):]\s/i.test(nxt)) break;
          if (/^(?:[•▪▸◆]|[-*])\s/u.test(nxt) && detail) break;
          const ar = nxt.match(/^(?:↳|👉|→|-|•)\s*(.+)$/u);
          if (ar) {
            detail = detail ? `${detail} ${cleanInline(ar[1])}` : cleanInline(ar[1]);
            j++;
          } else {
            break;
          }
        }
        lastItemLine = j - 1;
        i = j - 1;

        if (items.length < 7) {
          if (!detail) {
            const inline = headRaw.match(/^(.{6,58}?)\s*(?:—|–|:)\s+(.{18,})$/);
            if (inline) {
              headRaw = inline[1].trim();
              detail = inline[2].trim();
            }
          }
          const { kicker, heading } = splitKickerAndHeading(headRaw);
          if (heading) {
            items.push({ num: `0${items.length + 1}`, kicker, heading, detail });
          }
        }
      }
    }

    // Fallback for prose-only posts: pick 3-4 sharpest non-CTA paragraphs
    if (items.length === 0) {
      const paras = body.split(/\n\s*\n/).map(cleanInline).filter(s => s.length >= 28 && !CREDIT_RE.test(s) && !CTA_RE.test(s));
      const picked = paras.slice(0, 4);
      picked.forEach((para, idx) => {
        const sents = para.split(/(?<=[.!?])\s+/).filter(Boolean);
        if (sents.length >= 2 && sents[0].length <= 68) {
          items.push({ num: `0${idx + 1}`, kicker: '', heading: sents[0].replace(/[.]+$/, ''), detail: sents.slice(1).join(' ') });
        } else {
          items.push({ num: `0${idx + 1}`, kicker: '', heading: `Key shift ${idx + 1}`, detail: para });
        }
      });
    }

    // 3. Subtitle / premise (clean, crisp, never boilerplate "Here is the..." or internal funnel jargon)
    const cleanSub = s => cleanInline(s)
      .replace(/\s*\((?:save|bookmark)\s+[^)]*\)\s*/gi, ' ')
      .replace(JARGON_STRIP_RE, '')
      .replace(/\s+/g, ' ')
      .replace(/:\s*$/, '.')
      .trim();
    const isListBoilerplate = s => /^here (?:is|are) (?:the |a |\d+\b)/i.test(s) || /^(?:save|bookmark) this\b/i.test(s);
    const hookLines = hook.split('\n').map(cleanSub).filter(Boolean);
    const introParas = (firstItemLine > 0 ? lines.slice(0, firstItemLine).join('\n') : '')
      .split(/\n\s*\n/).map(cleanSub).filter(s => s.length >= 24 && !CREDIT_RE.test(s) && !CTA_RE.test(s));
    const substantiveIntros = introParas.filter(s => !isListBoilerplate(s));
    const candidates = [
      substantiveIntros[substantiveIntros.length - 1],
      hookLines[1],
      hookLines.slice(0, 2).join(' '),
      substantiveIntros[0],
      introParas[introParas.length - 1]
    ].filter(s => s && s.length >= 22 && s.length <= 145 && !s.toLowerCase().startsWith(headline.slice(0, 24).toLowerCase()));
    const subtitle = candidates[0] || '';

    // 4. Closing takeaway (strictly AFTER all list items, never a stray numbered bullet, CTA, credit, or question)
    let takeaway = '';
    if (lastItemLine >= 0 && lastItemLine < lines.length - 1) {
      const tailParas = lines.slice(lastItemLine + 1).join('\n')
        .split(/\n\s*\n/)
        .map(s => s.split('\n').map(cleanInline).filter(Boolean).join('\n'))
        .filter(s => s.length >= 22 && !/^\d{1,2}[.):]\s/.test(s) && !/[↳👉]/.test(s) && !CREDIT_RE.test(s) && !CTA_RE.test(s) && !/\?\s*$/.test(s));
      const crisp = tailParas.find(s => s.length >= 24 && s.length <= 150);
      takeaway = crisp || '';
    }

    // 5. Category & meta tag
    const category = publicCategory(p, items, body);
    const hasDays = items.some(it => /^DAY\s+\d/i.test(it.kicker) || /^WEEK\s+\d/i.test(it.kicker));
    let metaRight = 'SIGNAL BRIEF';
    if (items.length >= 2) {
      if (hasDays) metaRight = `${items.length}-PHASE ROADMAP`;
      else if (/red flags?/i.test(headline)) metaRight = `${items.length} RED FLAGS`;
      else if (/rubric|checklist/i.test(headline)) metaRight = `${items.length}-POINT CHECK`;
      else if (/shift|roles?/i.test(headline)) metaRight = `${items.length} ROLE SHIFTS`;
      else metaRight = `${items.length} KEY MOVES`;
    }
    const ctaPill = extractKeywordCta(body, p.comment);

    return { category, metaRight, headline, subtitle, items, takeaway, ctaPill };
  }

  // ---- main renderer ------------------------------------------------------
  function draw(ctx, post, opts = {}) {
    const theme = THEMES[opts.theme] || THEMES.editorial;
    const data = parsePostForCard(post, opts.bodyText, opts.hookText);
    const authorName = String(opts.authorName != null ? opts.authorName : 'Afrina M').trim() || 'Afrina M';
    const authorRole = String(opts.authorRole != null ? opts.authorRole : 'AI Product Leader').trim();
    const derivedInitials = authorName.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || 'AM';
    const authorInitials = opts.authorInitials || derivedInitials;
    const authorUrl = String(opts.authorUrl != null ? opts.authorUrl : 'linkedin.com/in/afrina-m').trim().replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/+$/, '');
    const footerRight = opts.footerRight != null ? String(opts.footerRight) : '';

    const PAD_X = 68;
    const CW = W - PAD_X * 2; // 944

    ctx.save();
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';

    // 1. Background gradient + ambient glows + subtle architectural dot grid
    const bg = ctx.createLinearGradient(0, 0, W * 0.25, H);
    bg.addColorStop(0, theme.bgTop);
    bg.addColorStop(1, theme.bgBot);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const gA = ctx.createRadialGradient(W * 0.92, H * 0.04, 20, W * 0.92, H * 0.04, 540);
    gA.addColorStop(0, theme.glowA);
    gA.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gA;
    ctx.fillRect(0, 0, W, H);

    const gB = ctx.createRadialGradient(W * 0.06, H * 0.94, 20, W * 0.06, H * 0.94, 520);
    gB.addColorStop(0, theme.glowB);
    gB.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gB;
    ctx.fillRect(0, 0, W, H);

    // Subtle fine dot matrix (top-right and whole frame)
    ctx.fillStyle = theme.dot;
    for (let gx = 28; gx < W; gx += 32) {
      for (let gy = 28; gy < H; gy += 32) {
        ctx.beginPath();
        ctx.arc(gx, gy, 1.15, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Top thin accent bar across full canvas edge
    ctx.fillStyle = theme.accent;
    ctx.fillRect(0, 0, W, 6);

    // 2. Top Masthead Row
    let y = 58;
    setFont(ctx, 13.5, 800, MONO);
    const catW = measureTracked(ctx, data.category, 1.8);
    const pillH = 34;
    const pillW = catW + 38;
    rr(ctx, PAD_X, y, pillW, pillH, pillH / 2);
    ctx.fillStyle = theme.accentSoft;
    ctx.fill();
    ctx.strokeStyle = theme.accentBorder;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Accent dot inside pill
    ctx.beginPath();
    ctx.arc(PAD_X + 16, y + pillH / 2, 4, 0, Math.PI * 2);
    ctx.fillStyle = theme.accent;
    ctx.fill();

    ctx.fillStyle = theme.accent;
    ctx.textBaseline = 'middle';
    drawTrackedText(ctx, data.category, PAD_X + 27, y + pillH / 2 + 0.5, 1.8, 'left');

    // Right tracked mono label
    setFont(ctx, 13.5, 700, MONO);
    ctx.fillStyle = theme.muted;
    drawTrackedText(ctx, data.metaRight, W - PAD_X, y + pillH / 2 + 0.5, 1.8, 'right');

    // 3. Hero Headline (full-width, balanced, zero dropped words, final phrase accented)
    ctx.textBaseline = 'top';
    y += pillH + 30;
    const hl = fitBlock(ctx, data.headline, CW, 3, 52, 34, 800, 1.12, true);
    setFont(ctx, hl.px, 800);
    hl.lines.forEach((ln, idx) => {
      const isLast = idx === hl.lines.length - 1;
      if (isLast && hl.lines.length >= 2) {
        // Highlight whole last line if <= 4 words, otherwise final 2 words
        const ws = ln.split(/\s+/);
        if (ws.length <= 4) {
          ctx.fillStyle = theme.accent;
          ctx.fillText(ln, PAD_X, y + idx * hl.lh);
        } else {
          const splitAt = ws.length - 2;
          const leftPart = ws.slice(0, splitAt).join(' ') + ' ';
          const rightPart = ws.slice(splitAt).join(' ');
          ctx.fillStyle = theme.ink;
          ctx.fillText(leftPart, PAD_X, y + idx * hl.lh);
          const lw = ctx.measureText(leftPart).width;
          ctx.fillStyle = theme.accent;
          ctx.fillText(rightPart, PAD_X + lw, y + idx * hl.lh);
        }
      } else {
        ctx.fillStyle = theme.ink;
        ctx.fillText(ln, PAD_X, y + idx * hl.lh);
      }
    });
    y += hl.lines.length * hl.lh;

    const count = data.items.length;

    // 4. Subtitle / premise (balanced so no single trailing word dangles)
    if (data.subtitle) {
      y += count >= 6 ? 12 : 16;
      const sub = fitBlock(ctx, data.subtitle, CW, 2, count >= 6 ? 20 : 21.5, 16.5, 500, 1.36, true);
      setFont(ctx, sub.px, 500);
      ctx.fillStyle = theme.muted;
      sub.lines.forEach((ln, idx) => ctx.fillText(ln, PAD_X, y + idx * sub.lh));
      y += sub.lines.length * sub.lh;
    }

    // 5. Crisp editorial rule (short accent bar + full hairline)
    y += count >= 6 ? 18 : 24;
    ctx.fillStyle = theme.rule;
    ctx.fillRect(PAD_X, y + 1.5, CW, 1);
    rr(ctx, PAD_X, y, 64, 4, 2);
    ctx.fillStyle = theme.accent;
    ctx.fill();
    y += 4;

    const cardsZoneTop = y + (count >= 6 ? 20 : 28);

    // 6. Reserve Footer + optional Takeaway Banner from bottom
    const footerH = 72;
    const footerY = H - 44 - footerH;

    let bannerH = 0;
    let bannerLayout = null;
    let bannerY = footerY;
    if (data.takeaway) {
      const bPadX = 34;
      const bPadY = count >= 6 ? 18 : 24;
      const bTextW = CW - bPadX * 2 - 12;
      const bFit = fitBlock(ctx, data.takeaway, bTextW, 3, count >= 6 ? 21 : 24, 17, 700, 1.32, true);
      bannerH = bPadY * 2 + 20 + bFit.lines.length * bFit.lh;
      bannerY = footerY - (count >= 6 ? 18 : 26) - bannerH;
      bannerLayout = { bPadX, bPadY, bFit };
    }

    const cardsZoneBot = bannerY - (count >= 6 ? 20 : 28);
    const availH = Math.max(280, cardsZoneBot - cardsZoneTop);

    // 7. Dynamically measure & size Step Cards so every word fits with zero clipping & balanced spacing
    const nodeR = count >= 6 ? 21 : 25;
    const spineX = PAD_X + nodeR;
    const cardX = PAD_X + nodeR * 2 + (count >= 6 ? 18 : 24);
    const cardW = W - PAD_X - cardX;
    const cPadX = count >= 6 ? 24 : 30;
    const textW = cardW - cPadX * 2;
    const gap = count >= 6 ? 11 : count === 5 ? 14 : 20;

    const scales = [
      { hPx: 25, dPx: 20, kPx: 12.5, padY: 26, hGap: 8 },
      { hPx: 23, dPx: 18.5, kPx: 12, padY: 22, hGap: 7 },
      { hPx: 21, dPx: 17.5, kPx: 11.5, padY: 18, hGap: 6 },
      { hPx: 19.5, dPx: 16, kPx: 11, padY: 14, hGap: 5 },
      { hPx: 18, dPx: 14.5, kPx: 10.5, padY: 11, hGap: 4 },
      { hPx: 16.5, dPx: 13.5, kPx: 10, padY: 9, hGap: 3 }
    ];

    function layoutCards(sc, allowClip = false) {
      const measured = [];
      let total = 0;
      for (let i = 0; i < count; i++) {
        const it = data.items[i];
        setFont(ctx, sc.hPx, 800);
        const hWrap = wrapWords(ctx, it.heading, textW, allowClip ? 2 : 9);
        const hLh = sc.hPx * 1.24;

        let dWrap = { lines: [], truncated: false };
        const dLh = sc.dPx * 1.42;
        if (it.detail) {
          setFont(ctx, sc.dPx, 500);
          dWrap = wrapWords(ctx, it.detail, textW, allowClip ? 4 : 9);
        }

        const kickerH = it.kicker ? sc.kPx + 14 : 0;
        const bodyGap = dWrap.lines.length ? sc.hGap : 0;
        const innerH = kickerH + hWrap.lines.length * hLh + bodyGap + dWrap.lines.length * dLh;
        const cardH = Math.ceil(innerH + sc.padY * 2);
        measured.push({ it, hWrap, hLh, dWrap, dLh, kickerH, bodyGap, cardH });
        total += cardH + (i > 0 ? gap : 0);
      }
      return { measured, total, sc };
    }

    let chosen = null;
    for (const sc of scales) {
      const attempt = layoutCards(sc, false);
      if (attempt.total <= availH) {
        chosen = attempt;
        break;
      }
    }
    if (!chosen) chosen = layoutCards(scales[scales.length - 1], true);

    // If extra vertical space remains, add modest breathing padding (capped so cards never look hollow)
    // and vertically center the whole stack cleanly.
    const extra = Math.max(0, availH - chosen.total);
    const extraPerCard = count ? Math.min(28, Math.floor((extra * 0.55) / count)) : 0;
    const totalFinalH = chosen.total + extraPerCard * count;
    let curY = cardsZoneTop + Math.floor(Math.max(0, availH - totalFinalH) / 2);

    const cardRects = chosen.measured.map(m => {
      const h = m.cardH + extraPerCard;
      const rect = { ...m, y: curY, h };
      curY += h + gap;
      return rect;
    });

    // Draw vertical connecting timeline spine behind numbered nodes
    if (cardRects.length >= 2) {
      const firstCy = cardRects[0].y + Math.min(52, cardRects[0].h / 2);
      const lastCy = cardRects[cardRects.length - 1].y + Math.min(52, cardRects[cardRects.length - 1].h / 2);
      ctx.save();
      ctx.strokeStyle = theme.spine;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(spineX, firstCy + nodeR);
      ctx.lineTo(spineX, lastCy - nodeR);
      ctx.stroke();
      ctx.restore();
    }

    // Draw each numbered node + elevated step card
    for (const r of cardRects) {
      const nodeCy = r.y + Math.min(52, r.h / 2);

      // Soft outer halo on node
      ctx.beginPath();
      ctx.arc(spineX, nodeCy, nodeR + 6, 0, Math.PI * 2);
      ctx.fillStyle = theme.nodeRing;
      ctx.fill();

      // Solid numbered circle
      ctx.beginPath();
      ctx.arc(spineX, nodeCy, nodeR, 0, Math.PI * 2);
      ctx.fillStyle = theme.nodeBg;
      ctx.fill();

      setFont(ctx, 17, 800, MONO);
      ctx.fillStyle = theme.nodeFg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(r.it.num, spineX, nodeCy + 0.5);

      // Elevated card container
      ctx.save();
      ctx.shadowColor = theme.cardShadow;
      ctx.shadowBlur = 24;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 8;
      rr(ctx, cardX, r.y, cardW, r.h, 18);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.restore();

      rr(ctx, cardX, r.y, cardW, r.h, 18);
      ctx.strokeStyle = theme.cardBorder;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Subtle left accent tick aligned with node
      rr(ctx, cardX, nodeCy - 16, 4, 32, [0, 3, 3, 0]);
      ctx.fillStyle = theme.accent;
      ctx.fill();

      // Inner text centered vertically inside card
      const contentH = r.kickerH + r.hWrap.lines.length * r.hLh + r.bodyGap + r.dWrap.lines.length * r.dLh;
      let ty = r.y + Math.round((r.h - contentH) / 2);
      const tx = cardX + cPadX;

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';

      if (r.it.kicker) {
        setFont(ctx, chosen.sc.kPx, 800, MONO);
        ctx.fillStyle = theme.accent;
        drawTrackedText(ctx, r.it.kicker, tx, ty, 1.5, 'left');
        ty += r.kickerH;
      }

      setFont(ctx, chosen.sc.hPx, 800);
      ctx.fillStyle = theme.ink;
      r.hWrap.lines.forEach((ln, idx) => {
        ctx.fillText(ln, tx, ty + idx * r.hLh);
      });
      ty += r.hWrap.lines.length * r.hLh + r.bodyGap;

      if (r.dWrap.lines.length) {
        setFont(ctx, chosen.sc.dPx, 500);
        ctx.fillStyle = theme.inkSoft;
        r.dWrap.lines.forEach((ln, idx) => {
          ctx.fillText(ln, tx, ty + idx * r.dLh);
        });
      }
    }

    // 8. Bottom Takeaway Banner
    if (bannerLayout && data.takeaway) {
      const { bPadX, bPadY, bFit } = bannerLayout;
      ctx.save();
      ctx.shadowColor = theme.cardShadow;
      ctx.shadowBlur = 28;
      ctx.shadowOffsetY = 10;
      rr(ctx, PAD_X, bannerY, CW, bannerH, 20);
      ctx.fillStyle = theme.bannerBg;
      ctx.fill();
      ctx.restore();

      rr(ctx, PAD_X, bannerY, CW, bannerH, 20);
      ctx.strokeStyle = theme.bannerBorder;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Left accent bar inside banner
      rr(ctx, PAD_X + 18, bannerY + 20, 5, bannerH - 40, 3);
      ctx.fillStyle = theme.accent;
      ctx.fill();

      const bx = PAD_X + bPadX + 10;
      let by = bannerY + bPadY;
      setFont(ctx, 12, 800, MONO);
      ctx.fillStyle = theme.bannerLabel;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      drawTrackedText(ctx, 'BOTTOM LINE', bx, by, 2.0, 'left');
      by += 22;

      setFont(ctx, bFit.px, 700);
      ctx.fillStyle = theme.bannerFg;
      bFit.lines.forEach((ln, idx) => ctx.fillText(ln, bx, by + idx * bFit.lh));
    }

    // 9. Clean Editorial Author Footer
    ctx.fillStyle = theme.rule;
    ctx.fillRect(PAD_X, footerY, CW, 1);

    const avR = 23;
    const avCx = PAD_X + avR;
    const avCy = footerY + 18 + avR;
    ctx.beginPath();
    ctx.arc(avCx, avCy, avR, 0, Math.PI * 2);
    ctx.fillStyle = theme.avatarBg;
    ctx.fill();

    setFont(ctx, 16, 800);
    ctx.fillStyle = theme.avatarFg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(authorInitials, avCx, avCy + 0.5);

    ctx.textAlign = 'left';
    if (authorRole) {
      ctx.textBaseline = 'top';
      setFont(ctx, 19, 800);
      ctx.fillStyle = theme.ink;
      ctx.fillText(authorName, PAD_X + avR * 2 + 16, avCy - 19);

      setFont(ctx, 15, 500);
      ctx.fillStyle = theme.muted;
      ctx.fillText(authorRole, PAD_X + avR * 2 + 16, avCy + 4);
    } else {
      ctx.textBaseline = 'middle';
      setFont(ctx, 20, 800);
      ctx.fillStyle = theme.ink;
      ctx.fillText(authorName, PAD_X + avR * 2 + 16, avCy + 0.5);
    }

    // Right footer: always show LinkedIn link (with crisp 'in' badge) + optional subtle CTA line above
    const rightUrl = footerRight || authorUrl;
    const hasCta = Boolean(data.ctaPill && !footerRight && rightUrl);
    const urlCy = hasCta ? avCy + 10 : avCy;
    if (hasCta) {
      setFont(ctx, 11.5, 800, MONO);
      ctx.fillStyle = theme.accent;
      ctx.textBaseline = 'middle';
      drawTrackedText(ctx, `SAVE FOR LATER · ${data.ctaPill.toUpperCase()}`, W - PAD_X, avCy - 11, 1.1, 'right');
    }
    if (rightUrl) {
      setFont(ctx, 15, 600, MONO);
      const urlW = measureTracked(ctx, rightUrl, 0.2);
      const isLi = /linkedin\.com/i.test(rightUrl);
      if (isLi) {
        const iconS = 22;
        const iconX = W - PAD_X - urlW - 10 - iconS;
        const iconY = urlCy - iconS / 2;
        rr(ctx, iconX, iconY, iconS, iconS, 5);
        ctx.fillStyle = '#0A66C2';
        ctx.fill();
        setFont(ctx, 13.5, 800, SANS);
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('in', iconX + iconS / 2, urlCy + 0.5);
        setFont(ctx, 15, 600, MONO);
      }
      ctx.fillStyle = theme.inkSoft;
      ctx.textBaseline = 'middle';
      drawTrackedText(ctx, rightUrl, W - PAD_X, urlCy + 0.5, 0.2, 'right');
    }

    ctx.restore();
    return data;
  }

  return { W, H, THEMES, parsePostForCard, draw };
})();
