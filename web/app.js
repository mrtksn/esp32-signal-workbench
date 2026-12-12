'use strict';
const B=SignalBytes,Q=SignalSequence,M=SignalModel,C=SignalConfig,I=SignalI2C,F=SignalFlash,$=id=>document.getElementById(id),colors=C.board.colors;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=(n,d=2)=>Number.isFinite(n)?n.toLocaleString(undefined,{maximumFractionDigits:d}):'—';
let presets,selectedId,connected=false,connecting=false,demo=false,armed=false,busy=false,watching=false,watchTimer=null;
let captures=[],currentCapture=null,incoming=null,sequence=0,runEpoch=0,editorDraft=null;
let analogCaptures=[],currentAnalog=null,incomingAnalog=null,analogWatching=false,analogTimer=null;
let deviceInfo=null;const flash={info:null,base:null,file:null,data:null,inspected:null,error:'',busy:false,log:[]},FW=C.defaults.firmware,kb=n=>Math.round(n/1024).toLocaleString()+' KB';const i2cState={busy:false,scan:null,devices:[],live:null,raw:[],demoBus:null};
const states=new Map(),logs=[],updates=new Map(),tickets=new Map(),owners=new Map(),runningSequences=new Map(),activeOutputs=new Set(),payloadErrors=new Map(),editorByteErrors=new Map();let enabling=null;let updateTimer=null,toastTimer;
try{const saved=localStorage.getItem('signal-workbench.presets.v1');presets=saved?JSON.parse(saved):M.defaults();if(!Array.isArray(presets)||!presets.length)throw Error('No presets');presets=presets.map(M.migratePreset);presets.forEach(M.validatePreset);selectedId=localStorage.getItem('signal-workbench.selected')||presets[0].id;}catch{presets=M.defaults();selectedId=presets[0].id;}
try{for(const {id,marker}of C.defaults.legacy.seedPresets){if(!localStorage.getItem(marker)){if(!presets.some(p=>p.id===id))presets.push(M.defaults().find(p=>p.id===id));localStorage.setItem(marker,'1');}}}catch{}
const preset=()=>presets.find(p=>p.id===selectedId)||presets[0];
/* configError: connected, but the selected preset could not be configured, so no instrument may act on the board. */
let configError='';const ready=()=>(connected&&!configError)||demo;
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,5000);}
function notice(message,type=''){$('notice').textContent=message;$('notice').className='notice '+type;}
function log(level,message){logs.push({date:new Date().toISOString(),level,message});if(logs.length>500)logs.shift();$('logCount').textContent=logs.length;renderLog();}
function renderLog(){const search=$('logSearch').value.toLowerCase(),level=$('logLevel').value;const found=logs.filter(l=>(level==='all'||l.level===level)&&l.message.toLowerCase().includes(search));$('log').innerHTML=found.length?found.map(l=>`<div class="log-row ${l.level}"><time>${esc(new Date(l.date).toLocaleTimeString())}</time><span class="log-level">${esc(l.level)}</span><span class="log-message">${esc(l.message)}</span></div>`).join(''):'<div class="log-empty">No matching activity yet.</div>';$('log').scrollTop=$('log').scrollHeight;}
function persist(){try{localStorage.setItem('signal-workbench.presets.v1',JSON.stringify(presets));localStorage.setItem('signal-workbench.selected',selectedId);}catch{toast('Browser storage is unavailable. Export your presets to keep a copy.');}}
function download(name,data,type='application/json'){const url=URL.createObjectURL(new Blob([data],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
const transport=new SignalTransport(handleDevice,error=>{connected=false;connecting=false;armed=false;deviceInfo=null;clearRuntime();stopWatch();incoming=null;busy=false;notice(error.message+' Outputs return to their configured idle state when the device lease expires.','error');log('error',error.message);drawState();});
function drawState(){
 const boardVersion=F.version(deviceInfo?.firmware),update=connected&&flash.info&&F.newer(flash.info.firmware,deviceInfo?.firmware);
 $('connectionState').textContent=demo?'Demo · simulated':connected?'Connected'+(boardVersion?' · v'+boardVersion:''):connecting?'Connecting…':flash.busy?'Flashing…':'Disconnected';$('connectionState').className='badge '+(demo?'demo':connected?'connected':'');$('connectionState').title=connected?deviceInfo?.firmware||'':'';
 $('flashButton').disabled=demo||connecting||!navigator.serial;$('flashButton').classList.toggle('update',!!update);$('flashButton').title=!navigator.serial?'Needs Chrome or Edge':demo?'Leave the demo to flash':update?`v${flash.info.version} available`:'Flash firmware';
 $('connect').disabled=connecting||connected;$('connect').hidden=connected;$('disconnect').hidden=!connected&&!connecting;$('demoButton').textContent=demo?'Exit demo':'Try demo';$('demoButton').disabled=connecting;
 $('outputState').textContent=activeOutputs.size?activeOutputs.size+' output'+(activeOutputs.size===1?'':'s')+' active':ready()?'Ready':connected&&configError?'Not configured':'Offline';$('outputState').className='badge '+(activeOutputs.size?'armed':'');
 const inputs=preset().channels.some(c=>M.captured(c,$('captureSources').value==='all'));$('capture').disabled=!ready()||busy||!inputs;$('watch').disabled=!ready()||!inputs||(!watching&&busy);$('watch').textContent=watching?'■ Stop live view':'Start live view';
 $('capture').textContent=busy?'Capturing…':'● Capture once';
 const bus=M.bus(preset()),i2cReady=ready()&&!!bus&&(demo||!!deviceInfo?.i2c);$('i2cScan').disabled=!i2cReady||i2cState.busy;$('i2cScan').textContent=i2cState.busy?'Scanning…':'Scan bus';$('i2cRelease').disabled=!connected||!bus||i2cState.busy;$('i2cRawSend').disabled=!i2cReady;
 const analogs=preset().channels.some(c=>c.direction==='analog');$('analogCapture').disabled=!ready()||busy||!analogs;$('analogWatch').disabled=!ready()||!analogs||(!analogWatching&&busy);$('analogWatch').textContent=analogWatching?'Stop live readings':'Start live readings';
 for(const c of preset().controls){const button=$('button-'+c.id),state=states.get(c.id);if(!button)continue;const on=!!state?.on,hold=['hold','holdEdges'].includes(c.mode);button.disabled=!ready()||(!on&&payloadErrors.has(c.id));button.classList.toggle('active',on);button.setAttribute('aria-pressed',String(on));button.dataset.hold=String(hold);
  const toolbar=c.placement==='toolbar';
  const fallback=c.mode==='sequence'?(on?'Cancel sequence':'Run sequence'):c.mode==='stop'?'■ '+c.name:c.mode==='once'?'Send once':hold?(on?'RELEASE · Stop':'HOLD · Run'):on?'ON · Turn off':'OFF · Turn on';
  button.querySelector('strong').textContent=(on?c.labelOn:c.labelOff)||(toolbar?(on&&c.mode!=='once'&&c.mode!=='stop'?'Cancel / stop · '+c.name:c.name):fallback);
  button.querySelector('small').textContent=c.mode==='sequence'&&on&&state.progress?state.progress:c.name;
  button.querySelector('.power-icon').textContent=c.mode==='sequence'?'▸':c.mode==='stop'?'■':c.mode==='once'?'↗':hold?'◉':'⏻';
  const color=on?c.activeColor:c.color;button.style.background=color||M.PALETTE.mint;button.style.borderColor=color||M.PALETTE.mint;button.style.color=buttonTextColor(color||M.PALETTE.mint);

 }
}
function clearRuntime(){runEpoch++;for(const run of runningSequences.values())run.controller.abort();tickets.clear();owners.clear();activeOutputs.clear();enabling=null;updates.clear();clearTimeout(updateTimer);updateTimer=null;states.clear();drawState();}
async function stopAll(reason='Stopped all outputs'){
 clearRuntime();armed=false;drawState();
 if(connected){try{await transport.stop();}catch(e){log('error',e.message);}}
 if(ready())log('output',reason);
}
function stopWatch(){stopI2CLive();analogWatching=false;clearTimeout(analogTimer);analogTimer=null;watching=false;clearTimeout(watchTimer);watchTimer=null;drawState();}
async function configure(){
 if(connected&&M.bus(preset())&&!deviceInfo?.i2c){configError='firmware';drawState();throw Error(`This board runs ${deviceInfo?.firmware||'firmware'} without the I²C probe. Flash v2.1 with Flash (top right), or pick a preset without an I²C bus.`);}
 configError='';
 try{if(connected){const reply=await transport.command('configure',{channels:preset().channels});if(reply.armed)throw Error('Device failed to disarm during configuration.');}}
 catch(e){configError=e.message;drawState();throw e;}
 armed=false;clearRuntime();drawState();
}
async function changePreset(id){stopWatch();await stopAll('Preset changed; all outputs stopped');selectedId=id;currentCapture=null;incoming=null;currentAnalog=null;incomingAnalog=null;Object.assign(i2cState,{scan:null,devices:[],raw:[]});persist();render();if(M.bus(preset())&&preset().channels.every(c=>M.BUS_ROLES.includes(c.direction)))selectTab('i2c');if(connected)try{await configure();notice('Preset configured. Use any preset control to send a signal, or capture inputs.');}catch(e){notice(e.message,'error');}}
function unit(kind){return kind==='pwm'?'µs':kind==='duty'?'%':kind==='dshot'?'value':'level';}
function summary(s){if(['pwm','duty'].includes(s.kind))return `${num(s.hz)} Hz · ${num(s.value)} ${unit(s.kind)}`;if(s.kind==='uart')return `${s.baud} baud · 8N1 · ${s.data}`;if(s.kind==='dshot')return `DShot${s.rate} · value ${s.value} · checksum`;if(s.kind==='pulse')return `${s.pulses?.length||0} pulse segments · 1 µs steps`;if(s.kind==='highz')return 'High impedance';return `Digital ${s.value?'HIGH':'LOW'} · ${s.duration||1000} µs pulse when sent once`;}
function buttonTextColor(hex){const rgb=hex.match(/\w\w/g)?.map(v=>parseInt(v,16))||[180,243,207];return rgb[0]*.299+rgb[1]*.587+rgb[2]*.114>150?'#13251C':'#FFFFFF';}
function byteEditor(s,key){
 const format=s.encoding||'hex',endian=s.endian||'little';let value='',error='';try{value=B.decode(s.data,format,endian);}catch(e){error=e.message;}
 return `<div class="byte-editor" data-uart-key="${esc(key)}"><div class="byte-options"><label>Display / edit as<select data-byte-format>${Object.entries(B.FORMATS).map(([v,n])=>`<option value="${v}" ${v===format?'selected':''}>${n}</option>`).join('')}</select></label><label data-endian-label ${!B.TYPES[format]||B.TYPES[format][0]===1?'hidden':''}>Byte order<select data-byte-endian><option value="little" ${endian==='little'?'selected':''}>Little endian</option><option value="big" ${endian==='big'?'selected':''}>Big endian</option></select></label></div><label>Payload<textarea data-byte-value rows="2" spellcheck="false" aria-label="UART payload">${esc(value)}</textarea></label><div class="byte-status ${error?'invalid':''}" data-byte-status>${esc(error||B.fromHex(s.data).length+' / 12 bytes · changes apply when you leave the field')}</div><div class="byte-preview"><span>WIRE BYTES</span><code data-byte-hex>${esc(B.decode(s.data))}</code></div><p class="help">Text accepts \\n, \\r, \\t and \\xNN escapes. Numbers are packed as binary values; use Text to send digits such as 123.</p></div>`;
}
function bindByteEditors(root,getSignal,onCommit){
 root.querySelectorAll('[data-uart-key]').forEach(widget=>{
  const key=widget.dataset.uartKey,s=getSignal(key),format=widget.querySelector('[data-byte-format]'),endian=widget.querySelector('[data-byte-endian]'),value=widget.querySelector('[data-byte-value]'),status=widget.querySelector('[data-byte-status]'),hex=widget.querySelector('[data-byte-hex]');
  const message=(text,error=false)=>{status.textContent=text;status.classList.toggle('invalid',error);};
  const preview=()=>{try{const data=B.encode(value.value,format.value,endian.value);hex.textContent=B.decode(data);message(B.fromHex(data).length+' / 12 bytes · leave the field to apply');return data;}catch(e){message(e.message,true);return null;}};
  const commit=()=>{const data=preview();if(data===null){hex.textContent=B.decode(s.data);const error=status.textContent;message(error+' · not applied; previous bytes retained',true);onCommit(key,error,false);return false;}const changed=data!==s.data;s.data=data;s.encoding=format.value;s.endian=endian.value;value.dataset.dirty='';onCommit(key,null,changed);message(B.fromHex(data).length+' / 12 bytes · '+(changed?'updated':'ready'));return true;};
  const changeView=()=>{
   if(value.dataset.dirty){const oldFormat=s.encoding||'hex',oldEndian=s.endian||'little',nextFormat=format.value,nextEndian=endian.value;format.value=oldFormat;endian.value=oldEndian;if(!commit())return;format.value=nextFormat;endian.value=nextEndian;}
   s.encoding=format.value;s.endian=endian.value;widget.querySelector('[data-endian-label]').hidden=!B.TYPES[format.value]||B.TYPES[format.value][0]===1;
   try{value.value=B.decode(s.data,s.encoding,s.endian);message(B.fromHex(s.data).length+' / 12 bytes · ready');onCommit(key,null,false);}catch(e){value.value='';message(e.message,true);onCommit(key,e.message,false);}
  };
  value.oninput=()=>{value.dataset.dirty='true';preview();};value.onchange=commit;value.onblur=()=>{if(value.dataset.dirty)commit();};widget.commitPayload=commit;format.onchange=endian.onchange=changeView;
 });
}
function renderControl(c,toolbar){
 const ch=preset().channels[c.channel],slider=c.source==='slider'&&c.mode!=='stop';
 let fields=slider?`<div class="value-display"><input type="number" id="value-${esc(c.id)}" min="${c.min}" max="${c.max}" step="${c.step}" value="${c.value}" aria-label="${esc(c.name)} value"><span>${c.mode==='sequence'?'value':unit(c.on.kind)}</span></div><input class="control-slider" type="range" id="slider-${esc(c.id)}" min="${c.min}" max="${c.max}" step="${c.step}" value="${c.value}" aria-label="${esc(c.name)} slider"><div class="slider-bounds"><span>${num(c.min)}</span><span>${num(c.max)}</span></div>`:'';
 if(c.mode==='sequence')fields+=`<ol class="sequence-summary">${c.steps.map(step=>`<li>${step.action==='wait'?'Wait '+num(step.ms)+' ms':step.action==='stop'?'Stop all outputs':step.action==='idle'?'CH'+(step.channel+1)+' → idle':'CH'+(step.channel+1)+' · '+esc(summary(step.signal))+' · '+step.mode}</li>`).join('')}</ol>`;
 else if(c.mode!=='stop'&&c.on.kind==='uart')fields+=byteEditor(c.on,c.id);
 else if(!slider&&c.mode!=='stop')fields+=`<div class="signal-summary">${esc(summary(c.on))}</div>`;
 const badge=c.mode==='stop'?'All outputs':c.mode==='sequence'?M.controlChannels(c).map(i=>'CH'+(i+1)).join(' / '):`CH${c.channel+1} · GPIO${ch?.pin}`;
 const button=`<button id="button-${esc(c.id)}" class="control-button" aria-pressed="false" disabled><span class="power-icon" aria-hidden="true">⏻</span><span><strong>${esc(c.name)}</strong><small>${esc(c.name)}</small></span></button>`;
 return toolbar?`<div class="toolbar-control">${button}${fields?`<details class="toolbar-settings"><summary>Values / steps</summary><div>${fields}</div></details>`:''}</div>`:`<article class="control-card"><div class="control-heading"><h3>${esc(c.name)}</h3><span class="control-channel" style="--channel-color:${colors[c.channel]||colors[0]}">${esc(badge)}</span></div><p class="control-type">${esc(M.MODES[c.mode])}</p>${fields}${button}<p class="control-hint">${c.mode==='stop'?'Applies the preset’s channel idle signals and stops pending sequences.':c.mode==='sequence'?'Ordered signals and host-timed waits. Press again to cancel and idle its channels.':slider?'The slider and numeric input update repeating output live.':'Values are editable; sending uses the current payload.'}</p></article>`;
}

function render(){
 const p=preset();const boardContext={board:p.wiring.board};$('boardName').textContent=p.wiring.board.name;$('boardSummary').textContent=p.wiring.board.appCopy?.summary||'';for(const [id,key]of [['generatorFootnote','generator'],['analogVoltageNotice','analog'],['analogFootnote','analogFootnote'],['instrumentFooter','footer']])$(id).textContent=SignalWiring.template(p.wiring.board.appCopy?.[key]||'',boardContext);$('presetTitle').textContent=p.name;$('presetDescription').textContent=p.description||'';
 $('presets').innerHTML=presets.map(s=>`<button class="preset-item ${s.id===p.id?'active':''}" data-preset="${esc(s.id)}">${esc(s.name)}<small>${s.channels.filter(c=>c.direction==='out').length} OUT / ${s.channels.filter(c=>c.direction==='in').length} IN${s.channels.some(c=>c.direction==='analog')?' / '+s.channels.filter(c=>c.direction==='analog').length+' ADC':''}${M.bus(s)?' / I²C':''} · ${s.controls.length} controls</small></button>`).join('');
 $('presets').querySelectorAll('button').forEach(b=>b.onclick=()=>changePreset(b.dataset.preset));
 $('channelStrip').innerHTML=p.channels.map((c,i)=>`<div class="channel-chip" style="--channel-color:${colors[i]}"><b>CH${i+1}</b><span>${esc(c.name)} <small>· GPIO${c.pin} · ${c.direction==='in'?'IN':c.direction==='analog'?'ADC':c.direction==='out'?'OUT':c.direction.toUpperCase()}</small></span></div>`).join('');
 $('outputCount').textContent=p.channels.filter(c=>c.direction==='out').length;$('inputCount').textContent=p.channels.filter(c=>c.direction==='in').length;$('analogCount').textContent=p.channels.filter(c=>c.direction==='analog').length;$('i2cCount').textContent=M.bus(p)?'1':'';
 $('toolbarControls').innerHTML=p.controls.filter(c=>c.placement==='toolbar').map(c=>renderControl(c,true)).join('');
 const instrument=p.channels.some(c=>c.direction==='analog')?'analog':M.bus(p)&&!p.channels.some(c=>c.direction==='in')?'i2c':'analyzer';
 $('controls').innerHTML=p.controls.filter(c=>c.placement!=='toolbar').map(c=>renderControl(c,false)).join('')||`<div class="empty-card"><h3>${p.controls.length?'Your controls live in the toolbar.':instrument==='i2c'?'This preset talks to an I²C bus.':'This preset listens to inputs.'}</h3><p>${instrument==='i2c'?'Scan the bus, identify the chip and read it live in the I²C probe.':'Add controls in Edit preset, or open an input instrument.'}</p><button id="openAnalyzer" class="primary">${{analog:'Open analog inputs',i2c:'Open the I²C probe',analyzer:'Open logic analyzer'}[instrument]}</button></div>`;
 for(const c of p.controls){
  const button=$('button-'+c.id);
  if(['hold','holdEdges'].includes(c.mode)){
   const start=e=>{e.preventDefault();if(e.type==='keydown'&&e.repeat)return;activate(c).catch(showError);if(e.pointerId!==undefined)try{button.setPointerCapture(e.pointerId);}catch{}};
   const release=()=>{if(states.get(c.id)?.on)deactivate(c).catch(showError);};
   button.addEventListener('pointerdown',start);for(const type of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(type,release);
   button.addEventListener('keydown',e=>{if([' ','Enter'].includes(e.key))start(e);});button.addEventListener('keyup',e=>{if([' ','Enter'].includes(e.key)){e.preventDefault();release();}});
  }else button.onclick=()=>activate(c).catch(showError);
  if(c.source==='slider'&&c.mode!=='stop'){
   const input=$('value-'+c.id),slider=$('slider-'+c.id);
   slider.oninput=()=>changeValue(c,slider.value,input,slider);
   input.onchange=()=>{if(!input.checkValidity()){input.reportValidity();return;}changeValue(c,input.value,input,slider);};
  }
 }
 bindByteEditors($('generatorPanel'),key=>preset().controls.find(c=>c.id===key).on,(key,error,changed)=>{const c=preset().controls.find(c=>c.id===key);if(error){payloadErrors.set(key,error);drawState();return;}payloadErrors.delete(key);drawState();persist();if(changed&&states.get(key)?.on&&['continuous','hold'].includes(c.mode))scheduleSignal(c);});
 if($('openAnalyzer'))$('openAnalyzer').onclick=()=>selectTab(instrument);
 const options=p.channels.map((c,i)=>c.direction==='in'?`<option value="${i}">CH${i+1} · ${esc(c.name)}</option>`:'').join('');
 $('trigger').innerHTML='<option value="-1">Immediate</option>'+options;
 for(const id of ['roleA','roleB','roleC'])$(id).innerHTML=(id==='roleC'?'<option value="-1">Not used</option>':'')+options;
 const inputs=p.channels.flatMap((c,i)=>c.direction==='in'?[i]:[]);if(inputs.length>1)$('roleB').value=inputs[1];
 renderCapture();renderAnalog();renderI2C();drawState();
}
function showError(e){if(e.message==='Cancelled')return;toast(e.message);log('error',e.message);}
function changeValue(c,value,input,slider){
 const n=Number(value);if(!Number.isFinite(n)||n<c.min||n>c.max)return;
 try{M.validateSignal(M.resolveSignal(c,n));}catch(e){showError(e);return;}
 c.value=n;input.value=slider.value=n;persist();
 if(states.get(c.id)?.on&&['continuous','hold'].includes(c.mode))scheduleSignal(c);
}
function scheduleSignal(c){updates.set(c.channel,c);if(updateTimer)return;updateTimer=setTimeout(async()=>{updateTimer=null;const batch=[...updates.values()];updates.clear();for(const control of batch)if(states.get(control.id)?.on&&armed)try{await sendSignal(control,M.resolveSignal(control,control.value),'continuous');}catch(e){showError(e);}},40);}
function makeTicket(c,independent=false){const ticket={epoch:runEpoch,id:c.id,independent};tickets.set(c.id,ticket);return ticket;}
const validTicket=t=>t&&!t.signal?.aborted&&t.epoch===runEpoch&&(t.independent||tickets.get(t.id)===t);
async function ensureEnabled(ticket){
 if(!ready())throw Error('Connect the board first.');if(!validTicket(ticket))throw Error('Cancelled');
 if(!armed){
  if(!enabling){const epoch=runEpoch;const promise=(async()=>{if(connected)await transport.command('enable',{},8000,()=>epoch===runEpoch);if(epoch!==runEpoch)throw Error('Cancelled');armed=true;drawState();})();enabling=promise;promise.finally(()=>{if(enabling===promise)enabling=null;}).catch(()=>{});}
  await enabling;
 }
 if(!validTicket(ticket))throw Error('Cancelled');
}
async function sendSignal(c,signal,mode,ch=c.channel,ticket=tickets.get(c.id),repeatMs=c.repeatMs){
 M.validateSignal(signal);await ensureEnabled(ticket);const accept=()=>validTicket(ticket)&&owners.get(ch)===c.id;
 if(!accept())throw Error('Cancelled');
 if(!demo){if(signal.kind==='idle')await transport.command('idle',{ch},8000,accept);else await transport.command('signal',{ch,signal,mode,repeatMs},8000,accept);}
 if(signal.kind==='idle'||signal.kind==='highz'||mode==='once')activeOutputs.delete(ch);else activeOutputs.add(ch);drawState();
}
async function claimChannels(c,channels,ticket){
 for(const [id,run] of [...runningSequences])if(id!==c.id&&run.channels.some(ch=>channels.includes(ch))){run.controller.abort();await run.finished;}
 if(!validTicket(ticket))throw Error('Cancelled');
 for(const ch of channels){for(const other of preset().controls)if(other.id!==c.id&&M.controlChannels(other).includes(ch)){states.delete(other.id);tickets.delete(other.id);}updates.delete(ch);owners.set(ch,c.id);}
 drawState();
}
async function idleOwned(c,epoch){
 if(epoch!==runEpoch)return;
 for(const [ch,id] of [...owners])if(id===c.id){owners.delete(ch);activeOutputs.delete(ch);if(connected&&armed)try{await transport.command('idle',{ch});}catch(e){showError(e);}}
 drawState();
}
async function runSequence(c){
 const old=runningSequences.get(c.id);if(old){old.controller.abort();await old.finished;return;}
 const ticket=makeTicket(c),controller=new AbortController(),channels=M.controlChannels(c);ticket.signal=controller.signal;const run={controller,channels,finished:null};runningSequences.set(c.id,run);states.set(c.id,{on:true,progress:'Starting…'});drawState();
 run.finished=(async()=>{
  try{
   await claimChannels(c,channels,ticket);Q.check(controller.signal);
   await Q.execute(c.steps,{
    send:async(ch,s,mode,repeatMs)=>{Q.check(controller.signal);await sendSignal(c,s,mode,ch,ticket,repeatMs);},
    idle:async ch=>{Q.check(controller.signal);await sendSignal(c,{kind:'idle'},'once',ch,ticket);},
    stop:()=>stopAll(c.name+': stop step'),resolveSignal:step=>M.resolveStep(c,step),
    onStep:(i,n)=>{if(states.has(c.id)){states.get(c.id).progress=`Step ${i+1} / ${n}`;drawState();}}
   },controller.signal);
   if(validTicket(ticket))log('output',c.name+': sequence complete'+(demo?' [simulated]':''));
  }catch(e){controller.abort();if(e.message!=='Cancelled')showError(e);log('output',c.name+': sequence cancelled');await idleOwned(c,ticket.epoch);}
  finally{if(runningSequences.get(c.id)===run){runningSequences.delete(c.id);states.delete(c.id);if(tickets.get(c.id)===ticket)tickets.delete(c.id);}drawState();}
 })();
 await run.finished;
}
async function activate(c){
 if(!ready())return;if(c.mode==='stop'){await stopAll(c.name);return;}if(c.mode==='sequence'){await runSequence(c);return;}
 const state=states.get(c.id)||{on:false};
 if(['hold','holdEdges'].includes(c.mode)&&state.on)return;
 if(c.mode!=='once'&&state.on){await deactivate(c);return;}
 const widget=[...$('generatorPanel').querySelectorAll('[data-uart-key]')].find(w=>w.dataset.uartKey===c.id);if(widget&&!widget.commitPayload())throw Error(payloadErrors.get(c.id)||'Check the UART payload.');
 if(payloadErrors.has(c.id))throw Error(payloadErrors.get(c.id));
 const ticket=makeTicket(c,c.mode==='once'),continuous=['continuous','hold'].includes(c.mode);states.set(c.id,{on:c.mode!=='once'});drawState();
 try{await claimChannels(c,[c.channel],ticket);await sendSignal(c,M.resolveSignal(c,c.value),continuous?'continuous':'once',c.channel,ticket);if(!validTicket(ticket))return;log('output',`${c.name}: ${continuous?'started':'sent once'} · ${summary(M.resolveSignal(c,c.value))}${demo?' [simulated]':''}`);}catch(e){if(tickets.get(c.id)===ticket)states.delete(c.id);drawState();throw e;}
}
async function deactivate(c){
 const ticket=makeTicket(c);states.delete(c.id);updates.delete(c.channel);drawState();
 await claimChannels(c,[c.channel],ticket);await sendSignal(c,c.off,'once',c.channel,ticket);log('output',c.name+': off'+(demo?' [simulated]':''));
}
function handleDevice(event){
 if(event.type==='analog'){incomingAnalog={...event,signals:event.channels,presetChannels:M.clone(preset().channels),points:[],demo:false,date:new Date().toISOString()};}
 else if(event.type==='analogPoints'&&incomingAnalog?.id===event.id)incomingAnalog.points.push(...event.points);
 else if(event.type==='analogEnd'&&incomingAnalog?.id===event.id){const cap=incomingAnalog;incomingAnalog=null;if(cap.points.length!==cap.count){showError(Error('Incomplete analog capture.'));return;}finishAnalog(cap);}
 if(['ack','error'].includes(event.type)&&event.armed===false&&armed){armed=false;clearRuntime();}
 if(event.type==='timeout'){armed=false;clearRuntime();notice(event.message,'error');log('error',event.message);}
 else if(event.type==='boot'&&connected){connected=false;armed=false;clearRuntime();stopWatch();notice('Device restarted. Disconnect and reconnect before using outputs.','error');log('error','Device restarted.');transport.close().catch(()=>{});drawState();}
 else if(event.type==='error'&&!event.id){log('error',event.message);}
 else if(event.type==='capture'){incoming={...event,edges:[],channels:M.clone(preset().channels),demo:false,date:new Date().toISOString()};}
 else if(event.type==='edges'&&incoming?.id===event.id)incoming.edges.push(...event.edges);
 else if(event.type==='captureEnd'&&incoming?.id===event.id){const cap=incoming;incoming=null;if(cap.count!==cap.edges.length){showError(Error('Incomplete capture; edge count does not match.'));return;}finishCapture(cap);}
}
$('connect').onclick=()=>connectBoard();
async function connectBoard(port){
 if(connecting||flash.busy)return;demo=false;connecting=true;clearRuntime();drawState();
 try{await transport.close();deviceInfo=await transport.open(port);connected=true;connecting=false;configError='';log('connection',`${deviceInfo.firmware||'Signal Workbench firmware'} connected at 921600 baud${deviceInfo.i2c?' · I²C probe available':''}.`);
  try{await configure();notice('Board ready. Controls send only their configured signals; connecting does not start an idle waveform.');}catch(e){notice(e.message,'error');log('error',e.message);}}
 catch(e){connected=false;connecting=false;deviceInfo=null;await transport.close();notice(e.message+' New board or other firmware? Use Flash.','error');log('error',e.message);}renderI2C();renderFlash();drawState();
}
$('disconnect').onclick=async()=>{stopWatch();await stopAll('Disconnected; outputs stopped');if(connected&&deviceInfo?.i2c)await transport.command('i2cClose').catch(()=>{});connected=false;connecting=false;deviceInfo=null;await transport.close();notice('Disconnected.');renderI2C();drawState();};
$('demoButton').onclick=async()=>{
 stopWatch();if(connected){await stopAll('Entered demo; hardware outputs stopped');connected=false;deviceInfo=null;await transport.close();}demo=!demo;armed=false;Object.assign(i2cState,{scan:null,devices:[],raw:[],demoBus:null});clearRuntime();renderI2C();notice(demo?'DEMO · All signals, captures, and output actions are simulated. No GPIO is driven.':'Demo closed. Connect your ESP32 to use hardware.',demo?'demo':'');log('connection',demo?'Entered simulated demo.':'Exited demo.');drawState();
};
window.addEventListener('blur',()=>{if(armed)stopAll('Window lost focus; outputs stopped');stopWatch();});
document.addEventListener('visibilitychange',()=>{if(document.hidden){if(armed)stopAll('Tab hidden; outputs stopped');stopWatch();}});
window.addEventListener('pagehide',()=>{if(connected)transport.stop().catch(()=>{});});
function selectTab(name){document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.tab===name)));for(const n of ['generator','analyzer','analog','i2c','activity'])$(n+'Panel').hidden=n!==name;if(name==='analyzer')drawWaveform();if(name==='analog')drawAnalog();if(name==='i2c')drawI2CTrace();}
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>selectTab(b.dataset.tab));
const wiring=SignalWiring.mount({getPreset:preset,dialog:$('wiringDialog'),boardHost:$('wiringBoard'),contentHost:$('wiringCircuit'),channelSelect:$('wiringChannel'),modeSelect:$('wiringMode'),settingsHost:$('wiringSettings'),titleHost:$('wiringPresetTitle')});
$('wiringButton').onclick=$('topWiringButton').onclick=$('wiringButtonI2C').onclick=()=>wiring.open();
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>$(b.dataset.close).close());
$('logSearch').oninput=$('logLevel').onchange=renderLog;$('clearLog').onclick=()=>{logs.length=0;$('logCount').textContent='0';renderLog();};$('exportLog').onclick=()=>download('signal-workbench-log.json',JSON.stringify(logs,null,2));

