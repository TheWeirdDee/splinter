// Investigation workspace. All text from the server is inserted with textContent (never as HTML).
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (v !== undefined && v !== null) n.setAttribute(k, v);
    }
    for (const c of kids) if (c) n.append(c);
    return n;
  };
  const STAGES = {
    queued: ['Queued', 'active'], baseline: ['Baseline runs', 'active'], crew: ['Kiro Crew proposal', 'active'], reducing: ['Reducing', 'active'],
    verifying: ['Verifying in fresh runs', 'active'], exporting: ['Packaging and clean-room check', 'active'],
    completed_reproduced: ['Reproduced and verified', 'ok'], completed_no_divergence: ['No divergence reproduced', 'warn'],
    inconclusive: ['Inconclusive', 'warn'], cancelled: ['Cancelled', 'warn'], failed: ['Failed', 'warn'],
  };
  const TERMINAL = new Set(['completed_reproduced', 'completed_no_divergence', 'inconclusive', 'cancelled', 'failed']);
  const verdictClass = (v) => (v === 'SAME_FAILURE' ? 'v-same' : v === 'UNRESOLVED' ? 'v-unres' : 'v-diff');
  const verdictText = (v) => ({ SAME_FAILURE: 'Same failure', DIFFERENT_OR_PASS: 'Failure gone', UNRESOLVED: 'Unresolved' }[v] ?? v);

  let kase = null;
  let runId = null;
  let lastSeq = 0;
  let source = null;
  let trialRows = 0;
  const seen = new Set();

  function notice(text, tone) {
    const n = $('notice');
    n.classList.toggle('hidden', !text);
    n.classList.toggle('ok', tone === 'ok');
    $('notice-text').textContent = text ?? '';
  }
  function setStatus(state) {
    const [label, tone] = STAGES[state] ?? [state, 'active'];
    const s = $('run-status');
    s.textContent = label;
    s.dataset.tone = tone;
  }
  function addTimeline(text, tone, at) {
    const li = el('li', { 'data-tone': tone ?? '' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { text }), at ? el('time', { datetime: at, text: new Date(at).toLocaleTimeString() }) : null);
    $('timeline').append(li);
  }

  async function loadCase() {
    let cases = [];
    let ready = null;
    try {
      const [c, r] = await Promise.all([fetch('/api/cases'), fetch('/api/ready')]);
      if (!c.ok) throw new Error();
      cases = (await c.json()).cases;
      ready = r.ok ? await r.json() : null;
    } catch {
      $('case-title').textContent = 'The hosted runner is unavailable';
      notice('The hosted runner is unavailable right now. Local installation instructions are in the repository.');
      return;
    }
    kase = cases[0] ?? null;
    if (!kase) {
      $('case-title').textContent = 'No approved case is published yet';
      $('case-summary').textContent = 'The hosted app only runs a case after its baseline has been verified against real Kiro.';
      $('case-panel').classList.add('hidden');
      return;
    }
    document.title = `${kase.title} · Splinter`;
    $('case-title').textContent = kase.title;
    $('case-summary').textContent = kase.summary;
    const facts = [
      ['Tool under test', kase.target], ['Control tool', kase.control], ['Tools in the case', String(kase.tools)],
      ['Removable units', String(kase.units)], ['Transport', kase.transport], ['Provenance', kase.provenance.kind.replace(/_/g, ' ')],
      ['Predicate', kase.predicateHash.slice(0, 16) + '…'],
    ];
    for (const [k, v] of facts) $('case-facts').append(el('dt', { text: k }), el('dd', { text: v }));
    const btn = $('run-btn');
    if (ready && !ready.kiro.installed) {
      notice('Kiro CLI is not available on this server, so runs cannot start. Your earlier runs remain viewable.');
    } else if (ready && ready.busy) {
      notice('Another investigation is running. Starting now will open it so you can watch it live.');
      btn.disabled = false;
    } else btn.disabled = false;
  }

  async function start() {
    const btn = $('run-btn');
    btn.disabled = true;
    btn.textContent = 'Starting…';
    notice(null);
    const key = sessionStorageGet('splinter-idem') ?? crypto.randomUUID();
    sessionStorageSet('splinter-idem', key);
    try {
      const r = await fetch('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify({ caseId: kase.id }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        notice(body.error?.message ?? 'Could not start the investigation. Try again.');
        btn.disabled = false;
        btn.textContent = 'Run investigation';
        return;
      }
      sessionStorageRemove('splinter-idem');
      if (body.reused) notice('An investigation of this case was already running, so you are watching that one.', 'ok');
      open(body.run.id, true);
    } catch {
      notice('Connection lost before the run started. Check your connection and try again.');
      btn.disabled = false;
      btn.textContent = 'Run investigation';
    }
  }

  function open(id, push) {
    runId = id;
    if (push) history.pushState({}, '', `/runs/${id}`);
    $('run-area').classList.remove('hidden');
    $('run-id').textContent = id;
    $('run-link').href = `/runs/${id}`;
    $('run-btn').textContent = 'Running…';
    $('run-btn').disabled = true;
    connect();
  }

  function connect() {
    source?.close();
    source = new EventSource(`/api/runs/${runId}/events?after=${lastSeq}`);
    const types = ['run.created', 'run.state_changed', 'probe.completed', 'baseline.completed', 'agent.dispatched', 'agent.completed', 'experiment.completed', 'candidate.rejected', 'verification.completed', 'artifact.state_changed', 'run.completed', 'run.warning', 'run.finished'];
    for (const t of types) source.addEventListener(t, (m) => handle(JSON.parse(m.data)));
    source.addEventListener('end', () => { source.close(); finish(); });
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) notice('Connection lost. Your investigation may still be running. Reload to reconnect.');
    };
  }

  function handle(ev) {
    if (seen.has(ev.seq)) return;
    seen.add(ev.seq);
    lastSeq = Math.max(lastSeq, ev.seq);
    const d = ev.data;
    switch (ev.type) {
      case 'run.created': addTimeline(`Investigation created: ${d.tools} tools, ${d.units} removable units.`, '', ev.at); break;
      case 'run.state_changed': setStatus(d.state); if (STAGES[d.state] && !TERMINAL.has(d.state)) addTimeline(STAGES[d.state][0] + '…', 'active', ev.at); break;
      case 'probe.completed': renderProbe(d); break;
      case 'baseline.completed':
        addTimeline(d.verdict === 'SAME_FAILURE' ? 'Baseline reproduced in every fresh paired run.' : `Baseline did not reproduce reliably: ${d.reasons.join('; ')}`, d.verdict === 'SAME_FAILURE' ? 'ok' : 'warn', ev.at);
        break;
      case 'agent.dispatched': $('crew-out').textContent = 'Kiro Crew task dispatched with sanitised evidence and the allowed removal list…'; addTimeline('Kiro Crew task dispatched.', 'active', ev.at); break;
      case 'agent.completed': renderCrew(d); addTimeline(d.status === 'valid' ? `Crew task ${d.taskId}: valid proposal.` : `Crew task ${d.taskId ?? '(not created)'}: ${d.reason}`, d.status === 'valid' ? 'ok' : 'warn', ev.at); break;
      case 'experiment.completed': addTrial(d); break;
      case 'candidate.rejected': addTimeline(`Skipped an invalid candidate (${d.reason}).`, '', ev.at); break;
      case 'verification.completed': addTimeline(d.verdict === 'SAME_FAILURE' ? 'Reduced case reproduced in every fresh verification run.' : `Verification did not hold: ${d.reasons.join('; ')}`, d.verdict === 'SAME_FAILURE' ? 'ok' : 'warn', ev.at); break;
      case 'artifact.state_changed': addTimeline(d.status === 'verified' ? 'Package re-run from a clean install: verified.' : `Package not verified: ${d.reason}`, d.status === 'verified' ? 'ok' : 'warn', ev.at); break;
      case 'run.warning': addTimeline(`Warning: ${d.code}`, 'warn', ev.at); break;
      case 'run.completed': case 'run.finished': setStatus(d.state); if (ev.type === 'run.finished') { addTimeline(d.message ?? 'Finished.', d.state === 'completed_reproduced' ? 'ok' : 'warn', ev.at); finish(); } break;
      default: break;
    }
  }

  function renderProbe(d) {
    const label = `${d.label} #${d.rep}`;
    if (d.side === 'reference') {
      if (d.clientVersion) $('ref-ver').textContent = `@modelcontextprotocol/sdk ${d.clientVersion}`;
      const ok = d.status === 'observed' && d.exposed && d.called;
      const o = $('ref-out');
      o.className = `outcome ${ok ? 'ok' : 'miss'}`;
      o.textContent = d.status !== 'observed' ? `${label}: ${d.status}` : `${label}: ${d.exposed ? 'listed' : 'did not list'} ${kase?.target ?? 'the tool'}, ${d.called ? 'called it successfully' : 'did not call it'}.`;
    } else {
      if (d.clientInfo) $('kiro-ver').textContent = `${d.clientInfo.name} ${d.clientInfo.version}`;
      const o = $('kiro-out');
      o.className = `outcome ${d.status === 'observed' && d.controlCalled && !d.targetCalled ? 'miss' : ''}`;
      o.textContent = d.status !== 'observed'
        ? `${label}: ${d.status.replace(/_/g, ' ')}${d.reason ? ` (${d.reason})` : ''}`
        : `${label}: requested tools/list ${d.listRequested ? 'yes' : 'no'}; called ${kase?.control ?? 'control'} ${d.controlCalled ? 'yes' : 'no'}; called ${kase?.target ?? 'target'} ${d.targetCalled ? 'yes' : 'no'}.`;
    }
  }

  function renderCrew(d) {
    const box = $('crew-out');
    box.replaceChildren();
    box.className = '';
    const facts = el('dl', { class: 'kv' });
    const add = (k, v) => facts.append(el('dt', { text: k }), el('dd', { text: v }));
    add('Task ID', d.taskId ?? 'not created');
    add('Outcome', d.outcome ?? 'unknown');
    if (d.credits != null) add('Credits used', String(d.credits));
    add('Validation', d.status === 'valid' ? 'valid proposal' : d.reason ?? d.status);
    if (d.proposal) {
      add('Proposed removal', d.proposal.remove.join(', '));
      add('Rationale', d.proposal.rationale);
    }
    box.append(facts);
  }

  function addTrial(d) {
    if (trialRows === 0) $('trials').replaceChildren();
    trialRows += 1;
    const verdict = d.verdict;
    const result = el('span', { class: verdictClass(verdict), text: `${verdictText(verdict)}${d.accepted ? ' · kept' : ''}` });
    $('trials').append(el('tr', {}, el('td', { text: String(d.trial) }), el('td', { text: d.source === 'crew' ? 'Crew' : d.source === 'neighbour' ? 'Single removal' : 'ddmin' }), el('td', { text: d.removing.join(', ') }), el('td', {}, result)));
  }

  let finishing = null;
  function finish() {
    finishing ??= renderFinal().finally(() => { finishing = null; });
    return finishing;
  }
  async function renderFinal() {
    source?.close();
    const r = await fetch(`/api/runs/${runId}`);
    if (!r.ok) return;
    const { run } = await r.json();
    setStatus(run.state);
    $('run-btn').textContent = 'Run again';
    $('run-btn').disabled = !kase;
    const panel = $('result-panel');
    panel.classList.remove('hidden');
    const out = $('result-out');
    out.replaceChildren();
    const ok = run.state === 'completed_reproduced';
    out.append(el('div', { class: `notice ${ok ? 'ok' : ''}` }, el('p', { text: run.message ?? '' })));
    const res = run.result;
    if (res?.reduction) {
      const red = res.reduction;
      const facts = el('dl', { class: 'kv' });
      const add = (k, v) => facts.append(el('dt', { text: k }), el('dd', { text: v }));
      add('Tools', `${red.toolsBefore} → ${red.toolsAfter}`);
      add('Removable units', `${red.before.units} → ${red.after.units}`);
      add('Bytes', `${red.before.bytes} → ${red.after.bytes}`);
      add('Trials', String(red.trials));
      add('Crew proposal', red.crew.status === 'valid' ? (red.crew.accepted ? 'kept (same failure survived)' : 'tried and rejected (failure changed)') : red.crew.reason ?? red.crew.status);
      add('Minimality', red.oneMinimal ? '1-minimal: every single remaining removal made the failure disappear' : 'best verified reduction; 1-minimality not established');
      add('Probe runs', String(res.probeCount));
      out.append(facts);
    }
    if (res?.reducedSpec && res?.originalSpec) {
      $('diff').classList.remove('hidden');
      $('before').textContent = JSON.stringify(res.originalSpec, null, 2);
      $('after').textContent = JSON.stringify(res.reducedSpec, null, 2);
    }
    const ex = $('export-out');
    ex.replaceChildren();
    if (run.artifact?.status === 'verified') {
      const mark = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      mark.setAttribute('viewBox', '0 0 26 26'); mark.setAttribute('class', 'verified-mark'); mark.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M5 14l5 5 11-12'); path.setAttribute('fill', 'none'); path.setAttribute('stroke', 'currentColor'); path.setAttribute('stroke-width', '3');
      mark.append(path);
      ex.append(el('p', {}, mark, el('strong', { text: ' Export verified under the listed conditions.' })));
      ex.append(el('p', { class: 'small muted', text: `SHA-256 ${run.artifact.sha256}` }));
      ex.append(el('p', {}, el('a', { class: 'btn btn-verified', href: `/api/runs/${runId}/artifact`, download: run.artifact.name, text: `Download ${run.artifact.name}` }), document.createTextNode(' '), el('a', { class: 'btn btn-ghost', href: `/api/runs/${runId}/issue`, text: 'View issue draft' })));
      ex.append(el('p', { class: 'small muted', text: 'Run it: unzip, then npm ci && node reproduce.mjs (needs Node 22+ and your own signed-in Kiro CLI).' }));
    } else if (run.artifact) {
      ex.append(el('p', { class: 'muted', text: `No verified package is available: ${run.artifact.reason ?? run.artifact.status}` }));
    } else if (ok) {
      ex.append(el('p', { class: 'muted', text: 'No verified package is available.' }));
    }
    if (res?.trace) $('raw-pre').textContent = JSON.stringify(res.trace, null, 2);
    else $('raw').classList.add('hidden');
  }

  function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
  function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } }
  function sessionStorageRemove(k) { try { sessionStorage.removeItem(k); } catch { /* private mode */ } }

  async function init() {
    await loadCase();
    $('run-btn').addEventListener('click', () => start());
    const m = location.pathname.match(/^\/runs\/([0-9a-f-]{36})$/);
    if (m) {
      const r = await fetch(`/api/runs/${m[1]}`);
      if (!r.ok) {
        $('case-panel').classList.add('hidden');
        $('case-title').textContent = 'Investigation not found';
        $('case-summary').textContent = 'This run does not exist or has expired. Run records are kept for 14 days.';
        notice(null);
        const back = el('p', {}, el('a', { class: 'btn btn-primary', href: '/investigate', text: 'Start a new investigation' }));
        $('case-summary').after(back);
        return;
      }
      open(m[1], false);
    }
  }
  window.addEventListener('popstate', () => location.reload());
  init();
})();
