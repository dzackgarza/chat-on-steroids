var CLF_DOM = (() => {
  const TURN = 'section[data-testid^="conversation-turn"]';
  const UNIT = '[data-turn-key] [data-chatgpt-search-unit-key], [data-turn-key] [data-content-search-unit-key]';
  const unitKey = (node) =>
    node.getAttribute('data-chatgpt-search-unit-key') || node.getAttribute('data-content-search-unit-key') || '';
  const ASSISTANT_PROSE = '.markdown, [data-markdown-text-style="assistant-message"]';
  const TOOL_LEGACY = 'span[class*="tool-message"]';
  const TOOL = `${TOOL_LEGACY}, div.pointer-events-none.contents`;
  const CONNECTOR = '[aria-label="Open tool call list" i]';
  const STOP =
    'button[data-testid="stop-button"], button[data-testid="composer-stop-button"], ' +
    'button[aria-label="Stop streaming"], button[aria-label="Stop generating"], ' +
    'form[data-chatgpt-composer] button[aria-label^="Stop" i]';
  const SEND = 'button[data-testid="send-button"], form button[aria-label^="Send" i]';
  const TRAILING =
    '[data-testid="composer-trailing-actions"], [data-testid="composer-footer-actions"], ' +
    '[grid-area="trailing"]';
  const SPEECH =
    'button[data-testid="composer-speech-button"], button[data-testid="composer-dictate-button"], ' +
    'button[aria-label^="Dictate" i], button[aria-label^="Voice" i]';
  const COMPLETION_ACTION =
    'button[data-testid="copy-turn-action-button"], button[aria-label="Copy message" i]' +
    ', .turn-action-controls button[aria-label="Copy" i]';

  const safe = (fn, fallback) => {
    try {
      const value = fn();
      return value === undefined || value === null ? fallback : value;
    } catch {
      return fallback;
    }
  };

  const text = (node, cap = 256_000) =>
    node ? (node.textContent || '').replace(/ /g, ' ').trim().slice(0, cap) : '';

  const OWN_SURFACES = '.clf-stream, .clf-stage, .clf-composer, .clf-boot';

  function stripOwn(clone) {
    if (!clone || typeof clone.querySelectorAll !== 'function') return clone;
    for (const own of clone.querySelectorAll(OWN_SURFACES)) own.remove();
    return clone;
  }

  function pageText(node, cap = 256_000) {
    return safe(() => {
      if (!node) return '';
      if (typeof node.cloneNode !== 'function') return text(node, cap);
      return text(stripOwn(node.cloneNode(true)), cap);
    }, '');
  }

  const SCREEN_READER_ONLY = '.sr-only, .visually-hidden, [data-testid="visually-hidden"]';

  function displayed(node) {
    return safe(() => {
      if (!node) return true;
      if (typeof node.closest === 'function' && node.closest(SCREEN_READER_ONLY)) return false;
      if (typeof node.getBoundingClientRect !== 'function') return true;
      const rect = node.getBoundingClientRect();
      if (!rect) return true;
      const clipped = (size) => size > 0 && size <= 8;
      return !(clipped(rect.width) || clipped(rect.height));
    }, true);
  }
  function messageText(node, role) {
    return safe(() => {
      if (!node) return '';
      if (role === 'user') {
        const parts = [...node.querySelectorAll('.whitespace-pre-wrap')]
          .map((part) => text(part))
          .filter(Boolean);
        if (parts.length > 0) return parts.join('\n');
      }
      if (role === 'assistant') {
        const parts = [...node.querySelectorAll(ASSISTANT_PROSE)]
          .filter((part) => !(part.closest && part.closest('[data-interrupted]')))
          .filter((part) => !(part.closest && part.closest(TOOL)))
          .map((part) => text(part))
          .filter(Boolean);
        if (parts.length > 0) return parts.join('\n\n');
      }
      if (typeof node.cloneNode !== 'function') return role === 'assistant' ? '' : text(node);
      const clone = node.cloneNode(true);
      stripOwn(clone);
      for (const control of clone.querySelectorAll('button, [role="button"], [data-testid*="copy"], [data-testid*="feedback"]')) {
        control.remove();
      }
      if (role === 'assistant') {
        for (const row of clone.querySelectorAll(TOOL)) row.remove();
        for (const commentary of clone.querySelectorAll('[data-interrupted]')) commentary.remove();
      }
      return text(clone);
    }, '');
  }

  function workstreamClaimTexts(turns = CLF_DOM.turns()) {
    return safe(() => {
      const out = [];
      for (const turn of turns) {
        if (turn.role !== 'assistant') continue;
        for (const node of turn.nodes) out.push(messageText(node, 'assistant'));
      }
      for (const prose of document.querySelectorAll(
        '[data-turn-key] [data-response-body] [data-chatgpt-selection-message-id] [data-markdown-text-style="assistant-message"]'
      )) {
        const body = prose.closest('[data-response-body]');
        const message = prose.closest('[data-chatgpt-selection-message-id]');
        const messageId = message?.getAttribute('data-chatgpt-selection-message-id');
        if (!messageId || body?.getAttribute('data-response-body') !== messageId ||
            prose.closest(OWN_SURFACES) || prose.closest(TOOL) ||
            prose.closest('[data-interrupted]') || !displayed(prose)) continue;
        out.push(text(prose));
      }
      return out;
    }, []);
  }

  function sectionSignature(node) {
    return safe(() => {
      if (!node || typeof node.querySelectorAll !== 'function') return '0|0|';
      const rows = [...node.querySelectorAll(TOOL)].filter(
        (row) => !(row.closest && row.closest(OWN_SURFACES))
      ).length;
      let authored = '';
      if (typeof node.cloneNode === 'function') {
        const clone = stripOwn(node.cloneNode(true));
        for (const row of clone.querySelectorAll(TOOL)) row.remove();
        authored = text(clone);
      } else {
        authored = [...node.querySelectorAll('.markdown')]
          .filter((part) => !(part.closest && (part.closest(TOOL) || part.closest(OWN_SURFACES))))
          .map((part) => text(part))
          .join('\n');
      }
      return `${rows}|${authored.length}|${authored.slice(-96)}`;
    }, '0|0|');
  }

  function transportFailure(value) {
    const line = String(value || '').replace(/\s+/g, ' ').trim();
    return /(?:message delivery timed out|unknown error occurred|there was an error generating (?:a|the) response|error in message stream|network error|something went wrong)/i.test(line);
  }

  function conversationId() {
    return safe(() => {
      const match = /^\/c\/((?:WEB:|local-chatgpt:)?[0-9a-f-]{8,64})/i.exec(decodeURIComponent(location.pathname));
      if (!match) return null;
      if (/^local-chatgpt:/i.test(match[1])) {
        const named = document.querySelector('[data-chatgpt-selection-conversation-id]');
        const server = named && named.getAttribute('data-chatgpt-selection-conversation-id');
        if (server && /^[0-9a-f-]{8,64}$/i.test(server)) return server;
      }
      return match[1];
    }, null);
  }

  function conversationTitle() {
    return safe(() => {
      let value = (document.title || '').trim();
      if (!value) return '';
      value = value.replace(/\s*(?:[-|·]\s*)ChatGPT\s*$/i, '').trim();
      if (!value || /^(?:ChatGPT|New chat)$/i.test(value)) return '';
      return value.slice(0, 200);
    }, '');
  }

  function unitTurns() {
    const out = [];
    const byKey = new Set();
    for (const node of document.querySelectorAll(UNIT)) {
      const key = unitKey(node);
      const role = /:(user|assistant)$/.exec(key)?.[1];
      if (!role || byKey.has(key)) continue;
      byKey.add(key);
      const idNode =
        role === 'assistant'
          ? node.querySelector('[data-chatgpt-selection-message-id]')
          : node.closest('[data-chatgpt-search-message-ids]') || node.querySelector('[data-chatgpt-search-message-ids]');
      const id =
        (role === 'assistant'
          ? idNode && idNode.getAttribute('data-chatgpt-selection-message-id')
          : idNode && (idNode.getAttribute('data-chatgpt-search-message-ids') || '').split(/\s+/)[0]) || key;
      out.push({ node, nodes: [node], id, role, unitKey: key });
    }
    return out;
  }

  function turns() {
    return safe(() => {
      if (document.querySelector('[data-turn-key]')) return unitTurns();
      const out = [];
      const byKey = new Map();
      for (const node of document.querySelectorAll(TURN)) {
        const id = node.getAttribute('data-turn-id');
        const role = node.getAttribute('data-turn');
        const key = id ? `${role || ''}:${id}` : null;
        if (key && byKey.has(key)) {
          byKey.get(key).nodes.push(node);
          continue;
        }
        const turn = { node, nodes: [node], id, role };
        out.push(turn);
        if (key) byKey.set(key, turn);
      }
      return out;
    }, []);
  }

  function presentationTurns() {
    return safe(() => {
      if (document.querySelector('[data-turn-key]')) return unitTurns();
      const out = [];
      let previous = null;
      for (const node of document.querySelectorAll(TURN)) {
        const id = node.getAttribute('data-turn-id');
        const role = node.getAttribute('data-turn');
        if (previous && id && previous.id === id && previous.role === role) {
          previous.nodes.push(node);
          continue;
        }
        previous = { node, nodes: [node], id, role };
        out.push(previous);
      }
      return out;
    }, []);
  }

  const turnNodes = (turn) =>
    turn && Array.isArray(turn.nodes) && turn.nodes.length > 0 ? turn.nodes : turn && turn.node ? [turn.node] : [];

  function messages() {
    return safe(() => {
      const out = [];
      const seen = new Set();
      for (const [index, turn] of turns().entries()) out.push(...messagesIn(turn, index, seen));
      return out;
    }, []);
  }

  function messagesIn(turn, index = 0, seen = new Set()) {
    return safe(() => {
      const out = [];
      const nodes = turnNodes(turn);
      let explicit = 0;
      if (turn.unitKey && turn.id && turn.id !== turn.unitKey && !seen.has(turn.id)) {
        seen.add(turn.id);
        explicit++;
        out.push({
          id: turn.id,
          role: turn.role,
          text: messageText(turn.node, turn.role),
          turnId: turn.id,
          node: turn.node,
          interrupted: interrupted(turn)
        });
      }
      for (const section of nodes) {
        for (const node of section.querySelectorAll('[data-message-id]')) {
          const id = node.getAttribute('data-message-id');
          if (!id || seen.has(id)) continue;
          const role = node.getAttribute('data-message-author-role') || turn.role;
          if (role !== 'user' && role !== 'assistant') continue;
          seen.add(id);
          explicit++;
          out.push({
            id,
            role,
            text: messageText(node, role),
            turnId: turn.id,
            node: section,
            interrupted: interrupted(turn)
          });
        }
      }

      if (turn.role === 'assistant' && explicit === 0) {
        const parts = [];
        for (const section of nodes) {
          for (const markdown of section.querySelectorAll(ASSISTANT_PROSE)) {
            if (markdown.closest && markdown.closest('[data-interrupted]')) continue;
            if (markdown.closest && markdown.closest(TOOL)) continue;
            if (markdown.closest && markdown.closest(OWN_SURFACES)) continue;
            const value = text(markdown);
            if (value && parts[parts.length - 1] !== value) parts.push(value);
          }
        }
        if (parts.length > 0) {
          const value = parts[parts.length - 1];
          if (!transportFailure(value)) {
            out.push({
              id: `assistant:${turn.id || index}`,
              role: 'assistant',
              text: value,
              turnId: turn.id,
              node: nodes[0] || null,
              interrupted: interrupted(turn)
            });
          }
        }
      }
      return out;
    }, []);
  }

  function completionAction(turn) {
    return safe(() => {
      if (turn && turn.unitKey && turn.node) {
        const block = turn.node.closest('[data-turn-key]');
        for (const action of block ? block.querySelectorAll(COMPLETION_ACTION) : []) {
          if (turn.node.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING) return action;
        }
        return null;
      }
      for (const section of turnNodes(turn)) {
        const action = section && section.querySelector ? section.querySelector(COMPLETION_ACTION) : null;
        if (action) return action;
      }
      return null;
    }, null);
  }

  function generating() {
    return safe(() => document.querySelector(STOP) !== null, false);
  }

  function stopButton() {
    return safe(() => document.querySelector(STOP), null);
  }

  function progressLine(turn) {
    return safe(() => {
      const parts = [];
      for (const section of turnNodes(turn)) {
        for (const box of progressRoots(section)) {
          const lines = pageText(box, 32_000)
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean);
          if (lines.length > 0) parts.push(lines.join('\n'));
        }
      }
      return parts.length > 0 ? parts.join('\n').slice(0, 8000) : null;
    }, null);
  }

  function adoptedProseId(box, namespace) {
    if (!box || !box.querySelectorAll) return '';
    let found = '';
    for (const node of box.querySelectorAll('[data-clf-assistant-prose-id]')) {
      const stamp = node.getAttribute('data-clf-assistant-prose-id') || '';
      if (stamp.indexOf(`${namespace}#`) !== 0) continue;
      if (found) return '';
      found = stamp;
    }
    return found;
  }

  function progressRoots(section) {
    return [...section.querySelectorAll('[data-interrupted]')].filter(
      (node) => !(node.parentElement && node.parentElement.closest && node.parentElement.closest('[data-interrupted]'))
    );
  }

  function stampIdentities(nodes, attribute, key, letter) {
    const namespace = `${key}#`;
    const taken = new Set();
    const ids = [];
    for (const node of nodes) {
      const stamp = node && node.getAttribute ? node.getAttribute(attribute) : null;
      if (stamp && stamp.indexOf(namespace) === 0 && !taken.has(stamp)) {
        taken.add(stamp);
        ids.push(stamp);
      } else {
        ids.push(null);
      }
    }
    let next = 0;
    for (let at = 0; at < nodes.length; at++) {
      if (ids[at]) continue;
      let id = `${namespace}${letter}${next++}`;
      while (taken.has(id)) id = `${namespace}${letter}${next++}`;
      taken.add(id);
      ids[at] = id;
      try {
        nodes[at].setAttribute(attribute, id);
      } catch {
      }
    }
    return ids;
  }

  const MARKDOWN_CHAR = /[*_`#>~[\]()]/;
  const SPACE_CHAR = /\s/;
  const bareText = (value) => value.replace(/[*_`#>~[\]()]/g, '').replace(/\s+/g, ' ').trim();

  const MIN_ECHO_CHARS = 12;

  function echoCut(plain, from) {
    const probe = plain.slice(from, from + MIN_ECHO_CHARS);
    if (probe.length < MIN_ECHO_CHARS) return -1;
    for (let at = plain.indexOf(probe, from + MIN_ECHO_CHARS); at > from; at = plain.indexOf(probe, at + 1)) {
      const width = at - from;
      if (at + width > plain.length) break;
      if (plain.slice(from, at).indexOf(' ') < 0) continue;
      if (plain.slice(from, at) === plain.slice(at, at + width)) return at;
    }
    return -1;
  }

  function dropEcho(line) {
    let compact = line;
    for (;;) {
      let cut = -1;
      const max = Math.min(200, Math.floor(compact.length / 2));
      for (let width = 3; width <= max; width++) {
        const prefix = compact.slice(0, width);
        if (/\s$/.test(prefix) || /^\s/.test(compact.slice(width))) continue;
        if (compact.slice(width).startsWith(prefix)) {
          cut = width;
          break;
        }
      }
      if (cut < 0) break;
      compact = compact.slice(cut);
    }
    line = compact;
    if (line.length < MIN_ECHO_CHARS * 2) return line;
    const chars = [];
    const origin = [];
    for (let at = 0; at < line.length; at++) {
      const ch = line[at];
      if (MARKDOWN_CHAR.test(ch)) continue;
      if (SPACE_CHAR.test(ch)) {
        if (chars.length === 0 || chars[chars.length - 1] === ' ') continue;
        chars.push(' ');
        origin.push(at);
        continue;
      }
      chars.push(ch);
      origin.push(at);
    }
    const plain = chars.join('');
    let from = 0;
    for (let cut = echoCut(plain, from); cut > from; cut = echoCut(plain, from)) from = cut;
    return from === 0 ? line : line.slice(origin[from]).trim();
  }

  function commentaryText(node) {
    const blocks = pageText(node, 32_000)
      .split('\n')
      .map((line) => dropEcho(line.trim()))
      .filter(Boolean);
    const kept = [];
    for (const block of blocks) {
      const plain = bareText(block);
      if (!plain) continue;
      let merged = false;
      for (let at = 0; at < kept.length; at++) {
        const held = bareText(kept[at]);
        if (held.indexOf(plain) >= 0) {
          merged = true;
          break;
        }
        if (plain.indexOf(held) >= 0) {
          kept[at] = block;
          merged = true;
          break;
        }
      }
      if (!merged) kept.push(block);
    }
    return kept.join('\n').slice(0, 8000);
  }

  function progressItems(turn, key) {
    return safe(() => {
      const namespace = key || (turn && turn.id) || 'turn';
      const boxes = [];
      for (const section of turnNodes(turn)) boxes.push(...progressRoots(section));
      const ids = stampIdentities(boxes, 'data-clf-progress-id', namespace, 'p');

      const out = [];
      for (let at = 0; at < boxes.length; at++) {
        const value = commentaryText(boxes[at]);
        if (value) out.push({ id: adoptedProseId(boxes[at], namespace) || ids[at], text: value });
      }
      return out;
    }, []);
  }

  function interrupted(turn) {
    return safe(
      () => turnNodes(turn).some((section) => section.querySelector('[data-interrupted="true"]') !== null),
      false
    );
  }

  const TURN_LIFECYCLE_STATES = new Set(['in_progress', 'complete', 'cancelled']);
  function turnLifecycle(turn) {
    return safe(() => {
      const node = turn && turn.node;
      const holder = node && node.closest ? node.closest('[data-talvt-turn-state]') : null;
      if (!holder) return 'absent';
      const state = holder.getAttribute('data-talvt-turn-state') || '';
      return TURN_LIFECYCLE_STATES.has(state) ? state : 'unrecognised';
    }, 'absent');
  }

  function markProgress(turn) {
    return safe(() => {
      let marked = 0;
      for (const section of turnNodes(turn)) {
        for (const box of section.querySelectorAll('[data-interrupted]')) {
          if (!box.hasAttribute('data-clf-progress')) marked++;
          box.setAttribute('data-clf-progress', '1');
        }
      }
      return marked;
    }, 0);
  }

  function isToolBlock(node) {
    if (node.hasAttribute && node.hasAttribute('data-clf-call')) return true;
    if (node.querySelector && node.querySelector(CONNECTOR)) return true;
    if (node.closest && node.closest(CONNECTOR)) return true;
    if (node.querySelector && node.querySelector('.markdown')) return false;
    const label = (node.textContent || '').replace(/\s+/g, ' ').trim();
    return label.length > 0 && label.length <= 200;
  }

  function collapseNested(found, keepInnermost) {
    if (found.length < 2) return found;
    const candidates = new Set(found);
    if (keepInnermost) {
      const containsCandidate = new Set();
      for (const node of found) {
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
          if (candidates.has(parent)) containsCandidate.add(parent);
        }
      }
      return found.filter((node) => !containsCandidate.has(node));
    }
    return found.filter((node) => {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (candidates.has(parent)) return false;
      }
      return true;
    });
  }

  function toolBlocks(turn) {
    return safe(
      () =>
        turnNodes(turn).flatMap((section) => {
          const current = [...section.querySelectorAll(TOOL)];
          const found = (current.length > 0 ? current : [...section.querySelectorAll(TOOL_LEGACY)]).filter(
            isToolBlock
          );
          return collapseNested(found, true);
        }),
      []
    );
  }

  function activityItems(turn) {
    return safe(() => {
      const out = [];
      let markerBase = 0;
      for (const section of turnNodes(turn)) {
        const roots = [...section.querySelectorAll('[data-interrupted]')].filter((node) => {
          const parent = node.parentElement && node.parentElement.closest
            ? node.parentElement.closest('[data-interrupted]')
            : null;
          return !parent;
        });

        for (const root of roots) {
          const clone = stripOwn(root.cloneNode(true));
          const found = [...clone.querySelectorAll(TOOL)].filter(isToolBlock);
          const slots = collapseNested(found, true);
          if (slots.length === 0) {
            const value = (clone.innerText || clone.textContent || '').trim();
            if (value) out.push({ kind: 'progress', text: value });
            continue;
          }

          const markers = [];
          slots.forEach((node, index) => {
            const token = `\n[[CLF_ACTIVITY_${markerBase + index}]]\n`;
            markers.push(token.trim());
            node.replaceWith(document.createTextNode(token));
          });
          markerBase += slots.length;

          const text = (clone.innerText || clone.textContent || '').replace(/\u00a0/g, ' ');
          const pattern = /\[\[CLF_ACTIVITY_(\d+)\]\]/g;
          let at = 0;
          let match;
          while ((match = pattern.exec(text)) !== null) {
            const prose = text.slice(at, match.index).trim();
            if (prose) out.push({ kind: 'progress', text: prose });
            out.push({ kind: 'tool' });
            at = match.index + match[0].length;
          }
          const tail = text.slice(at).trim();
          if (tail) out.push({ kind: 'progress', text: tail });
        }
      }
      return out;
    }, []);
  }

  function isConnectorBlock(node) {
    return safe(() => {
      if (!node) return false;
      if (node.getAttribute && node.getAttribute('data-clf-local') === '1') return true;
      const found = !!node.querySelector(CONNECTOR) || !!node.closest(CONNECTOR);
      if (found) markLocalBlock(node);
      return found;
    }, false);
  }

  function markLocalBlock(node) {
    return safe(() => {
      if (!node || !node.setAttribute) return false;
      node.setAttribute('data-clf-local', '1');
      return true;
    }, false);
  }

  function hasConnectorRow(node) {
    return safe(() => !!node && node.nodeType === 1 && (node.matches(CONNECTOR) || !!node.querySelector(CONNECTOR)), false);
  }

  function connectorRows(root) {
    return safe(() => {
      const scope = root || document;
      const found = [...scope.querySelectorAll(CONNECTOR)];
      if (scope.nodeType === 1 && scope.matches(CONNECTOR)) found.unshift(scope);
      return collapseNested(found, false);
    }, []);
  }

  function fiberRef(block) {
    return safe(() => {
      if (!block) return null;
      const marked =
        (block.closest && block.closest('[data-clf-fiber]')) ||
        (block.querySelector && block.querySelector('[data-clf-fiber]'));
      if (!marked) return null;
      const value = marked.getAttribute('data-clf-fiber');
      if (!value) return null;
      const split = value.lastIndexOf(':');
      if (split <= 0 || split === value.length - 1) return null;
      const scanToken = value.slice(0, split);
      const rawIndex = value.slice(split + 1);
      if (scanToken.length > 64 || !/^\d+$/.test(rawIndex)) return null;
      const index = Number(rawIndex);
      if (!Number.isInteger(index) || index < 0) return null;
      return { scanToken, index };
    }, null);
  }

  function toolLabel(block) {
    return safe(() => {
      const marked = block.querySelector('[data-clf-label]');
      if (marked) return marked;
      const header = block.querySelector('button') || block;
      for (const node of header.querySelectorAll('*')) {
        if (node.children.length === 0 && (node.textContent || '').trim().length > 0) {
          node.setAttribute('data-clf-label', '1');
          return node;
        }
      }
      return null;
    }, null);
  }

  function errors() {
    return safe(() => {
      const out = [];
      const texts = new Set();
      for (const node of document.querySelectorAll('[role="alert"]')) {
        if (node.closest && node.closest(OWN_SURFACES)) continue;
        if (!displayed(node)) continue;
        const value = (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
        if (value.length <= 2 || value.length >= 500) continue;
        out.push({ text: value, node, turnId: null });
        texts.add(value);
      }
      for (const turn of turns()) {
        if (turn.role !== 'assistant') continue;
        for (const section of turnNodes(turn)) {
          for (const markdown of section.querySelectorAll(ASSISTANT_PROSE)) {
            const value = text(markdown, 500).replace(/\s+/g, ' ').trim();
            if (!value || !transportFailure(value) || texts.has(value)) continue;
            texts.add(value);
            out.push({ text: value, node: markdown, turnId: turn.id, turn });
          }
        }
      }
      return out;
    }, []);
  }

  function dismissErrors() {
    return safe(() => {
      let closed = 0;
      for (const node of document.querySelectorAll('[role="alert"], [role="dialog"]')) {
        if (node.closest && node.closest(OWN_SURFACES)) continue;
        if (!displayed(node)) continue;
        const control =
          node.querySelector(
            'button[aria-label*="ismiss" i], button[aria-label*="lose" i], button[data-testid*="close" i]'
          ) ??
          [...node.querySelectorAll('button')].find((button) =>
            /^(got it|ok|okay|dismiss|close)$/i.test((button.innerText || button.textContent || '').trim())
          );
        if (!control) continue;
        control.click();
        closed += 1;
      }
      return closed;
    }, 0);
  }

  function blockingDialogText() {
    return safe(() => {
      for (const node of document.querySelectorAll('[role="dialog"]')) {
        if (node.closest && node.closest(OWN_SURFACES)) continue;
        if (!displayed(node)) continue;
        const value = (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
        if (value) return value.slice(0, 500);
      }
      return '';
    }, '');
  }

  function acknowledgeBlockingDialog() {
    return safe(() => {
      for (const node of document.querySelectorAll('[role="dialog"]')) {
        if (node.closest && node.closest(OWN_SURFACES)) continue;
        if (!displayed(node)) continue;
        const buttons = [...node.querySelectorAll('button')].filter((b) => displayed(b) && !b.disabled);
        const label = (b) => (b.innerText || b.getAttribute('aria-label') || '').trim();
        const ack =
          buttons.find((b) => /^(got it|ok|okay|close|dismiss|continue|try again)$/i.test(label(b))) ||
          (buttons.length === 1 ? buttons[0] : null);
        if (ack) {
          ack.click();
          return true;
        }
      }
      return false;
    }, false);
  }

  const COMPOSER_SELECTOR =
    '#prompt-textarea, form[data-chatgpt-composer] div[contenteditable="true"][role="textbox"]';

  function composer() {
    return safe(() => document.querySelector(COMPOSER_SELECTOR), null);
  }

  function composerSubmitReady(ignoreDraft = false) {
    return safe(() => {
      const box = composer();
      if (!box || !box.isConnected) return false;
      if (generating() || stopButton()) return false;
      if (!ignoreDraft && (box.textContent || '').trim() !== '') return false;
      if (box.getAttribute('aria-disabled') === 'true') return false;
      if (box.getAttribute('contenteditable') === 'false') return false;
      return true;
    }, false);
  }

  function composerBox() {
    return safe(() => {
      const box = composer();
      if (!box) return null;
      return box.closest('form') || box.parentElement || null;
    }, null);
  }

  function pageTheme() {
    return safe(() => {
      for (let node = composerBox() || document.body; node; node = node.parentElement) {
        const found = luminance(getComputedStyle(node).backgroundColor);
        if (found !== null) return found < 0.5 ? 'dark' : 'light';
      }
      const declared = getComputedStyle(document.documentElement).colorScheme || '';
      return declared.indexOf('dark') >= 0 ? 'dark' : 'light';
    }, 'dark');
  }

  function luminance(color) {
    const parts = String(color).match(/[\d.]+/g);
    if (!parts || parts.length < 3) return null;
    if (parts.length > 3 && Number(parts[3]) === 0) return null;
    const [red, green, blue] = parts.slice(0, 3).map(Number);
    return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
  }

  function composerActions() {
    return safe(() => {
      const anchor = document.querySelector(SEND) || document.querySelector(STOP) || document.querySelector(SPEECH);
      const explicit = anchor ? anchor.closest(TRAILING) : document.querySelector(TRAILING);
      if (!anchor) return explicit ? { host: explicit, before: null } : null;

      let host = anchor.parentElement;
      for (let up = 0; up < 3 && host && host !== explicit && host.children.length < 2 && host.parentElement; up++) {
        host = host.parentElement;
      }
      if (!host) return null;
      let before = anchor;
      while (before && before.parentElement !== host) before = before.parentElement;
      return { host, before: before || null };
    }, null);
  }

  function firstUserMessage() {
    return safe(() => {
      for (const turn of turns()) {
        if (turn.unitKey) {
          if (turn.role === 'assistant') return null;
          if (turn.role === 'user') return turn.node;
          continue;
        }
        for (const section of turnNodes(turn)) {
          for (const node of section.querySelectorAll('[data-message-id]')) {
            const role = node.getAttribute('data-message-author-role') || turn.role;
            if (role === 'assistant') return null;
            if (role === 'user') return node;
          }
        }
      }
      return null;
    }, null);
  }

  function composerStack() {
    return safe(() => {
      const box = composerBox();
      if (!box || !box.parentElement) return null;
      return { host: box.parentElement, before: box };
    }, null);
  }

  function turnMount(turn) {
    return safe(() => {
      const sections = turnNodes(turn);
      const host = sections[0] || null;
      if (!host) return null;

      for (const section of sections) {
        for (const box of progressRoots(section)) {
          if (box.closest && box.closest(OWN_SURFACES)) continue;
          if (box.parentElement) return { host: box.parentElement, before: box };
        }
      }

      for (const section of sections) {
        for (const prose of section.querySelectorAll('.markdown')) {
          if (prose.closest && (prose.closest(TOOL) || prose.closest(OWN_SURFACES))) continue;
          if (prose.parentElement) return { host: prose.parentElement, before: prose };
        }
      }

      return { host, before: null };
    }, null);
  }

  function holdsAnswer(box) {
    return safe(() => {
      const prose = [...box.querySelectorAll('.markdown')].filter(
        (node) => !(node.closest && node.closest(TOOL)) && !(node.closest && node.closest(OWN_SURFACES))
      );
      return prose.some((node) => text(node).length > 0);
    }, true);
  }

  function hideProgress(turn, hidden) {
    return safe(() => {
      for (const section of turnNodes(turn)) {
        for (const box of section.querySelectorAll('[data-interrupted]')) {
          if (hidden && !holdsAnswer(box)) box.setAttribute('data-clf-native-hidden', '1');
          else box.removeAttribute('data-clf-native-hidden');
        }
      }
    }, undefined);
  }

  function replaceTurn(turn, root, replaced) {
    return safe(() => {
      const sections = turnNodes(turn);
      if (sections.length === 0) return false;
      for (const section of sections) {
        if (replaced) section.setAttribute('data-clf-turn-replaced', '1');
        else section.removeAttribute('data-clf-turn-replaced');
      }
      const embedded = Boolean(root && sections.some((section) => root.parentElement === section));
      if (replaced && root && (!root.isConnected || embedded)) {
        const last = sections[sections.length - 1];
        if (last && last.parentElement) last.parentElement.insertBefore(root, last.nextSibling);
      }
      return true;
    }, false);
  }

  function clearComposer() {
    return safe(() => {
      const box = composer();
      if (!box) return false;
      if ((box.textContent || '').trim() === '') return true;
      box.focus();
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      if ((box.textContent || '').trim() !== '') {
        box.replaceChildren();
      }
      box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      return (box.textContent || '').trim() === '';
    }, false);
  }

  let lastInsertPromptDebug = null;
  let lastSendDebug = null;

  function insertPrompt(value) {
    return safe(() => {
      lastInsertPromptDebug = null;
      const typeInto = (box) => {
        if (!box || !box.isConnected) {
          lastInsertPromptDebug = { stage: 'host-missing-or-disconnected' };
          return false;
        }
        if ((box.textContent || '').trim() !== '' && !clearComposer()) {
          lastInsertPromptDebug = {
            stage: 'stuck-draft-not-cleared',
            chars: (box.textContent || '').length
          };
          return false;
        }
        box.focus();
        const selection = window.getSelection();
        if (selection) {
          const range = document.createRange();
          range.selectNodeContents(box);
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        const execResult = document.execCommand('insertText', false, value);
        box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
        const chars = (box.textContent || '').trim().length;
        const selectionAfter = window.getSelection();
        const success = box.isConnected && chars > 0;
        lastInsertPromptDebug = {
          stage: success ? 'inserted' : 'native-insert-no-text',
          execResult,
          connected: box.isConnected,
          chars,
          active: document.activeElement === box,
          selectionInside:
            Boolean(
              selectionAfter?.anchorNode &&
              (selectionAfter.anchorNode === box || box.contains(selectionAfter.anchorNode))
            ),
          contentEditable: box.getAttribute('contenteditable')
        };
        return success;
      };

      const first = composer();
      if (!first) {
        lastInsertPromptDebug = { stage: 'initial-host-missing', chars: 0 };
        return false;
      }
      const stuck = (first.textContent || '').length;
      if ((first.textContent || '').trim() !== '' && !clearComposer()) {
        lastInsertPromptDebug = { stage: 'stuck-draft-not-cleared', chars: stuck };
        return false;
      }
      if (typeInto(first)) return true;

      const replacement = composer();
      if (!replacement || replacement === first) {
        lastInsertPromptDebug = {
          ...(lastInsertPromptDebug || {}),
          replacement: !replacement ? 'missing' : 'same'
        };
        return false;
      }
      return typeInto(replacement);
    }, false);
  }

  function insertPromptDebug() {
    return lastInsertPromptDebug ? { ...lastInsertPromptDebug } : null;
  }

  function modelPicker() {
    return safe(() => {
      const buttons = [...document.querySelectorAll('button[aria-label="Select ChatGPT model"]')]
        .filter((node) => {
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && displayed(node);
        });
      return buttons.length === 1 ? buttons[0] : null;
    }, null);
  }

  function thinkingEffort() {
    const picker = modelPicker();
    return picker ? (picker.innerText || '').trim() : null;
  }

  function powerMenu() {
    const menus = [...document.querySelectorAll('[role="menu"][data-state="open"]')]
      .filter((node) => displayed(node) && node.getBoundingClientRect().height > 0 &&
        node.querySelector('[aria-label="Power"] [data-model-picker-power-slider]'));
    return menus.length === 1 ? menus[0] : null;
  }

  async function requireThinkingEffort(required, stillOnTarget) {
    if (required !== 'Extra High' || !stillOnTarget()) return false;
    const waitFor = async (predicate, timeout = 2_000) => {
      const deadline = Date.now() + timeout;
      while (stillOnTarget() && Date.now() < deadline) {
        const value = predicate();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return null;
    };
    const picker = await waitFor(() => {
      const current = modelPicker();
      return current && !current.disabled && current.getAttribute('aria-disabled') !== 'true' && current;
    }, 30_000);
    if (!picker || !stillOnTarget()) return false;
    if (thinkingEffort() === required) return true;
    if (picker.getAttribute('aria-expanded') !== 'true') {
      picker.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, button: 0, buttons: 1, pointerType: 'mouse', isPrimary: true
      }));
    }
    try {
      if (!await waitFor(powerMenu)) return false;
      const read = () => {
        const menu = powerMenu();
        if (!menu) return null;
        const power = menu.querySelector('[aria-label="Power"]');
        const slider = power?.querySelector('[role="slider"]');
        const value = slider?.getAttribute('aria-valuenow');
        if (!power || value === null || value === undefined) return null;
        const labels = (power.getAttribute('aria-describedby') || '').split(/\s+/)
          .map(id => document.getElementById(id)?.textContent?.trim().match(/^(.+), \d+ of \d+\.$/)?.[1])
          .filter(Boolean);
        if (labels.length !== 1) return null;
        return {
          power, value, label: labels[0],
          locked: !!power.querySelector('[data-locked="true"], [aria-disabled="true"]')
        };
      };
      for (let i = 0; i < 5; i++) {
        if (!stillOnTarget()) return false;
        const current = read();
        if (!current || current.locked) return false;
        if (current.label === required) {
          current.power.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Escape', code: 'Escape', bubbles: true, cancelable: true
          }));
          return !!await waitFor(() => thinkingEffort() === required && !powerMenu());
        }
        const key = ['Instant', 'Medium', 'High'].includes(current.label)
          ? 'ArrowRight' : current.label === 'Pro' ? 'ArrowLeft' : null;
        if (!key) return false;
        current.power.focus();
        current.power.dispatchEvent(new KeyboardEvent('keydown', {
          key, code: key, bubbles: true, cancelable: true
        }));
        if (!await waitFor(() => {
          const next = read();
          return next && next.value !== current.value && next.label !== current.label;
        })) return false;
      }
      return false;
    } finally {
      if (stillOnTarget()) {
        const power = powerMenu()?.querySelector('[aria-label="Power"]');
        if (power) power.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Escape', code: 'Escape', bubbles: true, cancelable: true
        }));
      }
    }
  }

  const POWER_ORDER = ['Instant', 'Medium', 'High', 'Extra High', 'Pro'];

  async function setPower(label) {
    if (!POWER_ORDER.includes(label)) return { ok: false, why: 'unknown-position', seen: [] };
    const waitFor = async (predicate, timeout) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const value = predicate();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return null;
    };
    const picker = await waitFor(() => {
      const current = modelPicker();
      return current && !current.disabled && current.getAttribute('aria-disabled') !== 'true' && current;
    }, 30_000);
    if (!picker) return { ok: false, why: 'picker-missing', seen: [] };
    const read = () => {
      const menu = powerMenu();
      const power = menu?.querySelector('[aria-label="Power"]');
      if (!power) return null;
      const labels = (power.getAttribute('aria-describedby') || '').split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent?.trim().match(/^(.+), \d+ of \d+\.$/)?.[1])
        .filter(Boolean);
      return labels.length === 1 ? { power, label: labels[0] } : null;
    };
    const seen = [];
    try {
      let opened = null;
      for (let round = 0; round < 7 && !opened; round++) {
        const trigger = modelPicker() || picker;
        if (trigger.getAttribute('aria-expanded') !== 'true') {
          trigger.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, button: 0, buttons: 1, pointerType: 'mouse', isPrimary: true
          }));
        }
        opened = await waitFor(read, 3_000);
      }
      if (!opened) return { ok: false, why: 'menu-missing', seen };
      for (let step = 0; step < POWER_ORDER.length + 1; step++) {
        const current = read();
        if (!current) return { ok: false, why: 'menu-closed', seen };
        if (!seen.includes(current.label)) seen.push(current.label);
        if (current.label === label) {
          current.power.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Escape', code: 'Escape', bubbles: true, cancelable: true
          }));
          await waitFor(() => !powerMenu(), 2_000);
          return { ok: true, label, seen, shown: thinkingEffort() };
        }
        if (!POWER_ORDER.includes(current.label)) return { ok: false, why: 'unknown-label', seen };
        const key = POWER_ORDER.indexOf(label) > POWER_ORDER.indexOf(current.label) ? 'ArrowRight' : 'ArrowLeft';
        current.power.focus();
        current.power.dispatchEvent(new KeyboardEvent('keydown', {
          key, code: key, bubbles: true, cancelable: true
        }));
        const moved = await waitFor(() => {
          const next = read();
          return next && next.label !== current.label;
        }, 2_000);
        if (!moved) return { ok: false, why: 'did-not-move', seen };
      }
      return { ok: false, why: 'not-reached', seen };
    } finally {
      const power = powerMenu()?.querySelector('[aria-label="Power"]');
      if (power) power.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', bubbles: true, cancelable: true
      }));
    }
  }

  function sendControl() {
    return safe(() => {
      const button = document.querySelector(SEND);
      if (!button) return { present: false };
      const rect = button.getBoundingClientRect();
      return {
        present: true,
        enabled: !button.disabled && button.getAttribute('aria-disabled') !== 'true',
        visible: rect.width > 0 && rect.height > 0,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2
      };
    }, { present: false });
  }

  function stopControl() {
    return safe(() => {
      const button = document.querySelector(STOP);
      if (!button) return { present: false };
      const rect = button.getBoundingClientRect();
      return {
        present: true,
        enabled: !button.disabled && button.getAttribute('aria-disabled') !== 'true',
        visible: rect.width > 0 && rect.height > 0,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2
      };
    }, { present: false });
  }

  async function send(requiredThinkingEffort = null, expectedText = null) {
    try {
      lastSendDebug = null;
      const box = composer();
      if (!box) {
        lastSendDebug = { stage: 'composer-missing' };
        return false;
      }
      const submitted = (box.textContent || '').trim();
      if (!submitted) {
        lastSendDebug = { stage: 'composer-empty' };
        return false;
      }
      const beforeConversation = conversationId();
      const beforeGenerating = generating();
      const beforeStop = stopButton();
      const priorUsers = messages().filter((message) => message.role === 'user');
      const priorIds = new Set(priorUsers.map((message) => message.id).filter(Boolean));
      let deliveredMessageId = null;
      let dispatched = false;
      const expected = (expectedText ?? submitted).replace(/\u00a0/g, ' ').trim();
      const accepted = () => {
        if (!dispatched) return false;
        if (beforeConversation && conversationId() !== beforeConversation) return false;
        const match = messages().find((message) => message.role === 'user' &&
          message.id && !priorIds.has(message.id) && message.text.trim() === expected);
        deliveredMessageId = match?.id ?? null;
        return Boolean(match);
      };

      return await new Promise(async (resolve) => {
        let done = false;
        let observer = null;
        let timer = null;
        const finish = (value) => {
          if (done) return;
          done = true;
          if (observer) observer.disconnect();
          if (timer !== null) clearTimeout(timer);
          const current = composer();
          const currentConversation = conversationId();
          const button = document.querySelector(SEND);
          lastSendDebug = {
            stage: value ? 'accepted' : 'not-accepted',
            deliveredMessageId,
            submittedChars: submitted.length,
            composerChars: (current?.textContent || '').trim().length,
            conversationChanged:
              Boolean(currentConversation && currentConversation !== beforeConversation),
            generatingChanged: !beforeGenerating && generating(),
            stopAppeared: !beforeStop && Boolean(stopButton()),
            sendButtonPresent: Boolean(button),
            sendButtonDisabled: button ? Boolean(button.disabled) : null,
            activeComposer: document.activeElement === current
          };
          resolve(value);
        };
        const check = () => {
          if (accepted()) finish(true);
        };

        observer = new MutationObserver(check);
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true
        });
        timer = setTimeout(() => finish(false), 30000);

        try {
          const enabledSend = () => {
            const candidate = document.querySelector(SEND);
            return candidate && !candidate.disabled ? candidate : null;
          };
          const deadline = Date.now() + 10_000;
          while (!done && !enabledSend() && Date.now() < deadline) {
            await new Promise((wait) => setTimeout(wait, 100));
          }
          if (done) return;
          if (requiredThinkingEffort && thinkingEffort() !== requiredThinkingEffort) {
            finish(false);
            lastSendDebug = {
              ...lastSendDebug,
              stage: 'required-thinking-effort-changed',
              requiredThinkingEffort,
              observedThinkingEffort: thinkingEffort()
            };
            return;
          }
          if (beforeConversation && conversationId() !== beforeConversation) return finish(false);
          if ((composer()?.textContent || '').trim() !== submitted) return finish(false);
          dispatched = true;
          const button = enabledSend() || document.querySelector(SEND);
          if (button && !button.disabled) {
            button.click();
          } else {
            const key = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
            box.dispatchEvent(new KeyboardEvent('keydown', key));
            box.dispatchEvent(new KeyboardEvent('keyup', key));
          }
          check();
        } catch {
          finish(false);
        }
      });
    } catch {
      lastSendDebug = { stage: 'exception' };
      return false;
    }
  }

  function sendDebug() {
    return lastSendDebug ? { ...lastSendDebug } : null;
  }

  return {
    acknowledgeBlockingDialog,
    conversationId,
    conversationTitle,
    turns,
    messageText,
    workstreamClaimTexts,
    presentationTurns,
    messages,
    messagesIn,
    completionAction,
    sectionSignature,
    generating,
    stopButton,
    progressLine,
    progressItems,
    interrupted,
    turnLifecycle,
    markProgress,
    toolBlocks,
    activityItems,
    isConnectorBlock,
    markLocalBlock,
    hasConnectorRow,
    connectorRows,
    fiberRef,
    toolLabel,
    errors,
    dismissErrors,
    blockingDialogText,
    composer,
    composerSubmitReady,
    composerBox,
    pageTheme,
    composerActions,
    composerStack,
    firstUserMessage,
    turnMount,
    hideProgress,
    replaceTurn,
    insertPrompt,
    insertPromptDebug,
    clearComposer,
    thinkingEffort,
    requireThinkingEffort,
    setPower,
    sendControl,
    stopControl,
    send,
    sendDebug
  };
})();