async function confirmAction(title,text){$('confirmTitle').textContent=title;$('confirmText').textContent=text;$('confirmDialog').showModal();return new Promise(resolve=>{const done=value=>{$('confirmDialog').close();resolve(value);};$('confirmCancel').onclick=()=>done(false);$('confirmOK').onclick=()=>done(true);$('confirmDialog').oncancel=()=>resolve(false);});}
async function openEditor(fresh=false){stopWatch();await stopAll('Preset editor opened; outputs stopped');editorDraft=fresh?M.newPreset():M.clone(preset());$('editorTitle').textContent=fresh?'Create preset':'Edit preset';$('editName').value=editorDraft.name;$('editDescription').value=editorDraft.description||'';$('editorError').textContent='';renderEditor();$('presetEditor').showModal();}
const wiringEditor=SignalWiringEditor.mount($('wiringEditor'),()=>editorDraft,()=>refreshJson());
$('editWiring').onclick=async()=>{const selection=wiring.selection();$('wiringDialog').close();await openEditor();wiringEditor.select(selection);$('wiringEditorSection').open=true;$('wiringEditorSection').scrollIntoView({block:'start'});};
$('editPreset').onclick=()=>openEditor();$('newPreset').onclick=()=>openEditor(true);
$('duplicatePreset').onclick=async()=>{const copy=M.clone(preset());copy.id=M.uid();copy.name+=' copy';copy.controls.forEach(c=>c.id=M.uid());presets.push(copy);persist();await changePreset(copy.id);toast('Preset duplicated.');};
$('deletePreset').onclick=async()=>{if(presets.length===1){toast('Keep at least one preset. Create another before deleting this one.');return;}if(await confirmAction('Delete preset?',`Delete “${preset().name}” from this browser? Export a copy first if you want to keep it.`)){const id=selectedId;await stopAll('Preset deleted; outputs stopped');presets=presets.filter(p=>p.id!==id);await changePreset(presets[0].id);toast('Preset deleted.');}};
const getPath=(o,path)=>path.split('.').reduce((a,k)=>a[k],o);
function setPath(o,path,value){const keys=path.split('.'),key=keys.pop();keys.reduce((a,k)=>a[k],o)[key]=value;}
function field(label,path,value,type='text',extra=''){return `<label>${label}<input data-field="${path}" type="${type}" value="${esc(value)}" ${extra}></label>`;}
function selectField(label,path,value,options){return `<label>${label}<select data-field="${path}">${options.map(([v,label])=>`<option value="${esc(v)}" ${String(v)===String(value)?'selected':''}>${esc(label)}</option>`).join('')}</select></label>`;}
function signalEditor(s,path,title,idle=false){
 const kinds=idle?['highz','digital','pwm','duty']:M.KINDS;
 const names={pwm:'PWM · pulse width (µs)',duty:'PWM · duty cycle (%)',digital:'Digital level / pulse',pulse:'Raw pulse sequence',uart:'UART · bytes / text / numbers',dshot:'DShot · CRC frame',highz:'High impedance',idle:'Use channel idle signal'};
 let params='';
 if(['pwm','duty'].includes(s.kind))params=field('Frequency (Hz)',path+'.hz',s.hz??C.defaults.signal.hz,'number','min="1" max="1000000"')+field(s.kind==='pwm'?'Width (µs)':'Duty (%)',path+'.value',s.value??C.defaults.signal.value,'number','min="0" step="any"');
 if(s.kind==='digital')params=selectField('Level',path+'.value',s.value??0,[[0,'LOW · 0'],[1,'HIGH · 1']])+(!idle?field('Once pulse duration (µs)',path+'.duration',s.duration??1000,'number','min="1" max="1000000"'):'');
 if(s.kind==='uart')params=field('Baud (8N1)',path+'.baud',s.baud??115200,'number')+`<div class="wide">${byteEditor(s,path)}</div>`;
 if(s.kind==='dshot')params=selectField('Bitrate (kbit/s)',path+'.rate',s.rate??150,[[150,'DShot150'],[300,'DShot300'],[600,'DShot600']])+field('Value · 0 stop / 1–47 commands',path+'.value',s.value??0,'number','min="0" max="2047"')+selectField('Telemetry request bit',path+'.telemetry',s.telemetry??0,[[0,'No'],[1,'Yes · no return decoding']]);
 if(s.kind==='pulse')params=`<label class="wide">[level, microseconds] segments<textarea data-field="${path}.pulses" data-json="true" spellcheck="false">${esc(JSON.stringify(s.pulses||[[1,1000],[0,1000]]))}</textarea></label>`+selectField('Level after once',path+'.idleLevel',s.idleLevel??0,[[0,'LOW'],[1,'HIGH']]);
 return `<fieldset class="signal-editor"><legend>${title}</legend>${selectField('Signal type',path+'.kind',s.kind,kinds.map(k=>[k,names[k]]))}<div class="signal-params">${params}</div></fieldset>`;
}
function renderEditor(){
 const d=editorDraft;editorByteErrors.clear();
 $('channelEditor').innerHTML=d.channels.map((c,i)=>{
  const pins=c.direction==='analog'?M.ADC_PINS:c.direction==='in'?M.INPUT_PINS:M.OUTPUT_PINS;
  let settings=M.BUS_ROLES.includes(c.direction)?'<p class="help">A line of the preset’s I²C bus, driven open-drain by the I²C probe. Set its clock and pull-ups in the I²C probe tab.</p>':c.direction==='out'?signalEditor(c.idle,`channels.${i}.idle`,'Idle / stop signal',true):c.direction==='analog'?`<div class="analog-channel-fields">${selectField('ADC attenuation',`channels.${i}.attenuation`,c.attenuation??12,Object.entries(M.ADC_RANGES).map(([db,range])=>[db,db+' dB · '+range[0]+'–'+range[1]+' V characterized']))}${field('Scale / divider ratio',`channels.${i}.scale`,c.scale??1,'number','step="any"')}${field('Offset',`channels.${i}.offset`,c.offset??0,'number','step="any"')}${field('Displayed unit',`channels.${i}.unit`,c.unit??'V','text','maxlength="12"')}<p class="help">Displayed = measured volts × scale + offset. Scaling does not protect the pin; use a physical divider. ADC1 is preferred.</p></div>`:'<p class="help">Passive digital probe. No output is driven.</p>';
  return `<div class="editor-channel">${field('CH'+(i+1)+' · name',`channels.${i}.name`,c.name)}${selectField('Role',`channels.${i}.direction`,c.direction,Object.entries(C.defaults.channelRoles))}${selectField('GPIO',`channels.${i}.pin`,c.pin,pins.map(p=>[p,'GPIO'+p+(c.direction==='analog'?' · ADC'+(M.ADC1_PINS.includes(p)?'1':'2'):p>=34?' · input only':'')]))}<div class="idle-fields">${settings}</div><button type="button" class="editor-remove" data-remove-channel="${i}" aria-label="Remove channel ${i+1}">×</button></div>`;
 }).join('');
 const outputs=d.channels.flatMap((c,i)=>c.direction==='out'?[[i,`CH${i+1} · ${c.name}`]]:[]);
 $('controlEditor').innerHTML=d.controls.map((c,i)=>{
  const base=`controls.${i}`,stop=c.mode==='stop',sequence=c.mode==='sequence';
  const fields=`<div class="control-fields">${field('Button name',base+'.name',c.name)}${selectField('Button behavior',base+'.mode',c.mode,Object.entries(M.MODES))}${selectField('Placement',base+'.placement',c.placement||'card',[['card','Large card button'],['toolbar','Compact toolbar button']])}${!stop&&!sequence?selectField('Target output',base+'.channel',c.channel,outputs):''}${!stop?selectField('Value source',base+'.source',c.source,[['slider','Slider + numeric input'],['fixed','Direct signal definition']]):''}${!stop&&!sequence?field('Repeat interval (ms) · bytes/pulses',base+'.repeatMs',c.repeatMs,'number','min="1" max="1000"'):''}${field('Button color',base+'.color',c.color||M.PALETTE.mint,'color')}${field('Active color',base+'.activeColor',c.activeColor||M.PALETTE.red,'color')}${field('Label when idle (optional)',base+'.labelOff',c.labelOff||'')}${field('Label when active (optional)',base+'.labelOn',c.labelOn||'')}<button type="button" class="editor-remove" data-remove-control="${i}">Remove control</button></div>`;
  const slider=!stop&&c.source==='slider'?`<div class="slider-fields">${field('Slider minimum',base+'.min',c.min,'number','step="any"')}${field('Slider maximum',base+'.max',c.max,'number','step="any"')}${field('Step',base+'.step',c.step,'number','min="0.001" step="any"')}${field('Initial value',base+'.value',c.value,'number','step="any"')}</div>`:'';
  let content=stop?'<p class="help">This preset button applies all output channels’ configured idle signals, cancels pending actions, and disables the internal output gate. It can be renamed, colored, moved, or removed.</p>':sequence?`<div class="sequence-editor">${c.steps.map((step,j)=>renderStep(step,`${base}.steps.${j}`,i,j,outputs)).join('')}<div class="step-add"><button type="button" data-add-step="${i}:signal">＋ Signal</button><button type="button" data-add-step="${i}:wait">＋ Wait</button><button type="button" data-add-step="${i}:idle">＋ Channel idle</button></div><p class="help">Steps execute in order. Waveforms run in hardware; waits are timed by the browser. A signal step starts the waveform—add a wait before the next step if it must finish first.</p></div>`:`<div class="signal-editors">${signalEditor(c.on,base+'.on',c.source==='slider'?'On signal · value from slider':'On / press signal')}${signalEditor(c.off,base+'.off','Off / release / alternate signal')}</div>`;
  return `<details class="editor-control" open><summary>${esc(c.name)} · ${esc(M.MODES[c.mode])}</summary>${fields}${slider}${content}</details>`;
 }).join('')||'<p class="help">No generator controls. This can be an input-only preset.</p>';
 wiringEditor.render();$('channelEditor').querySelectorAll('[data-field]').forEach(bindEditorField);$('controlEditor').querySelectorAll('[data-field]').forEach(bindEditorField);
 bindByteEditors($('controlEditor'),key=>getPath(editorDraft,key),(key,error)=>{if(error)editorByteErrors.set(key,error);else editorByteErrors.delete(key);refreshJson();$('editorError').textContent=error||'';});
 document.querySelectorAll('[data-remove-channel]').forEach(b=>b.onclick=()=>{const i=Number(b.dataset.removeChannel);d.channels.splice(i,1);for(const diagram of d.wiring.diagrams){if(diagram.channels)diagram.channels=diagram.channels.filter(ch=>ch!==i).map(ch=>ch>i?ch-1:ch);for(const param of diagram.parameters)if(param.type==='channel'){if(param.value===i)param.value=null;else if(param.value>i)param.value--;}}d.controls=d.controls.filter(c=>c.mode==='stop'||!M.controlChannels(c).includes(i));d.controls.forEach(c=>{if(c.channel>i)c.channel--;for(const step of c.steps||[])if(step.channel>i)step.channel--;});renderEditor();});
 document.querySelectorAll('[data-remove-control]').forEach(b=>b.onclick=()=>{d.controls.splice(Number(b.dataset.removeControl),1);renderEditor();});
 document.querySelectorAll('[data-add-step]').forEach(b=>b.onclick=()=>{const [i,action]=b.dataset.addStep.split(':');if(d.controls[i].steps.length>=32)return;d.controls[i].steps.push(newStep(action,outputs[0]?.[0]??0));renderEditor();});
 document.querySelectorAll('[data-step-op]').forEach(b=>b.onclick=()=>{const [i,j,op]=b.dataset.stepOp.split(':'),steps=d.controls[i].steps,index=Number(j);if(op==='remove')steps.splice(index,1);else{const other=index+(op==='up'?-1:1);if(other>=0&&other<steps.length)[steps[index],steps[other]]=[steps[other],steps[index]];}renderEditor();});refreshJson();
}
function newStep(action,ch=0){return action==='wait'?{action,ms:500}:action==='idle'||action==='stop'?{action,channel:ch}:{action:'signal',channel:ch,source:'fixed',mode:'once',repeatMs:100,signal:M.signal()};}
function renderStep(step,path,i,j,outputs){
 let fields=step.action==='wait'?field('Wait (ms)',path+'.ms',step.ms,'number','min="1" max="60000"'):step.action==='stop'?'<p class="help">Stops all outputs. Must be the last step.</p>':selectField('Output',path+'.channel',step.channel,outputs);
 if(step.action==='signal')fields+=selectField('Signal operation',path+'.mode',step.mode,[['once','Send once'],['continuous','Run continuously']])+selectField('Value',path+'.source',step.source,[['fixed','Direct signal fields'],['slider','Parent control slider']])+field('Repeat interval (ms)',path+'.repeatMs',step.repeatMs,'number','min="1" max="1000"')+signalEditor(step.signal,path+'.signal','Step signal');
 return `<div class="sequence-step"><div class="step-heading"><strong>Step ${j+1}</strong><div><button type="button" data-step-op="${i}:${j}:up" aria-label="Move step ${j+1} up">↑</button><button type="button" data-step-op="${i}:${j}:down" aria-label="Move step ${j+1} down">↓</button><button type="button" data-step-op="${i}:${j}:remove">Remove</button></div></div>${selectField('Action',path+'.action',step.action,[['signal','Send a signal'],['wait','Wait'],['idle','Channel idle'],['stop','Stop all outputs']])}<div class="step-fields">${fields}</div></div>`;
}

