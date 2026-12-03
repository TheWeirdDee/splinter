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
    completed_candidate: ['Candidate reproduced; package unverified', 'warn'], completed_reproduced: ['Package verified under recorded conditions', 'ok'], completed_no_divergence: ['No divergence reproduced', 'warn'],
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
    cases = [];
    let ready = null;
    try {
      const [c, r] = await Promise.all([apiFetch('/api/cases'), apiFetch('/api/ready')]);
      if (!c.ok) throw new Error();
      cases = (await c.json()).cases;
      ready = r.ok ? await r.json() : null; readiness = ready;
      $('hosted-note').textContent = ready?.mode === 'local' ? 'Local execution uses your Kiro account. Review the case and tool calls before starting.' : 'Public execution runs server-approved cases only.';
      const selector = $('case-select'); selector.replaceChildren();
      for (const c of cases) selector.append(el('option', {value:c.id,text:c.title}));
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
    $('case-panel').classList.remove('hidden');
    document.title = `${kase.title} · Splinter`;
    $('case-title').textContent = kase.title;
    $('case-summary').textContent = kase.summary;
    $('case-facts').replaceChildren();
    const facts = [
      ['Tool under test', kase.target], ['Control tool', kase.control], ['Tools in the case', String(kase.tools)],
      ['Removable units', String(kase.units)], ['Transport', kase.transport], ['Provenance', kase.provenance.kind.replace(/_/g, ' ')],
      ['Predicate', kase.predicateHash.slice(0, 16) + '…'],
    ];
    for (const [k, v] of facts) $('case-facts').append(el('dt', { text: k }), el('dd', { text: v }));
    const btn = $('run-btn');
    if (!ready || !ready.platformSupported || !ready.kiro.installed || !ready.kiro.authenticated || !ready.kiro.capable) {
      btn.disabled = true; notice('Kiro preflight is incomplete: check the supported platform, CLI authentication and harness flags. Earlier runs remain viewable.');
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
      const r = await apiFetch('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify({ caseId: kase.id }) });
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
    generation++; source?.close(); runId = id; lastSeq = 0; seen.clear(); trialRows = 0; finishing = null;
    $('timeline').replaceChildren(); $('trials').replaceChildren();
    for (const key of ['diff', 'result-panel']) $(key).classList.add('hidden');
    for (const key of ['result-out','export-out','raw-pre','before','after','ref-ver','kiro-ver']) $(key).textContent = '';
    $('raw').classList.remove('hidden');
    $('ref-out').textContent = 'Not observed yet.'; $('kiro-out').textContent = 'Not observed yet.';
    $('crew-out').textContent = 'Waiting for the baseline.';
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
    const {runs}=await r.json(); $('history').replaceChildren();
    for (const run of runs) {
      const row=el('li',{},el('a',{href:`/runs/${run.id}`,text:`${run.caseId}: ${run.state} (${run.createdAt})`}));
      const remove=el('button',{type:'button',class:'btn btn-ghost',text:'Delete saved run'});
      remove.addEventListener('click',async()=>{ const response=await apiFetch(`/api/runs/${run.id}`,{method:'DELETE'}); if(response.ok) row.remove(); else notice('Cancel active runs before deleting them.'); });
      row.append(remove); $('history').append(row);
    }
  }

  async function init() {
    await loadCase();
    $('run-btn').addEventListener('click', () => start());
    $('case-select').addEventListener('change', async (e) => {
      kase=cases.find(c=>c.id===e.target.value); if (!kase) return;
      $('case-title').textContent=kase.title; $('case-summary').textContent=kase.summary;
      $('case-facts').replaceChildren(el('dt',{text:'Target'}),el('dd',{text:kase.target}),el('dt',{text:'Control'}),el('dd',{text:kase.control}));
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
