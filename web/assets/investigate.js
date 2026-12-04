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
    completed_candidate: ['Candidate reproduced; package unverified', 'warn'], completed_reproduced: ['Package verified under recorded conditions', 'ok'], completed_no_divergence: ['No divergence: Kiro called the tool', 'ok'],
    inconclusive: ['Inconclusive', 'warn'], cancelled: ['Cancelled', 'warn'], failed: ['Failed', 'warn'],
  };
  const TERMINAL = new Set(['completed_candidate', 'completed_reproduced', 'completed_no_divergence', 'inconclusive', 'cancelled', 'failed']);
  const verdictClass = (v) => (v === 'SAME_FAILURE' ? 'v-same' : v === 'UNRESOLVED' ? 'v-unres' : 'v-diff');
  const verdictText = (v) => ({ SAME_FAILURE: 'Same failure', DIFFERENT_OR_PASS: 'Failure gone', UNRESOLVED: 'Unresolved' }[v] ?? v);

  let cases = []; let readiness = null; let generation = 0; let apiToken = '';
  const apiFetch = (path, options = {}) => fetch(path, {...options, headers: {...(options.headers ?? {}), ...(apiToken ? {authorization: `Bearer ${apiToken}`} : {})}});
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
  // Crew needs a human to approve each spawn; Splinter only links to the place where that happens.
  function renderCrewReady(ready) {
    const box = $('crew-ready'), url = ready?.crew?.dashboard;
    box.classList.toggle('hidden', !url);
    if (!url) return;
    $('crew-open').href = url;
    $('crew-state').textContent = ready.crew.reachable ? 'Kiro Crew connected' : 'Kiro Crew not running';
    $('crew-state').className = `pill ${ready.crew.reachable ? 'pill-citron' : 'pill-ember'}`;
    $('crew-text').textContent = ready.crew.reachable ? 'Splinter will ask Crew for the first cut during reduction.' : 'Start it with kirocrew gateway; without it the reducer continues alone and records that Crew did not take part.';
  }

  function showEmpty(title, summary) {
    $('ws-kicker').textContent = 'Evidence';
    $('case-title').textContent = title;
    $('case-summary').textContent = summary;
    $('case-panel').classList.add('hidden');
    $('run-empty').classList.remove('hidden');
  }

  const GH = 'https://github.com/TheWeirdDee/splinter/blob/main/';
  const OUTCOME = { completed_no_divergence: ['No divergence', 'Kiro called the tool in every paired run, like the reference client.'], completed_reproduced: ['Reproduced', 'Kiro never called the tool while the reference did, in every paired run.'], completed_candidate: ['Reproduced (package unverified)', 'Kiro never called the tool while the reference did.'] };
  async function renderEvidence() {
    const list = $('evidence-list');
    let data;
    try { const r = await fetch('/api/evidence'); if (!r.ok) throw new Error(); data = await r.json(); }
    catch { list.replaceChildren(el('p', { class: 'muted', text: 'Recorded evidence could not be loaded. The files are in the repository under cases/ and evidence/.' })); return; }
    list.replaceChildren();
    const sum = $('evidence-summary'); sum.replaceChildren();
    if (data.cases.length) {
      const reported = data.cases.filter((c) => c.issue).length;
      const pairs = data.cases.reduce((n, c) => n + c.pairs.length, 0);
      const same = data.cases.every((c) => c.kiroCli === data.cases[0].kiroCli);
      const stat = (n, label) => el('div', { class: 'ev-stat' }, el('strong', { text: n }), el('span', { text: label }));
      sum.append(stat(String(data.cases.length), `investigations on ${same ? data.cases[0].kiroCli : 'real kiro-cli'}`), stat(String(reported), 'publicly reported Kiro issues re-run'), stat(String(pairs), 'paired runs, all calls from the server log'), stat(data.cases.every((c) => c.state === 'completed_no_divergence') ? 'No divergence' : 'Mixed', 'in every investigation'));
      const ideChecks = data.cases.filter((c) => c.ide).length;
      if (ideChecks) sum.append(stat(String(ideChecks), `Kiro IDE check${ideChecks > 1 ? 's' : ''}${data.cases.every((c) => !c.ide || c.ide.verdict === 'no_divergence') ? ', also no divergence' : ''}`));
      if (data.crew) sum.append(stat('1', 'validated Kiro Crew proposal'));
    }
    if (!data.cases.length) list.append(el('p', { class: 'muted', text: 'No recorded evidence is published yet.' }));
    for (const c of data.cases) {
      let [label, meaning] = OUTCOME[c.state] ?? [c.state, ''];
      if (!c.issue && c.state === 'completed_no_divergence') meaning = 'Kiro called the tool in every paired run, exactly like the reference client. This lab case confirms the harness end to end.';
      if (c.issue && c.state === 'completed_no_divergence' && c.reportedOn) {
        if (!/IDE/.test(c.reportedOn)) meaning = `${c.kiroCli} did not reproduce the behaviour reported against ${c.reportedOn}: Kiro called the tool in every paired run.`;
        else if (c.ide && c.ide.verdict === 'no_divergence') meaning = `Not reproduced on either surface: Kiro IDE ${c.ide.ideVersion} and ${c.kiroCli} both called the tool in every paired run. The issue was reported against ${c.reportedOn}.`;
        else meaning = `The CLI probe did not reproduce the behaviour reported against ${c.reportedOn}: ${c.kiroCli} called the tool in every paired run. The IDE was not tested.`;
      }
      const card = el('article', { class: 'ev-card' });
      const top = el('div', { class: 'ev-top' }, el('h3', { text: c.title }), el('span', { class: `pill ${c.state === 'completed_reproduced' ? 'pill-ember' : 'pill-citron'}`, text: label }));
      card.append(top);
      const src = el('p', { class: 'ev-source small' });
      if (c.issue) src.append(document.createTextNode('Source: publicly reported '), el('a', { href: c.issue, text: `kirodotdev/Kiro#${c.issue.split('/').pop()}` }));
      else src.append(document.createTextNode('Source: Splinter lab case (baseline compatibility check)'));
      card.append(src, el('p', { class: 'muted ev-meaning', text: meaning }));
      const facts = el('dl', { class: 'kv' });
      const add = (k, v) => facts.append(el('dt', { text: k }), el('dd', { text: v }));
      if (c.reportedOn) add('Reported on', c.reportedOn);
      add('Tested on', `${c.kiroCli} (${c.kiroClient}), headless on Linux`);
      if (c.ide) add('Also tested on', `Kiro IDE ${c.ide.ideVersion} on ${c.ide.os}: ${c.ide.pairs.filter((p) => (p.kiroCalls ?? []).includes(c.target)).length} of ${c.ide.pairs.length} runs called ${c.target} (prompt pasted by hand)`);
      add('Predicate', `Reference calls ${c.target}; Kiro calls ${c.control} but never ${c.target}`);
      add('Model', c.model);
      add('Protocol', c.protocolVersion ?? 'not recorded');
      add('Reference', `MCP TypeScript SDK ${c.referenceSdk ?? ''}`.trim());
      add('Recorded', c.finishedAt ? new Date(c.finishedAt).toUTCString().replace(' GMT', ' UTC') : 'unknown');
      card.append(facts);
      const table = el('table', { class: 'trials ev-pairs' });
      table.append(el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Pair' }), el('th', { scope: 'col', text: 'Reference called target' }), el('th', { scope: 'col', text: 'Kiro called' }))));
      const body = el('tbody');
      for (const p of c.pairs) body.append(el('tr', {}, el('td', { text: `#${p.rep}` }), el('td', { text: p.referenceCalled ? 'yes' : 'no' }), el('td', { text: (p.kiroCalls ?? []).join(', ') || 'nothing' })));
      table.append(body);
      card.append(el('div', { class: 'scroll-x', role: 'region', 'aria-label': `${c.title} paired runs`, tabindex: '0' }, table));
      card.append(el('p', { class: 'small ev-links' }, el('a', { href: GH + c.file, text: 'Evidence file' }), document.createTextNode(' · run '), el('code', { text: c.runId.slice(0, 8) }), ...(c.ide ? [document.createTextNode(' · '), el('a', { href: GH + c.ide.file, text: 'IDE evidence' })] : [])));
      list.append(card);
    }
    const crew = $('crew-record');
    crew.replaceChildren();
    if (data.crew) {
      const k = data.crew;
      const card = el('article', { class: 'ev-card ev-crew' });
      card.append(el('div', { class: 'ev-top' }, el('h3', { text: 'Kiro Crew proposal (separate check)' }), el('span', { class: 'pill pill-citron', text: 'Validated' })));
      card.append(el('p', { class: 'muted', text: 'A real Crew sub-agent received sanitised evidence and the allowed removal list, and returned a proposal that Splinter parsed and validated. This checks the Crew integration; it is not a reduction result.' }));
      const facts = el('dl', { class: 'kv' });
      const add = (n, v) => facts.append(el('dt', { text: n }), el('dd', { text: v }));
      add('Task', k.taskId); add('Agent', k.agent); add('Proposed removal', k.remove.join(', ')); add('Rationale', k.rationale);
      if (k.credits != null) add('Credits', k.credits.toFixed(3));
      card.append(facts, el('p', { class: 'small ev-links' }, el('a', { href: GH + k.file, text: 'Evidence file' })));
      crew.append(card);
    }
  }

  function setStatus(state) {
    const [label, tone] = STAGES[state] ?? [state, 'active'];
    const s = $('run-status');
    s.classList.remove('hidden');
    s.textContent = label;
    s.dataset.tone = tone;
  }
  function addTimeline(text, tone, at) {
    const li = el('li', { 'data-tone': tone ?? '' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { text }), at ? el('time', { datetime: at, text: new Date(at).toLocaleTimeString() }) : null);
    $('timeline').append(li);
  }

  // Crew takes part only where a Kiro Crew gateway runs next to the server (local runs); say so instead of implying it.
  function crewIdleText() {
    if (readiness?.crew?.reachable) return 'Waiting for the baseline. If the failure reproduces, Kiro Crew is asked for a first cut.';
    return readiness?.mode === 'local'
      ? 'Kiro Crew gateway is not running, so if a failure reproduces the reducer continues without a Crew proposal and records that.'
      : 'Kiro Crew is not available on this hosted runner. In a local run with a Kiro Crew gateway, Splinter asks the tool-free splinter-reducer agent for a first cut once a failure reproduces, and keeps it only if the same failure survives. A real proposal from that agent is recorded separately in the evidence below.';
  }

  const preflightOk = r => !!(r && r.platformSupported && r.kiro?.installed && r.kiro?.authenticated && r.kiro?.capable);
  let preflightTimer = null;
  // A transient preflight failure must not leave the Run button off until a reload.
  function recheckPreflight() {
    clearTimeout(preflightTimer);
    preflightTimer = setTimeout(async () => {
      let r = null;
      try { const res = await apiFetch('/api/ready'); r = res.ok ? await res.json() : null; } catch {}
      if (!preflightOk(r)) return recheckPreflight();
      readiness = r;
      if ($('run-btn').textContent !== 'Running…') { $('run-btn').disabled = !kase; notice(''); }
    }, 15000);
  }

  function renderCaseFacts() {
    document.title = `${kase.title} · Splinter`;
    $('case-title').textContent = kase.title;
    $('case-summary').textContent = kase.summary;
    const facts = [
      ['Tool under test', kase.target], ['Control tool', kase.control], ['Tools in the case', String(kase.tools)],
      ['Removable units', String(kase.units)], ['Transport', kase.transport], ['Provenance', kase.provenance.kind.replace(/_/g, ' ')],
      ['Predicate', kase.predicateHash.slice(0, 16) + '…'],
    ];
    $('case-facts').replaceChildren();
    for (const [k, v] of facts) $('case-facts').append(el('dt', { text: k }), el('dd', { text: v }));
  }

  async function loadCase() {
    cases = [];
    let ready = null;
    try {
      const [c, r] = await Promise.all([apiFetch('/api/cases'), apiFetch('/api/ready')]);
      if (!c.ok) throw new Error();
      cases = (await c.json()).cases;
      ready = r.ok ? await r.json() : null; readiness = ready;
      $('hosted-note').textContent = ready?.mode === 'local' ? 'Local execution uses your Kiro account. Review the case and tool calls before starting.' : 'Runs real kiro-cli on this server against the official MCP SDK client: three paired runs, usually 2 to 4 minutes. These cases are expected to end in "No divergence" (Kiro 3.8.1 calls the tool), so reduction, Kiro Crew and the ZIP export are skipped; they run only when a failure reproduces. Only server-approved cases can run here.';
      // The operator token only exists for a local server bound beyond loopback; public visitors never need it.
      $('token-panel').classList.toggle('hidden', ready?.mode !== 'local');
      const selector = $('case-select'); selector.replaceChildren();
      for (const c of cases) selector.append(el('option', {value:c.id,text:c.title}));
      $('case-picker').classList.toggle('hidden', cases.length < 2);
    } catch {
      showEmpty('The runner is unavailable right now', 'The recorded evidence below does not depend on it.');
      return;
    }
    kase = cases[0] ?? null;
    if (!kase) {
      showEmpty('What Splinter verified against real Kiro', 'Each record below compares the official MCP SDK client with kiro-cli on the same MCP server, in fresh paired runs.');
      return;
    }
    $('run-empty').classList.add('hidden');
    $('ws-kicker').textContent = 'Investigation';
    $('case-panel').classList.remove('hidden');
    renderCrewReady(ready);
    renderCaseFacts();
    const btn = $('run-btn');
    if (!preflightOk(ready)) {
      btn.disabled = true;
      notice(ready?.mode === 'local'
        ? 'Kiro preflight is incomplete: check the supported platform, CLI authentication (kiro-cli login) and harness flags. Earlier runs remain viewable.'
        : ready?.kiro?.account && ready.kiro.account.ok === false
          ? `Live runs are paused: Kiro refused this server's account in its last run (${ready.kiro.account.reason}). The operator has been alerted; a run may retry after ${new Date(ready.kiro.account.retryAt).toLocaleTimeString()}. This page checks again every 15 seconds. The recorded evidence below is unaffected.`
          : 'Live runs are paused: the server could not confirm its Kiro sign-in. This page checks again every 15 seconds. The recorded evidence below is unaffected.');
      recheckPreflight();
    } else if (ready && ready.busy) {
      const running = (ready.running ?? [])[0];
      const runningTitle = cases.find((c) => c.id === running)?.title;
      notice(running === kase.id
        ? `This case is already running for another visitor. Pressing Run opens that investigation so you can watch it live.`
        : `Another case is running${runningTitle ? `: ${runningTitle}` : ''}. ${(ready.maxActive ?? 1) > 1 ? `Up to ${ready.maxActive} investigations run at once` : "One investigation runs at a time"}; try again in a minute or two.`);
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
      const r = await apiFetch('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify({ caseId: kase.id }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        notice(body.error?.message ?? 'Could not start the investigation. Try again.');
        btn.disabled = false;
        btn.textContent = 'Run investigation';
        return;
      }
      sessionStorageRemove('splinter-idem');
      if (body.reused) notice(`“${kase.title}” was already running for another visitor, so you are watching that investigation.`, 'ok');
      open(body.run.id, true);
    } catch {
      notice('Connection lost before the run started. Check your connection and try again.');
      btn.disabled = false;
      btn.textContent = 'Run investigation';
    }
  }

  function open(id, push) {
    generation++; source?.close(); runId = id; lastSeq = 0; seen.clear(); trialRows = 0; finishing = null;
    $('timeline').replaceChildren(); $('trials').replaceChildren();
    for (const key of ['diff', 'result-panel']) $(key).classList.add('hidden');
    for (const key of ['result-out','export-out','raw-pre','before','after','ref-ver','kiro-ver']) $(key).textContent = '';
    $('raw').classList.remove('hidden');
    $('ref-out').textContent = 'Not observed yet.'; $('kiro-out').textContent = 'Not observed yet.';
    $('crew-out').textContent = crewIdleText();
    if (push) history.pushState({}, '', `/runs/${id}`);
    $('run-area').classList.remove('hidden');
    $('run-controls').classList.remove('hidden');
    $('run-id').textContent = id;
    $('run-link').href = `/runs/${id}`;
    $('run-btn').textContent = 'Running…';
    $('run-btn').disabled = true;
    connect();
  }

  function connect() {
    source?.close();
    const current = generation, id = runId;
    const ctl = new AbortController(); source = {close: () => ctl.abort()};
    const consume = async () => {
      let retries = 0;
      while (!ctl.signal.aborted && current === generation) {
        try {
          const response = await apiFetch(`/api/runs/${id}/events?after=${lastSeq}`, {signal:ctl.signal});
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const reader = response.body.getReader(), decoder = new TextDecoder();
          let pending = '';
          notice(null);
          for (;;) {
            const {done,value} = await reader.read();
            if (done) break;
            if (current !== generation) { await reader.cancel(); return; }
            pending += decoder.decode(value,{stream:true});
            if (pending.length > 2000000) throw new Error('Oversized event');
            let at;
            while ((at=pending.indexOf('\n\n')) >= 0) {
              const block=pending.slice(0,at); pending=pending.slice(at+2);
              const type=block.split('\n').find(l=>l.startsWith('event:'))?.slice(6).trim();
              const data=block.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).join('\n');
              if (type === 'end') { ctl.abort(); await finish(); return; }
              if (data) handle(JSON.parse(data));
            }
          }
          throw new Error('Stream disconnected');
        } catch (error) {
          if (ctl.signal.aborted || current !== generation) return;
          notice('Connection interrupted. Reconnecting to the last recorded event…');
          if (++retries > 8) { notice('Could not reconnect. Reload to reopen the saved investigation.'); return; }
          await new Promise(r=>setTimeout(r,Math.min(1000*retries,5000)));
        }
      }
    };
    consume().catch(()=>notice('Could not read the event stream. Reload to reconnect.'));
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
        // A clean pass is a result, not a warning: say plainly what both clients did.
        if (d.verdict === 'SAME_FAILURE') addTimeline('Failure reproduced in every fresh paired run: the reference called the tool, Kiro never did.', 'ok', ev.at);
        else if (d.verdict === 'DIFFERENT_OR_PASS') addTimeline(`Kiro called ${kase?.target ?? 'the tool'} in every paired run, just like the reference client. No divergence.`, 'ok', ev.at);
        else addTimeline(`Inconclusive baseline: ${[...new Set(d.reasons)].join('; ')}`, 'warn', ev.at);
        break;
      case 'agent.dispatched': {
        const box = $('crew-out'); box.replaceChildren(el('p', { text: 'Kiro Crew task sent with sanitised evidence and the allowed removal list. Approve it in the Crew dashboard to let it start.' }));
        const url = readiness?.crew?.dashboard;
        if (url) box.append(el('p', {}, el('a', { class: 'btn btn-sm btn-primary', href: url, target: '_blank', rel: 'noopener', text: 'Approve in Kiro Crew ↗' })));
      } addTimeline('Kiro Crew task dispatched.', 'active', ev.at); break;
      case 'agent.completed': renderCrew(d); addTimeline(d.status === 'valid' ? `Crew task ${d.taskId}: valid proposal.` : `Crew task ${d.taskId ?? '(not created)'}: ${d.reason}`, d.status === 'valid' ? 'ok' : 'warn', ev.at); break;
      case 'experiment.completed': addTrial(d); break;
      case 'candidate.rejected': addTimeline(`Skipped an invalid candidate (${d.reason}).`, '', ev.at); break;
      case 'verification.completed': addTimeline(d.verdict === 'SAME_FAILURE' ? 'Reduced case reproduced in every fresh verification run.' : `Verification did not hold: ${d.reasons.join('; ')}`, d.verdict === 'SAME_FAILURE' ? 'ok' : 'warn', ev.at); break;
      case 'artifact.state_changed': addTimeline(d.status === 'verified' ? 'Package re-run from a clean install: verified.' : `Package not verified: ${d.reason}`, d.status === 'verified' ? 'ok' : 'warn', ev.at); break;
      case 'run.warning': addTimeline(`Warning: ${d.code}`, 'warn', ev.at); break;
      case 'run.completed': case 'run.finished': setStatus(d.state); if (ev.type === 'run.finished') { addTimeline(d.message ?? 'Finished.', ['completed_reproduced', 'completed_no_divergence'].includes(d.state) ? 'ok' : 'warn', ev.at); finish(); } break;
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
    finishing ??= renderFinal().catch(() => notice('Could not load final results. Reload to retry.')).finally(() => { finishing = null; });
    return finishing;
  }
  async function renderFinal() {
    source?.close();
    const expected = generation, id = runId;
    const r = await apiFetch(`/api/runs/${id}`);
    if (expected !== generation) return;
    if (!r.ok) return;
    const { run } = await r.json();
    if (expected !== generation) return;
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
    // Nothing reproduced means nothing to reduce: say so instead of leaving empty panels behind.
    if (!res?.reduction && ['completed_no_divergence', 'inconclusive'].includes(run.state)) {
      $('crew-out').textContent = 'Not used: no failure reproduced, so there was nothing to reduce.' + (readiness?.crew?.reachable ? '' : ' Kiro Crew is also not available on this hosted runner.');
      if (trialRows === 0) $('trials').replaceChildren(el('tr', {}, el('td', { colspan: '4', class: 'muted', text: 'No trials: there was nothing to reduce.' })));
    }
    if (res?.reduction) {
      const red = res.reduction;
      const facts = el('dl', { class: 'kv' });
      const add = (k, v) => facts.append(el('dt', { text: k }), el('dd', { text: v }));
      add('Tools', `${red.toolsBefore} → ${red.toolsAfter}`);
      add('Removable units', `${red.before.units} → ${red.after.units}`);
      add('Bytes', `${red.before.bytes} → ${red.after.bytes}`);
      add('Trials', String(red.trials));
      add('Crew proposal', red.crew.status === 'valid' ? (red.crew.accepted ? 'kept (same failure survived)' : 'tried and rejected (failure changed)') : red.crew.reason ?? red.crew.status);
      add('Minimality', red.oneMinimal ? '1-minimal for eligible units; target and control are protected' : 'best verified reduction; 1-minimality not established');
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

  async function historyList() {
    if (readiness?.mode !== 'local') return;
    const r=await apiFetch('/api/runs'); if (!r.ok) return;
    $('local-controls').classList.remove('hidden');
    const {runs}=await r.json(); $('history').replaceChildren(); if (!runs.length) $('history').append(el('li',{class:'muted small',text:'No saved investigations yet.'}));
    for (const run of runs) {
      const row=el('li',{},el('a',{href:`/runs/${run.id}`,text:`${run.caseId}: ${run.state} (${run.createdAt})`}));
      const remove=el('button',{type:'button',class:'btn btn-sm btn-ghost',text:'Delete'});
      remove.addEventListener('click',async()=>{ const response=await apiFetch(`/api/runs/${run.id}`,{method:'DELETE'}); if(response.ok) row.remove(); else notice('Cancel active runs before deleting them.'); });
      row.append(remove); $('history').append(row);
    }
  }

  async function init() {
    renderEvidence();
    await loadCase();
    $('run-btn').addEventListener('click', () => start());
    $('case-select').addEventListener('change', async (e) => {
      const next=cases.find(c=>c.id===e.target.value); if (!next) return;
      kase=next; renderCaseFacts();
    });
    $('token-form').addEventListener('submit', async e => { e.preventDefault(); apiToken=$('api-token').value; $('api-token').value=''; await loadCase(); await historyList(); });
    for (const action of ['cancel','pause','resume','rerun']) $(action+'-btn').addEventListener('click', async () => {
      if (!runId) return;
      const r=await apiFetch(`/api/runs/${runId}/${action}`,{method:'POST'}); const b=await r.json();
      if (!r.ok) { notice(b.error?.message ?? 'Control failed.'); return; }
      if (action==='rerun') open(b.run.id,true); else notice(action==='pause'?'Pausing before the next paired probe.':`Requested ${action}.`);
    });
    document.addEventListener('click',async e=>{
      const link=e.target.closest?.('a[href^="/api/runs/"]'); if(!link || !apiToken)return;
      e.preventDefault();
      try { const response=await apiFetch(link.getAttribute('href'));if(!response.ok)throw new Error();
        if(link.getAttribute('href').endsWith('/issue')){ $('raw').classList.remove('hidden');$('raw-pre').textContent=await response.text();return; }
        const url=URL.createObjectURL(await response.blob()),a=document.createElement('a');a.href=url;a.download=link.download||'splinter-repro.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      }catch{notice('Could not retrieve the verified artifact.');}
    });
    await historyList();
    const m = location.pathname.match(/^\/runs\/([0-9a-f-]{36})$/);
    if (m) {
      const r = await apiFetch(`/api/runs/${m[1]}`);
      if (!r.ok) {
        $('case-panel').classList.add('hidden');
        $('case-title').textContent = 'Investigation not found';
        $('case-summary').textContent = 'This run does not exist or has expired. Retention follows the server policy.';
        notice(null);
        const back = el('p', {}, el('a', { class: 'btn btn-primary', href: '/investigate', text: 'Start a new investigation' }));
        $('case-summary').after(back);
        return;
      }
      const {run} = await r.json(); kase = run.case ?? cases.find(c=>c.id===run.caseId) ?? null;
      $('case-title').textContent = kase?.title ?? `Investigation ${run.caseId}`;
      $('case-summary').textContent = kase?.summary ?? 'Saved evidence from a previously published case.';
      $('case-facts').replaceChildren();
      if(kase) $('case-facts').append(el('dt',{text:'Target'}),el('dd',{text:kase.target}),el('dt',{text:'Control'}),el('dd',{text:kase.control}));
      open(m[1], false);
    }
  }
  window.addEventListener('popstate', () => location.reload());
  init();
})();