function bindEditorField(input){input.onchange=()=>{
 try{const path=input.dataset.field;let value=input.value;if(input.dataset.json)value=JSON.parse(value);else if(input.type==='number'||/\.(pin|channel|rate|value|telemetry|idleLevel|attenuation)$/.test(path))value=Number(value);setPath(editorDraft,path,value);
  if(path.endsWith('.kind')){const parent=path.slice(0,-5),old=getPath(editorDraft,parent),s=M.signal(value,value==='digital'?1:value==='duty'?50:value==='dshot'?0:1500);if(['idle','highz'].includes(value))setPath(editorDraft,parent,{kind:value});else setPath(editorDraft,parent,{...s,...old,kind:value,value:s.value});renderEditor();}
  else if(path.endsWith('.direction')){const ch=getPath(editorDraft,path.slice(0,-10)),pins=ch.direction==='analog'?M.ADC_PINS:ch.direction==='in'?M.INPUT_PINS:M.OUTPUT_PINS;if(!pins.includes(ch.pin))ch.pin=pins.find(p=>!editorDraft.channels.some(c=>c.pin===p))??pins[0];if(ch.direction==='analog'){ch.attenuation??=12;ch.scale??=1;ch.offset??=0;ch.unit??='V';}if(M.BUS_ROLES.includes(ch.direction))editorDraft.i2c??={hz:M.I2C.hz,pullups:M.I2C.pullups};renderEditor();}
  else if(path.endsWith('.action')){const parent=path.slice(0,-7),old=getPath(editorDraft,parent);setPath(editorDraft,parent,newStep(value,old.channel??editorDraft.channels.findIndex(c=>c.direction==='out')));renderEditor();}
  else if(/^controls\.\d+\.mode$/.test(path)||path.endsWith('.source')||path.endsWith('.placement'))renderEditor();else refreshJson();$('editorError').textContent='';
 }catch(e){$('editorError').textContent=e.message;}
};}
function collectEditor(){editorDraft.name=$('editName').value.trim();editorDraft.description=$('editDescription').value.trim();return editorDraft;}
function refreshJson(){collectEditor();$('presetJson').value=JSON.stringify(editorDraft,null,2);}
$('editName').oninput=$('editDescription').oninput=refreshJson;$('refreshJson').onclick=refreshJson;
$('applyJson').onclick=()=>{try{const d=M.migratePreset(JSON.parse($('presetJson').value));M.validatePreset(d);d.id=editorDraft.id;editorDraft=d;$('editName').value=d.name;$('editDescription').value=d.description||'';renderEditor();$('editorError').textContent='';}catch(e){$('editorError').textContent=e.message;}};
$('addChannel').onclick=()=>{if(editorDraft.channels.length===8){$('editorError').textContent='The firmware supports eight simultaneous channels.';return;}const used=editorDraft.channels.map(c=>c.pin),pin=M.INPUT_PINS.find(p=>!used.includes(p));editorDraft.channels.push(M.channel('Channel '+(editorDraft.channels.length+1),pin,'in'));renderEditor();};
$('addControl').onclick=()=>{const ch=editorDraft.channels.findIndex(c=>c.direction==='out');if(ch<0){$('editorError').textContent='Add an output channel first.';return;}if(editorDraft.controls.length===24)return;editorDraft.controls.push(M.control('New control','continuous',ch));renderEditor();};
$('presetForm').onsubmit=async e=>{e.preventDefault();try{wiringEditor.check();if(editorByteErrors.size)throw Error([...editorByteErrors.values()][0]);const d=M.validatePreset(collectEditor()),index=presets.findIndex(p=>p.id===d.id);if(index<0)presets.push(M.clone(d));else presets[index]=M.clone(d);$('presetEditor').close();persist();await changePreset(d.id);toast('Preset saved.');log('connection','Saved preset: '+d.name);}catch(error){$('editorError').textContent=error.message;}};
$('exportPresets').onclick=()=>download('signal-workbench-presets.json',JSON.stringify({format:'signal-workbench/presets/3',presets},null,2));
$('importPresets').onclick=()=>$('importFile').click();$('importFile').onchange=async()=>{const file=$('importFile').files[0];if(!file)return;try{if(file.size>10000000)throw Error('Preset file must be smaller than 10 MB.');const json=JSON.parse(await file.text()),list=Array.isArray(json)?json:json.presets;if(!Array.isArray(list)||!list.length||list.length>100)throw Error('Import 1–100 presets.');const imported=list.map(p=>{const migrated=M.migratePreset(p);M.validatePreset(migrated);const copy=M.clone(migrated);copy.id=M.uid();copy.controls.forEach(c=>c.id=M.uid());return copy;});presets.push(...imported);persist();await changePreset(imported[0].id);toast(`Imported ${imported.length} presets.`);}catch(e){showError(e);}finally{$('importFile').value='';}};

