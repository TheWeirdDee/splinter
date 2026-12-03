import React, { useState, useEffect } from 'react';
import { useAppApi, useTheme } from '@kirocrew/app-sdk';
const h=React.createElement, base='/apps/splinter/api';
export default function Splinter() {
  const api=useAppApi(),theme=useTheme();
  const [cases,setCases]=useState([]),[selected,setSelected]=useState(''),[run,setRun]=useState(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{let alive=true;api.get(`${base}/cases`).then(v=>{if(alive){setCases(v.cases);setSelected(v.cases[0]?.id??'');}}).catch(()=>setMessage('Backend unavailable. Check the app health and permissions.'));return()=>{alive=false;};},[]);
  useEffect(()=>{
    if(!run || !['queued','baseline','crew','reducing','verifying','exporting'].includes(run.state))return;
    let alive=true;
    const timer=setInterval(()=>api.get(`${base}/runs/${run.id}`).then(v=>{if(alive)setRun(v.run);}).catch(()=>{if(alive)setMessage('Connection interrupted; saved evidence remains on the backend.');}),1500);
    return()=>{alive=false;clearInterval(timer);};
  },[run?.id,run?.state]);
  async function start(){setBusy(true);setMessage('');try{const v=await api.post(`${base}/runs`,{caseId:selected});setRun(v.run);}catch{setMessage('Could not start. Check the backend preflight, approved cases and runner capacity.');}finally{setBusy(false);}}
  return h('main',{'data-theme':theme?.mode??'dark'},
    h('h1',null,'Splinter'),h('p',null,'Compare actual tool calls. A non-call does not prove a tool was hidden.'),
    !cases.length?h('p',{role:'status'},'No approved public cases. Local cases and private integrations use the loopback web workspace.'):h('div',null,
      h('label',null,'Case ',h('select',{value:selected,onChange:e=>setSelected(e.target.value)},cases.map(c=>h('option',{key:c.id,value:c.id},c.title)))),
      h('button',{onClick:start,disabled:busy||!!run&&['queued','baseline','crew','reducing','verifying','exporting'].includes(run.state)},busy?'Starting…':'Run investigation')),
    message&&h('p',{role:'alert'},message),
    run&&h('section',null,h('h2',null,'Investigation'),h('p',{role:'status','aria-live':'polite'},run.state),h('p',null,run.message),
      run.result?.reduction&&h('p',null,`${run.result.reduction.toolsBefore} to ${run.result.reduction.toolsAfter} tools. Minimality: ${run.result.reduction.oneMinimal?'eligible neighbours checked':'not established'}.`),
      run.artifact?.status==='verified'&&h('a',{href:`${base}/runs/${run.id}/artifact`},'Download verified package'),
      h('details',null,h('summary',null,'Recorded observations'),h('pre',null,JSON.stringify(run.result?.trace??[],null,2)))))
  ;
}