async function takeCapture(){
 if(!ready()||busy)return;busy=true;drawState();
 try{if(demo)finishCapture(M.demoCapture(preset(),Number($('captureMs').value),$('captureSources').value==='all'));else await transport.command('capture',{ms:Number($('captureMs').value),triggerCh:Number($('trigger').value),triggerEdge:Number($('triggerEdge').value),includeOutputs:$('captureSources').value==='all'},20000);}
 catch(e){incoming=null;stopWatch();showError(e);}finally{busy=false;drawState();if(watching)watchTimer=setTimeout(takeCapture,150);}
}
$('capture').onclick=takeCapture;$('watch').onclick=()=>{if(watching)stopWatch();else{watching=true;takeCapture();drawState();}};
function finishCapture(cap){cap.key=++sequence;cap.name='Capture '+sequence;captures.unshift(cap);if(captures.length>10)captures.pop();currentCapture=cap;$('zoom').value=1;$('pan').value=0;cursors=[];renderCapture();log('capture',`${cap.demo?'[SIMULATED] ':''}${cap.name}: ${num(cap.duration/1000)} ms, ${cap.edges.length} changes, ${num(cap.sampleUs,3)} µs average sampling${cap.full?' · BUFFER FULL':''}${cap.triggered?'':' · TRIGGER TIMEOUT'}`);}
let cursors=[];
function renderCapture(){
 const cap=currentCapture;
 $('history').innerHTML=captures.length?captures.map(c=>`<option value="${c.key}" ${c===cap?'selected':''}>${esc(c.name)}${c.demo?' · demo':''}</option>`).join(''):'<option>No captures yet</option>';
 for(const id of ['exportCapture','exportCsv','captureToPreset'])$(id).disabled=!cap;
 $('scopeEmpty').hidden=!!cap;
 $('captureInfo').textContent=cap?`${cap.demo?'SIMULATED · ':''}${num(cap.duration/1000)} ms · ${cap.edges.length} changes · avg sample ${num(cap.sampleUs,3)} µs${cap.full?' · BUFFER FULL / TRUNCATED':''}${cap.triggered?'':' · TRIGGER NOT FOUND'}`:'No capture · connect probes, then capture';
 $('analysis').innerHTML=cap?(cap.analysis||[]).map(a=>{const ch=cap.channels[a.ch];return `<article class="analysis-card" style="--channel-color:${colors[a.ch]}"><h3>CH${a.ch+1} · ${esc(ch?.name||'Input')}</h3><div class="analysis-kind">${esc(a.kind)}</div><div class="analysis-numbers"><div><strong>${a.hz?num(a.hz):'—'}</strong><small>FREQUENCY / Hz</small></div><div><strong>${a.high?num(a.high):'—'}</strong><small>HIGH / µs</small></div><div><strong>${num(a.duty)}%</strong><small>DUTY CYCLE</small></div><div><strong>${a.edges}</strong><small>EDGES</small></div></div><details><summary>Analysis evidence</summary>${esc(a.description)}<br>Protocol labels are timing-based candidates. Sampling can miss faster edges.</details></article>`;}).join(''):'';
 updateCaptureRoles();drawWaveform();decode();
}
$('history').onchange=()=>{currentCapture=captures.find(c=>c.key===Number($('history').value));cursors=[];$('zoom').value=1;$('pan').value=0;renderCapture();};
function viewRange(){const duration=currentCapture?.duration||60000,span=duration/Number($('zoom').value),start=(duration-span)*Number($('pan').value)/1000;return{start,end:start+span,span};}
function drawWaveform(){
 const canvas=$('waveform'),wrap=$('waveformWrap'),cap=currentCapture,inputs=cap?cap.channels.flatMap((c,i)=>M.captured(c,cap.includeOutputs)?[i]:[]):[],width=wrap.clientWidth||800,height=Math.max(280,inputs.length*62+48),dpr=window.devicePixelRatio||1;
 canvas.style.height=height+'px';canvas.width=width*dpr;canvas.height=height*dpr;const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);ctx.fillStyle='#10161c';ctx.fillRect(0,0,width,height);if(!cap)return;
 const left=120,right=width-20,plot=right-left,{start,end,span}=viewRange();
 ctx.font='10px ui-monospace, monospace';
 for(let j=0;j<=8;j++){const x=left+j*plot/8;ctx.strokeStyle='#27313b';ctx.beginPath();ctx.moveTo(x,30);ctx.lineTo(x,height-18);ctx.stroke();ctx.fillStyle='#718293';ctx.fillText(num((start+j*span/8)/1000,3)+' ms',x-13,18);}
 inputs.forEach((ch,row)=>{
  const top=46+row*62,low=top+27,high=top,color=colors[ch];ctx.fillStyle=color;ctx.font='bold 11px ui-monospace, monospace';ctx.fillText('CH'+(ch+1),13,top+9);ctx.font='10px ui-monospace, monospace';ctx.fillStyle='#8192a1';ctx.fillText('GPIO'+cap.channels[ch].pin,13,top+25);
  ctx.save();ctx.beginPath();ctx.rect(left,top-3,plot,40);ctx.clip();ctx.strokeStyle=color;ctx.lineWidth=1.5;ctx.beginPath();let level=M.levelAt(cap,ch,start);ctx.moveTo(left,level?high:low);
  for(const [t,mask] of cap.edges){if(t<=start)continue;if(t>end)break;const next=(mask>>ch)&1;if(next===level)continue;const x=left+(t-start)/span*plot;ctx.lineTo(x,level?high:low);ctx.lineTo(x,next?high:low);level=next;}
  ctx.lineTo(right,level?high:low);ctx.stroke();ctx.restore();
 });
 cursors.forEach((time,i)=>{if(time<start||time>end)return;const x=left+(time-start)/span*plot;ctx.strokeStyle=i?'#ffc0ad':'#f8d788';ctx.setLineDash([4,4]);ctx.beginPath();ctx.moveTo(x,25);ctx.lineTo(x,height);ctx.stroke();ctx.setLineDash([]);});
 $('cursorReadout').textContent=cursors.length===2?`Δt ${num(Math.abs(cursors[1]-cursors[0]),3)} µs · ${num(1e6/Math.abs(cursors[1]-cursors[0]))} Hz`:cursors.length?`A ${num(cursors[0],3)} µs · click for B`:'Click two points to measure Δt';
}
$('waveform').onclick=e=>{if(!currentCapture)return;const rect=e.currentTarget.getBoundingClientRect(),x=e.clientX-rect.left;if(x<120)return;const {start,span}=viewRange(),t=start+(x-120)/(rect.width-140)*span;if(t<0||t>currentCapture.duration)return;if(cursors.length===2)cursors=[];cursors.push(t);drawWaveform();};
$('zoom').oninput=$('pan').oninput=drawWaveform;$('clearCursors').onclick=()=>{cursors=[];drawWaveform();};$('resetView').onclick=()=>{$('zoom').value=1;$('pan').value=0;cursors=[];drawWaveform();};new ResizeObserver(drawWaveform).observe($('waveformWrap'));
function decode(){
 const protocol=$('decoder').value,cap=currentCapture;$('roleALabel').hidden=false;$('roleBLabel').hidden=!['i2c','spi'].includes(protocol);$('roleCLabel').hidden=protocol!=='spi';$('baudLabel').hidden=protocol!=='uart';$('spiModeLabel').hidden=protocol!=='spi';for(const id of ['decodeFormatLabel','decodeEndianLabel','decodeOffsetLabel'])$(id).hidden=protocol!=='uart';
 if(!cap||protocol==='none'){$('decoded').innerHTML='<div class="decoded-empty">'+(!cap?'Capture a signal first.':'Inspect the timing above, or choose UART, I²C, or SPI decoding.')+'</div>';return;}
 const a=Number($('roleA').value),b=Number($('roleB').value),cs=Number($('roleC').value);let rows=[];
 if(protocol!=='uart'&&a===b){$('decoded').textContent='Data and clock need different input channels.';return;}
 if(protocol==='uart'){const baud=Number($('decodeBaud').value);if(baud<300||baud>2000000){$('decoded').textContent='Choose baud 300–2,000,000.';return;}rows=M.uartDecode(cap,a,baud);}
 if(protocol==='i2c')rows=M.i2cDecode(cap,b,a);
 if(protocol==='spi'){if(cs===a||cs===b){$('decoded').textContent='CS must be a separate channel or unused.';return;}rows=M.spiDecode(cap,b,a,cs,Number($('spiMode').value));}
 let interpreted='';
 if(protocol==='uart'&&rows.length){const good=rows.filter(r=>r.type==='UART byte'),hex=good.map(r=>r.data.slice(2)).join('');try{const offset=Number($('decodeOffset').value);if(!Number.isInteger(offset)||offset<0||offset>255)throw Error('Byte offset must be 0–255.');const view=B.inspect(hex,$('decodeFormat').value,$('decodeEndian').value,offset);interpreted=`<div class="received-values"><strong>${esc(B.FORMATS[$('decodeFormat').value])} · ${$('decodeEndian').value==='little'?'little':'big'} endian</strong><pre>${esc(view.text||'No complete values at this offset.')}</pre><p>${view.bytes} bytes after offset ${offset}${view.remainder?' · '+view.remainder+' trailing byte(s) do not form a complete value':''}${rows.length!==good.length?' · framing-error bytes excluded':''}. Groups consecutive bytes; message boundaries are not inferred.</p></div>`;}catch(e){interpreted=`<p class="error-message">${esc(e.message)}</p>`;}}
 $('decoded').innerHTML=rows.length?`${interpreted}<div class="decode-table-wrap"><table><thead><tr><th>Time / µs</th><th>Event</th><th>Value</th><th>Details</th></tr></thead><tbody>${rows.slice(0,1000).map(r=>`<tr><td>${num(r.time,3)}</td><td>${esc(r.type)}</td><td>${esc(r.data)}</td><td>${esc(r.detail)}</td></tr>`).join('')}</tbody></table></div><p class="help">${rows.length} events${rows.length>1000?' · showing first 1000':''}. Decoder settings must match the source. A captured frame may be partial.</p>`:'<div class="decoded-empty">No complete frames with these settings. Check channel roles, baud / mode, capture window, and sampling interval.</div>';
}
for(const id of ['decoder','roleA','roleB','roleC','decodeBaud','spiMode','decodeFormat','decodeEndian','decodeOffset'])$(id).onchange=decode;
$('exportCapture').onclick=()=>{if(currentCapture)download('capture-'+currentCapture.key+'.json',JSON.stringify(currentCapture,null,2));};
$('exportCsv').onclick=()=>{const c=currentCapture;if(!c)return;const header=['time_us',...c.channels.flatMap((ch,i)=>M.captured(ch,c.includeOutputs)?['CH'+(i+1)+'_GPIO'+ch.pin]:[])];const masks=[[0,c.initial],...c.edges];const rows=masks.map(([t,v])=>[t,...c.channels.flatMap((ch,i)=>M.captured(ch,c.includeOutputs)?[(v>>i)&1]:[])]);download('capture-'+c.key+'.csv',[header,...rows].map(r=>r.join(',')).join('\n'),'text/csv');};
$('captureToPreset').onclick=async()=>{
 const cap=currentCapture;if(!cap)return;const ch=Number($('roleA').value),edges=M.channelEdges(cap,ch),{start,end}=viewRange();const selected=edges.filter(e=>e[0]>=start&&e[0]<=end);if(selected.length<2){toast('Zoom to at least two edges on the selected data channel.');return;}
 if(selected.length>127){toast('More than 126 segments. Zoom into a shorter waveform first.');return;}
 const pulses=selected.slice(0,-1).map((e,i)=>[(e[1]>>ch)&1,Math.max(1,Math.round(selected[i+1][0]-e[0]))]);
 const d=M.migratePreset({id:M.uid(),name:'Captured pulse sequence',description:`${cap.demo?'Simulated':'Captured'} CH${ch+1} waveform · ${pulses.length} segments, rounded to 1 µs. Leading/trailing partial segments omitted.`,channels:[M.channel('Replay output',18)],controls:[{...M.control('Replay once','once'),source:'fixed',on:{...M.signal('pulse'),pulses}}]});
 M.validatePreset(d);presets.push(d);persist();await changePreset(d.id);await openEditor();toast('Pulse preset created. Review timing and pin before using it.');
};
async function takeAnalog(){
 if(!ready()||busy)return;
 const hz=Number($('analogHz').value),ms=Number($('analogMs').value);
 if(Math.ceil(hz*ms/1000)>1024){showError(Error('At most 1024 points per channel. Choose a shorter window or lower sample rate.'));return;}
 busy=true;drawState();
 try{
  if(demo){const signals=preset().channels.flatMap((c,i)=>c.direction==='analog'?[{ch:i,pin:c.pin,unit:M.ADC1_PINS.includes(c.pin)?1:2,attenuation:c.attenuation}]:[]),count=Math.ceil(hz*ms/1000),points=[];for(let i=0;i<count;i++){const row=[i*1e6/hz];for(let j=0;j<signals.length;j++){const mv=1000+400*Math.sin(i/hz*Math.PI*2+j);row.push(Math.round(mv/3300*4095),Math.round(mv));}points.push(row);}finishAnalog({signals,count,points,requestedHz:hz,duration:ms*1000,calibration:'Simulated values',demo:true,presetChannels:M.clone(preset().channels),date:new Date().toISOString()});}
  else await transport.command('analog',{hz,ms},ms+15000);
 }catch(e){incomingAnalog=null;analogWatching=false;showError(e);}finally{busy=false;drawState();if(analogWatching)analogTimer=setTimeout(takeAnalog,150);}
}
function finishAnalog(cap){cap.key=++sequence;cap.name='ADC '+sequence;analogCaptures.unshift(cap);if(analogCaptures.length>10)analogCaptures.pop();currentAnalog=cap;renderAnalog();log('capture',`${cap.demo?'[SIMULATED] ':''}${cap.name}: ${cap.count} points / channel · ${cap.signals.length} analog inputs · ${cap.calibration}${cap.cancelled?' · cancelled':''}`);}
function analogValue(cap,point,j){if($('analogDisplay').value==='raw')return point[1+j*2];const ch=cap.presetChannels[cap.signals[j].ch];return point[2+j*2]/1000*(ch.scale??1)+(ch.offset??0);}
function renderAnalog(){
 const cap=currentAnalog;$('analogHistory').innerHTML=analogCaptures.length?analogCaptures.map(c=>`<option value="${c.key}" ${c===cap?'selected':''}>${c.name}${c.demo?' · demo':''}</option>`).join(''):'<option>No readings yet</option>';
 $('analogExport').disabled=$('analogCsv').disabled=!cap;
 const measured=cap?.points.length>1?(cap.points.length-1)*1e6/(cap.points.at(-1)[0]-cap.points[0][0]):0;
 $('analogInfo').textContent=cap?`${cap.demo?'SIMULATED · ':''}${cap.count} points / channel · actual ${num(measured)} samples/s · ${cap.calibration}${cap.cancelled?' · cancelled':''}`:'Configure analog input channels in Edit preset, then read the ADC.';
 $('analogReadings').innerHTML=cap&&cap.points.length?cap.signals.map((signal,j)=>{const ch=cap.presetChannels[signal.ch],values=cap.points.map(p=>analogValue(cap,p,j)),last=values.at(-1),raw=cap.points.at(-1)[1+j*2],mv=cap.points.at(-1)[2+j*2],range=M.ADC_RANGES[signal.attenuation],warning=mv<range[0]*1000||mv>range[1]*1000;return `<article class="analysis-card" style="--channel-color:${colors[signal.ch]}"><h3>CH${signal.ch+1} · ${esc(ch.name)} · GPIO${signal.pin}</h3><div class="analog-value">${num(last,4)} <small>${$('analogDisplay').value==='raw'?'counts':esc(ch.unit||'V')}</small></div><div class="analysis-numbers"><div><strong>${num(Math.min(...values),4)}</strong><small>MIN</small></div><div><strong>${num(Math.max(...values),4)}</strong><small>MAX</small></div><div><strong>${num(values.reduce((a,b)=>a+b,0)/values.length,4)}</strong><small>MEAN</small></div><div><strong>${raw}</strong><small>LAST RAW / 4095</small></div></div><p class="help">ADC${signal.unit} · ${signal.attenuation} dB · ${mv} mV at pin${warning?' · Outside characterized range':''}${raw>=4090?' · ADC saturated':''}</p></article>`;}).join(''):'';
 drawAnalog();
}
function drawAnalog(){
 const canvas=$('analogWaveform'),cap=currentAnalog,width=canvas.parentElement.clientWidth||800,height=Math.max(250,(cap?.signals.length||1)*140),dpr=window.devicePixelRatio||1;canvas.style.height=height+'px';canvas.width=width*dpr;canvas.height=height*dpr;const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);ctx.fillStyle='#10161c';ctx.fillRect(0,0,width,height);ctx.font='11px ui-monospace, monospace';if(!cap?.points.length){ctx.fillStyle='#8f9baa';ctx.fillText('Analog traces appear after reading the ADC.',25,60);return;}
 const raw=$('analogDisplay').value==='raw',left=105,plot=width-left-20,lastTime=Math.max(1,cap.points.at(-1)[0]);
 cap.signals.forEach((signal,j)=>{const ch=cap.presetChannels[signal.ch],top=j*140+30,bottom=top+80,values=cap.points.map(p=>analogValue(cap,p,j)),range=M.ADC_RANGES[signal.attenuation],expected=range[1]*(ch.scale??1)+(ch.offset??0),lo=raw?0:Math.min(ch.offset??0,...values,expected),hi=raw?4095:Math.max(...values,expected,lo+.1);ctx.fillStyle=colors[signal.ch];ctx.fillText('CH'+(signal.ch+1),12,top+10);ctx.fillText('GPIO'+signal.pin,12,top+28);ctx.fillStyle='#718293';ctx.fillText(num(hi,3),left-55,top+5);ctx.fillText(num(lo,3),left-55,bottom+5);ctx.strokeStyle='#2b3642';for(let k=0;k<=4;k++){const x=left+k*plot/4;ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,bottom);ctx.stroke();ctx.fillText(num(lastTime*k/4/1000)+' ms',x-12,bottom+20);}ctx.strokeStyle=colors[signal.ch];ctx.lineWidth=1.5;ctx.beginPath();cap.points.forEach((point,i)=>{const x=left+point[0]/lastTime*plot,y=bottom-(values[i]-lo)/(hi-lo)*(bottom-top);if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);});ctx.stroke();});
}
$('analogCapture').onclick=takeAnalog;
$('analogWatch').onclick=()=>{if(analogWatching){analogWatching=false;clearTimeout(analogTimer);if(connected&&busy)transport.command('cancelCapture').catch(showError);drawState();}else{analogWatching=true;takeAnalog();drawState();}};
$('analogDisplay').onchange=renderAnalog;
$('analogHistory').onchange=()=>{currentAnalog=analogCaptures.find(c=>c.key===Number($('analogHistory').value));renderAnalog();};
$('analogExport').onclick=()=>{if(currentAnalog)download('adc-'+currentAnalog.key+'.json',JSON.stringify(currentAnalog,null,2));};
$('analogCsv').onclick=()=>{const c=currentAnalog;if(!c)return;const header=['time_us',...c.signals.flatMap(s=>['CH'+(s.ch+1)+'_raw','CH'+(s.ch+1)+'_pin_mV','CH'+(s.ch+1)+'_scaled'])];const rows=c.points.map(p=>[p[0],...c.signals.flatMap((s,j)=>{const ch=c.presetChannels[s.ch];return[p[1+j*2],p[2+j*2],p[2+j*2]/1000*(ch.scale??1)+(ch.offset??0)];})]);download('adc-'+c.key+'.csv',[header,...rows].map(r=>r.join(',')).join('\n'),'text/csv');};
new ResizeObserver(drawAnalog).observe($('analogWaveform').parentElement);

$('decodeFormat').innerHTML=Object.entries(B.FORMATS).map(([v,n])=>`<option value="${v}">${n}</option>`).join('');
persist();render();renderLog();log('connection','Workbench ready. Saved presets stay in this browser; export for backup.');

function updateCaptureRoles(){
 const all=$('captureSources').value==='all',p=preset();
 const triggers=p.channels.flatMap((c,i)=>M.captured(c,all)?[[i,c]]:[]);
 const triggerValue=$('trigger').value;
 $('trigger').innerHTML='<option value="-1">Immediate</option>'+triggers.map(([i,c])=>`<option value="${i}">CH${i+1} · ${esc(c.name)}</option>`).join('');
 if(triggers.some(([i])=>String(i)===triggerValue))$('trigger').value=triggerValue;
 const channels=currentCapture?.channels||p.channels,monitor=currentCapture?.includeOutputs||all;
 const roles=channels.flatMap((c,i)=>M.captured(c,monitor)?[[i,c]]:[]),options=roles.map(([i,c])=>`<option value="${i}">CH${i+1} · ${esc(c.name)}</option>`).join('');
 for(const id of ['roleA','roleB','roleC']){const old=$(id).value;$(id).innerHTML=(id==='roleC'?'<option value="-1">Not used</option>':'')+options;if(roles.some(([i])=>String(i)===old)||old==='-1')$(id).value=old;}
 if($('roleA').value===$('roleB').value&&roles.length>1)$('roleB').value=roles[1][0];
}
$('captureSources').onchange=()=>{updateCaptureRoles();drawState();};

/* ── I²C probe: scan the preset's bus, identify chips, read magnetometers live, raw transfers ── */
function i2cXfer(addr,write,read){
 const bus=M.bus(preset());if(!bus)return Promise.reject(Error('This preset has no I²C bus.'));
 if(demo)return (i2cState.demoBus??=new I.DemoBus()).xfer(addr,write,read);
 if(!connected)return Promise.reject(Error('Connect the board first.'));
 return transport.command('i2cXfer',{sda:bus.sda,scl:bus.scl,pullups:bus.pullups,hz:bus.hz,addr,write:I.toHex(write),read},3000).then(r=>I.fromHex(r.data));
}
/* Bus recovery for a chip that stops answering: a scan, which closes and reopens the bus and probes it. */
function resetI2C(){const bus=M.bus(preset());return demo||!bus?Promise.resolve():transport.command('i2cScan',{sda:bus.sda,scl:bus.scl,pullups:bus.pullups},10000);}
async function scanI2C(){
 const bus=M.bus(preset());if(!bus||!ready()||i2cState.busy)return;
 stopI2CLive();Object.assign(i2cState,{busy:true,scan:null,devices:[]});renderI2C();drawState();
 try{
  const result=demo?(i2cState.demoBus??=new I.DemoBus()).scan(bus):await transport.command('i2cScan',{sda:bus.sda,scl:bus.scl,pullups:bus.pullups},10000);
  i2cState.scan=result;renderI2C();
  for(const addr of result.found){const device=await I.identify(addr,i2cXfer);if(i2cState.scan!==result)return;i2cState.devices.push(device);renderI2C();}
  log('i2c',`${demo?'[SIMULATED] ':''}I²C scan on GPIO${bus.sda} / GPIO${bus.scl}: ${i2cState.devices.length?i2cState.devices.map(d=>I.address(d.addr)+(d.name?' '+d.name:'')).join(', '):result.scanned?'nothing answered':'not scanned, a line is low'}`);
 }catch(e){showError(e);}finally{i2cState.busy=false;renderI2C();drawState();}
}
function lineReport(r){
 const rows=[];
 for(const line of ['sda','scl']){const name=line.toUpperCase();
  rows.push(r.idleHigh[line]?['good',`${name} idles high`]:['bad',`${name} reads low with the bus idle: ${r.pullups||r.externalPullups[line]?'the board is unpowered, a wire is shorted, or a chip holds it':'nothing pulls it up. Turn the internal pull-ups on or add 4.7 kΩ to 3V3'}`]);
  rows.push(r.externalPullups[line]?['good',`${name} has a pull-up on the board`]:['info',`${name} has no pull-up on the board${r.pullups?'; the internal ~45 kΩ one does the work':''}`]);
 }
 if(r.timeout)rows.push(['bad','The scan stopped on a bus timeout: a line is held low or a chip stretches the clock too long.']);
 if(!r.scanned)rows.push(['bad','Not scanned: both lines must idle high first.']);
 else if(!r.found.length)rows.push(['info','Nothing answered. Check power and GND, swap SDA and SCL, and scan again.']);
 return rows;
}
function renderI2C(){
 const p=preset(),bus=M.bus(p),r=i2cState.scan;
 $('i2cBus').textContent=bus?`SDA GPIO${bus.sda} · SCL GPIO${bus.scl}`:'No bus in this preset';
 $('i2cHz').innerHTML=M.I2C.speeds.map(hz=>`<option value="${hz}" ${bus?.hz===hz?'selected':''}>${hz/1000} kHz${hz===100000?' · standard':hz===400000?' · fast':''}</option>`).join('');$('i2cHz').disabled=!bus;
 $('i2cPullups').value=String(bus?.pullups??true);$('i2cPullups').disabled=!bus;
 const compass=presets.find(x=>x.id==='i2c-compass'&&x.id!==p.id);
 const state=!bus?['error',`This preset has no I²C bus. ${compass?'Open the “'+compass.name+'” preset, or a':'A'}dd one SDA and one SCL channel in Edit preset.`]:demo?['demo','DEMO · a simulated QMC5883L compass turned by hand and a BMP280 barometer. No GPIO is driven.']:connected&&!deviceInfo?.i2c?['error',`This board runs ${deviceInfo?.firmware||'firmware'} without the I²C probe. Flash v2.1 with Flash (top right).`]:!ready()?['','Connect the board, or try demo. Then scan: the probe checks both lines, lists every address that answers and identifies each chip from its ID register.']:['','Wire the board as the wiring diagram shows, then scan. Scanning only probes addresses and reads ID registers.'];
 $('i2cNotice').className='notice '+state[0];$('i2cNotice').textContent=state[1];
 $('i2cOpenCompass').hidden=!!bus||!compass;
 $('i2cLines').innerHTML=r?`<div class="scope-head"><span>${r.demo?'SIMULATED · ':''}GPIO${r.sda} SDA · GPIO${r.scl} SCL · internal pull-ups ${r.pullups?'on':'off'} · ${r.found.length} device${r.found.length===1?'':'s'}</span></div><ul class="i2c-checks">${lineReport(r).map(([kind,text])=>`<li class="${kind}">${esc(text)}</li>`).join('')}</ul>`:'';
 $('i2cLines').hidden=!r;
 $('i2cDevices').innerHTML=i2cState.devices.map(d=>`<article class="analysis-card i2c-device"><h3>${I.address(d.addr)}</h3><div class="analysis-kind">${esc(d.name?d.name+' · '+d.kind:'Unidentified')}</div><p class="help">${esc(d.evidence)}</p>${d.hints.length?`<p class="help">Often at this address: ${esc(d.hints.join('; '))}</p>`:''}<div class="i2c-device-actions">${d.live?`<button class="primary" data-i2c-live="${d.addr}">${i2cState.live?.device.addr===d.addr?'■ Stop readout':'Live readout'}</button>`:''}<button data-i2c-dump="${d.addr}">Dump registers</button><button class="quiet" data-i2c-use="${d.addr}">Use in raw transfer</button></div></article>`).join('')+(i2cState.busy&&r?'<article class="analysis-card"><div class="analysis-kind">Identifying…</div></article>':'');
 $('i2cDevices').querySelectorAll('[data-i2c-live]').forEach(b=>b.onclick=()=>{const d=i2cState.devices.find(d=>d.addr===Number(b.dataset.i2cLive));if(i2cState.live?.device===d)stopI2CLive();else startI2CLive(d);});
 $('i2cDevices').querySelectorAll('[data-i2c-dump]').forEach(b=>b.onclick=()=>dumpI2C(Number(b.dataset.i2cDump)).catch(showError));
 $('i2cDevices').querySelectorAll('[data-i2c-use]').forEach(b=>b.onclick=()=>{$('i2cRawAddr').value=I.hex2(Number(b.dataset.i2cUse));$('i2cRawWrite').focus();});
 $('i2cLive').hidden=!i2cState.live;renderI2CLive();renderI2CRaw();
}
async function startI2CLive(device){
 stopI2CLive();const L={device,points:[],track:I.tracker(),last:null,timer:null,started:Date.now(),count:0};i2cState.live=L;renderI2C();
 try{await I.start(device,i2cXfer,resetI2C);}catch(e){if(i2cState.live===L){stopI2CLive();showError(e);}return;}
 log('i2c',`${demo?'[SIMULATED] ':''}Live readout: ${device.name} at ${I.address(device.addr)}`);stepI2CLive(L);
}
async function stepI2CLive(L){
 if(i2cState.live!==L)return;
 try{const s=await I.sample(L.device,i2cXfer,resetI2C);if(i2cState.live!==L)return;if(s.invalid){L.timer=setTimeout(()=>stepI2CLive(L),M.I2C.liveMs);return;}s.t=Date.now()-L.started;L.points.push(s);if(L.points.length>300)L.points.shift();if(!s.overflow)L.track.add(s);L.last=s;L.count++;renderI2CLive();}
 catch(e){if(i2cState.live===L){stopI2CLive();showError(e);}return;}
 if(i2cState.live===L)L.timer=setTimeout(()=>stepI2CLive(L),M.I2C.liveMs);
}
function stopI2CLive(){const L=i2cState.live;if(!L)return;clearTimeout(L.timer);i2cState.live=null;if($('i2cLive'))renderI2C();}
function fieldVerdict(b){return b<10?'Very weak for Earth’s field: check the chip’s range or wiring.':b<=70?'Plausible for Earth’s field (25–65 µT).':b<=150?'Stronger than Earth’s field: steel, a magnet or a motor is near.':'Far above Earth’s field: a magnet is close, or the reading is saturated.';}
function renderI2CLive(){
 const L=i2cState.live;if(!L){return;}
 const s=L.last,offset=L.track.offset(),f=s?I.field(s):null,fc=s&&offset?I.field(s,offset):null,coverage=L.track.coverage(),rate=L.points.length>1?(L.points.length-1)*1000/(L.points.at(-1).t-L.points[0].t):0;
 $('i2cLiveTitle').textContent=`${demo?'SIMULATED · ':''}${L.device.name} at ${I.address(L.device.addr)} · ${L.count} readings · ${num(rate,1)} per second`;
 const cell=(value,label,unit='µT')=>`<div><strong>${Number.isFinite(value)?num(value,1):'—'}${Number.isFinite(value)&&unit?' <small>'+unit+'</small>':''}</strong><small>${label}</small></div>`;
 $('i2cReadings').innerHTML=s?`<div class="analysis-numbers i2c-numbers">${cell(s.x,'X')}${cell(s.y,'Y')}${cell(s.z,'Z')}${cell(f.magnitude,'|B| FIELD')}${cell(f.angle,'ANGLE IN X–Y','°')}${cell(fc?.angle,'ANGLE · OFFSET REMOVED','°')}</div><p class="help">${esc(fieldVerdict(f.magnitude))}${s.overflow?' · OVERFLOW: the field exceeds the chip’s range':''}${s.ready?'':' · data-ready flag not set yet'}</p><p class="help">${offset?`X–Y hard-iron offset from your turns: X ${num(offset.x,1)}, Y ${num(offset.y,1)} µT (circle radius ${num(offset.radius,1)} µT, fit error ${num(offset.rms,1)} µT)${fc?` · |B| without it ${num(fc.magnitude,1)} µT`:''}.`:`Keep the board flat and turn it slowly through a full circle to measure its X–Y offset: ${coverage} of 12 directions covered so far (10 needed).`} Raw ${esc(s.raw)}</p>`:'<p class="help">Starting the chip…</p>';
 drawI2CDial(fc?.angle??f?.angle);drawI2CTrace();
}
function drawI2CDial(angle){
 const a=Number.isFinite(angle)?angle*Math.PI/180:null,x=a===null?0:Math.cos(a)*44,y=a===null?0:-Math.sin(a)*44;
 $('i2cDial').innerHTML=`<svg viewBox="-72 -72 144 144" role="img" aria-label="Field angle ${Number.isFinite(angle)?Math.round(angle)+' degrees':'unknown'}"><circle r="52" class="dial-ring"/><text x="56" y="4" class="dial-label" text-anchor="start">+X</text><text x="0" y="-57" class="dial-label" text-anchor="middle">+Y</text>${[0,90,180,270].map(d=>`<line x1="${Math.cos(d*Math.PI/180)*46}" y1="${-Math.sin(d*Math.PI/180)*46}" x2="${Math.cos(d*Math.PI/180)*52}" y2="${-Math.sin(d*Math.PI/180)*52}" class="dial-tick"/>`).join('')}${a===null?'':`<line x1="0" y1="0" x2="${x}" y2="${y}" class="dial-needle"/><circle cx="${x}" cy="${y}" r="4" class="dial-tip"/>`}<circle r="3" class="dial-hub"/></svg>`;
}
function drawI2CTrace(){
 const canvas=$('i2cTrace'),L=i2cState.live;if(!canvas||canvas.offsetParent===null)return;
 const width=canvas.parentElement.clientWidth||800,height=220,dpr=window.devicePixelRatio||1;canvas.style.height=height+'px';canvas.width=width*dpr;canvas.height=height*dpr;
 const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);ctx.fillStyle='#10161c';ctx.fillRect(0,0,width,height);ctx.font='11px ui-monospace, monospace';
 if(!L?.points.length){ctx.fillStyle='#8f9baa';ctx.fillText('X / Y / Z traces appear with the first readings.',25,60);return;}
 const pts=L.points,left=60,right=width-20,top=20,bottom=height-30,limit=Math.max(20,...pts.flatMap(p=>[Math.abs(p.x),Math.abs(p.y),Math.abs(p.z)]))*1.1,t0=pts[0].t,t1=Math.max(t0+1,pts.at(-1).t);
 const X=t=>left+(t-t0)/(t1-t0)*(right-left),Y=v=>(top+bottom)/2-v/limit*(bottom-top)/2;
 ctx.strokeStyle='#2b3642';ctx.beginPath();ctx.moveTo(left,Y(0));ctx.lineTo(right,Y(0));ctx.stroke();ctx.fillStyle='#718293';ctx.fillText('+'+num(limit,0)+' µT',4,top+4);ctx.fillText('0',40,Y(0)+4);ctx.fillText('−'+num(limit,0)+' µT',4,bottom+4);ctx.fillText(num((t1-t0)/1000,1)+' s',right-30,height-8);
 [['x',colors[0]],['y',colors[1]],['z',colors[2]]].forEach(([k,color],i)=>{ctx.strokeStyle=color;ctx.lineWidth=1.5;ctx.beginPath();pts.forEach((p,j)=>{const x=X(p.t),y=Y(p[k]);if(j)ctx.lineTo(x,y);else ctx.moveTo(x,y);});ctx.stroke();ctx.fillStyle=color;ctx.fillText(k.toUpperCase(),left+10+i*24,height-8);});
}
async function dumpI2C(addr){
 const rows=[];for(const start of [0x00,0x40,0x80,0xC0]){try{rows.push([start,await i2cXfer(addr,[start],64)]);}catch(e){rows.push([start,null,e.message]);}}
 i2cState.raw.unshift({date:new Date(),addr,dump:rows});i2cState.raw.length=Math.min(i2cState.raw.length,20);renderI2CRaw();
 log('i2c',`${demo?'[SIMULATED] ':''}Register dump of ${I.address(addr)}`);
}
async function rawI2C(){
 try{
  const addr=parseInt($('i2cRawAddr').value.replace(/^0x/i,''),16),write=I.fromHex($('i2cRawWrite').value),read=Number($('i2cRawRead').value);
  if(!Number.isInteger(addr)||addr<3||addr>0x77)throw Error('Address: hex 03–77, for example 1E.');
  if(write.length>32||!Number.isInteger(read)||read<0||read>64||(!write.length&&!read))throw Error('Write up to 32 bytes and read up to 64, at least one byte in all.');
  const entry={date:new Date(),addr,write,read};i2cState.raw.unshift(entry);i2cState.raw.length=Math.min(i2cState.raw.length,20);
  try{entry.data=await i2cXfer(addr,write,read);}catch(e){entry.error=e.message;}
  renderI2CRaw();log('i2c',`${demo?'[SIMULATED] ':''}I²C ${I.address(addr)} wrote [${I.toHex(write)}] read ${read}: ${entry.error||I.toHex(entry.data)||'ok'}`);
 }catch(e){showError(e);}
}
function renderI2CRaw(){
 const hexRow=bytes=>bytes.map(I.hex2).join(' ');
 $('i2cRaw').innerHTML=i2cState.raw.length?i2cState.raw.map(e=>e.dump?`<div class="i2c-raw-entry"><div class="i2c-raw-head"><time>${esc(e.date.toLocaleTimeString())}</time> <strong>${I.address(e.addr)}</strong> · registers 0x00–0xFF</div><div class="decode-table-wrap"><table class="i2c-dump"><thead><tr><th></th>${Array.from({length:16},(_,i)=>`<th>${I.hex2(i)}</th>`).join('')}</tr></thead><tbody>${e.dump.flatMap(([start,bytes,error])=>bytes?Array.from({length:4},(_,row)=>`<tr><th>${I.hex2(start+row*16)}</th>${bytes.slice(row*16,row*16+16).map(b=>`<td>${I.hex2(b)}</td>`).join('')}</tr>`):[`<tr><th>${I.hex2(start)}</th><td colspan="16" class="error-message">${esc(error)}</td></tr>`]).join('')}</tbody></table></div></div>`:`<div class="i2c-raw-entry"><div class="i2c-raw-head"><time>${esc(e.date.toLocaleTimeString())}</time> <strong>${I.address(e.addr)}</strong> · wrote ${e.write.length?hexRow(e.write):'nothing'} · read ${e.read}</div>${e.error?`<p class="error-message">${esc(e.error)}</p>`:e.data?`<code>${e.data.length?esc(hexRow(e.data)):'ACK'}</code>`:'<p class="help">Sending…</p>'}</div>`).join(''):'<div class="decoded-empty">Results of register dumps and raw transfers appear here.</div>';
}
$('i2cScan').onclick=scanI2C;
$('i2cRelease').onclick=async()=>{stopI2CLive();try{await transport.command('i2cClose');log('i2c','I²C pins released (high impedance).');}catch(e){showError(e);}};
function setBus(change){const p=preset(),bus=M.bus(p);if(!bus)return;p.i2c={hz:bus.hz,pullups:bus.pullups,...change};persist();log('i2c',`I²C bus: ${p.i2c.hz/1000} kHz, internal pull-ups ${p.i2c.pullups?'on':'off'}`);}
$('i2cHz').onchange=()=>setBus({hz:Number($('i2cHz').value)});
$('i2cPullups').onchange=()=>setBus({pullups:$('i2cPullups').value==='true'});
$('i2cOpenCompass').onclick=()=>changePreset('i2c-compass');
$('i2cStopLive').onclick=stopI2CLive;
$('i2cResetOffset').onclick=()=>{if(i2cState.live){i2cState.live.track=I.tracker();renderI2CLive();}};
$('i2cRawSend').onclick=rawI2C;
new ResizeObserver(drawI2CTrace).observe($('i2cTrace').parentElement);

/* ── Flash: our published firmware or a .bin from this computer, written with esptool-js ── */
async function loadFirmwareInfo(){
 for(const base of FW.sources){try{const r=await fetch(base+FW.info,{cache:'no-cache'});if(!r.ok)continue;const info=await r.json();if(info.file&&info.sha256){flash.info=info;flash.base=base;break;}}catch{}}
 renderFlash();drawState();
}
function loadEsptool(){
 if(window.esptool)return Promise.resolve(window.esptool);
 return new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='vendor/esptool.js?'+(document.querySelector('script[src*="flash.js?"]')?.src.split('?')[1]||'');s.onload=()=>window.esptool?resolve(window.esptool):reject(Error('The flasher did not load.'));s.onerror=()=>reject(Error('The flasher (vendor/esptool.js) did not load.'));document.head.append(s);});
}
const flashSource=()=>$('flashSourceFile').checked?'file':'ours';
function flashStatus(text,kind=''){$('flashStatus').hidden=!text;$('flashStatus').textContent=text;$('flashStatus').className='notice '+kind;}
function flashLog(line){flash.log.push(line);if(flash.log.length>400)flash.log.shift();$('flashLog').textContent=flash.log.join('\n');}
function renderFlash(){
 const i=flash.info,board=connected?deviceInfo?.firmware:null;
 $('flashOurs').textContent=i?`v${i.version} · ${kb(i.size)} · ${i.built} · ${i.commit}${board?F.newer(i.firmware,board)?' · newer than the board':F.version(board)===i.version?' · on the board':'':''}`:'Not available here';
 $('flashSourceOurs').disabled=!i;if(!i&&!flash.busy)$('flashSourceFile').checked=true;
 const f=flash.inspected;$('flashFileInfo').textContent=flash.error||(f?`${flash.file.name} · ${F.label(f)} · ${f.chip.name} · ${kb(f.size)}`:'A .bin from this computer');$('flashFileInfo').className=flash.error?'error-message':'';
 $('flashOffset').disabled=flashSource()!=='file'||flash.busy;if(flashSource()==='ours')$('flashOffset').value='0x0';
 $('flashStart').disabled=flash.busy||!navigator.serial||(flashSource()==='ours'?!i:!flash.inspected);$('flashStart').textContent=flash.busy?'Flashing…':'Flash';
 $('flashClose').disabled=flash.busy;['flashSourceOurs','flashSourceFile','flashFile','flashErase'].forEach(id=>{if(flash.busy)$(id).disabled=true;else if(id!=='flashSourceOurs')$(id).disabled=false;});
}
async function flashImage(){
 let data,info,offset,about;
 if(flashSource()==='ours'){
  const i=flash.info;flashStatus('Downloading v'+i.version+'…');
  const r=await fetch(flash.base+i.file,{cache:'no-cache'});if(!r.ok)throw Error('Download failed ('+r.status+').');
  data=new Uint8Array(await r.arrayBuffer());if(data.length!==i.size||await F.sha256hex(data)!==i.sha256)throw Error('The download arrived damaged (checksum). Try again.');
  info=F.inspect(data,'The firmware');offset=0;about='Signal Workbench v'+i.version;
 }else{data=flash.data;info=flash.inspected;offset=F.offset($('flashOffset').value);about=flash.file.name;}
 if(offset+data.length>FW.maxBytes)throw Error('It does not fit in 16 MB of flash at '+F.hex(offset)+'.');
 return {data,info,offset,about,ours:flashSource()==='ours'};
}
async function runFlash(){
 if(flash.busy)return;flash.log=[];$('flashLog').textContent='';$('flashProgress').hidden=true;
 let image,E;try{image=await flashImage();E=await loadEsptool();}catch(e){flashStatus(e.message,'error');return;}
 let port=transport.port||transport.lastPort;
 if(connected||connecting||transport.active){stopWatch();await stopAll('Flashing; outputs stopped');if(connected&&deviceInfo?.i2c)await transport.command('i2cClose').catch(()=>{});}
 await transport.close();connected=false;connecting=false;armed=false;deviceInfo=null;clearRuntime();
 try{port??=await navigator.serial.requestPort();}catch{flashStatus('No port picked.');renderI2C();drawState();return;}
 flash.busy=true;renderFlash();renderI2C();drawState();$('flashProgress').hidden=false;$('flashProgress').value=0;
 const term={clean(){},writeLine:flashLog,write:flashLog};let link=null,written=false;
 try{
  link=new E.Transport(port,false);const loader=new E.ESPLoader({transport:link,baudrate:FW.baud,terminal:term});
  flashStatus('Connecting… the board restarts into its bootloader');await loader.main();
  const chip=loader.chip;if(chip.IMAGE_CHIP_ID!==image.info.chip.id)throw Error(`This board is an ${chip.CHIP_NAME}; the image is for ${image.info.chip.name}. Nothing was written.`);
  const erase=$('flashErase').checked;flashStatus(`${erase?'Erasing, then writing':'Writing'} ${image.about} at ${F.hex(image.offset)}…`);
  await loader.writeFlash({fileArray:[{data:image.data,address:image.offset}],flashMode:'keep',flashFreq:'keep',flashSize:'keep',eraseAll:erase,compress:true,
   calculateMD5Hash:img=>F.md5hex(img instanceof Uint8Array?img:Uint8Array.from(img,c=>c.charCodeAt(0))),reportProgress:(_,done,size)=>{$('flashProgress').value=done/size;}});
  written=true;$('flashProgress').value=1;await loader.after('hard_reset');
  log('connection',`Flashed ${image.about} at ${F.hex(image.offset)} on the ${chip.CHIP_NAME}; written flash matches (MD5).`);
 }catch(e){
  const m=String(e?.message||e).trim().replace(/([^.!?])$/,'$1.');flashLog('error: '+m);
  flashStatus((written?'Written and checked, but the restart failed: ':'Not flashed: ')+m+(/timed? ?out|Failed to connect|sync|wrong boot mode/i.test(m)?' Hold BOOT while it connects, try another cable, or close other serial apps.':''),'error');
 }finally{try{await link?.disconnect();}catch{}flash.busy=false;renderFlash();drawState();}
 if(!written)return;
 const workbench=image.ours||image.info.app?.project===FW.project;
 if(!workbench){flashStatus('Flashed and checked. The board restarted on the new firmware.','good');return;}
 flashStatus('Flashed and checked. Reconnecting…','good');await new Promise(r=>setTimeout(r,1500));await connectBoard(port);
 flashStatus(connected?`Flashed and checked. Connected · v${F.version(deviceInfo.firmware)}.`:'Flashed and checked, but it did not reconnect. Press Connect ESP32.',connected?'good':'error');
}
$('flashButton').onclick=()=>{flashStatus('');renderFlash();$('flashDialog').showModal();};
$('flashDialog').addEventListener('cancel',e=>{if(flash.busy)e.preventDefault();});
$('flashSourceOurs').onchange=$('flashSourceFile').onchange=renderFlash;
$('flashFile').onchange=async()=>{
 const f=$('flashFile').files[0];Object.assign(flash,{file:f||null,data:null,inspected:null,error:''});
 if(f){$('flashSourceFile').checked=true;try{if(f.size>FW.maxBytes)throw Error(f.name+' is larger than 16 MB');const data=new Uint8Array(await f.arrayBuffer());flash.inspected=F.inspect(data,f.name);flash.data=data;$('flashOffset').value=F.hex(flash.inspected.offset);}catch(e){flash.error=e.message;}}
 renderFlash();
};
$('flashStart').onclick=runFlash;
loadFirmwareInfo();
