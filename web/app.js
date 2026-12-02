/* 改善日記（GitHub Pages 版）
 * 畫面與互動沿用 claude.ai artifact 版；資料改由 api.js（Apps Script Web App）讀寫。
 */
{
const RECORD_KEYS=['body','rest','sleep'];
const WEEKLY_KEYS=['time','exercise','food','screen','screenHours','daily','weekly'];
const CATS=['睡眠','上班','APCS','運動','通勤外出','生活','家庭佛堂','休閒娛樂','學習成長','未記錄'];
const PAL=['#0b7f7a','#3b6fd8','#d9822b','#8e5bd0','#c4476b','#5a9e3a','#c9a227','#2f9fb8'];
const ACTIVE=CATS.slice(1,9);
const STALE_MS=60000;
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const num=s=>{const v=parseFloat(String(s??'').replace(',','.'));return isFinite(v)?v:null};
const f1=v=>v==null?'—':String(Math.round(v*10)/10);
const color=c=>c==='未記錄'?'var(--none)':c==='睡眠'?'var(--sleep)':PAL[Math.max(0,ACTIVE.indexOf(c))%PAL.length];

/* 窄螢幕表格：每格加上欄位名稱（給 CSS 的 data-l） */
new MutationObserver(()=>{for(const c of document.querySelectorAll('.stack td:not([data-l])')){let i=0,p=c;while(p=p.previousElementSibling)i+=p.colSpan;c.dataset.l=c.closest('table').rows[0].cells[i]?.textContent||''}}).observe(document.body,{childList:true,subtree:true});

/* ---------- 日期（台灣時間） ---------- */
const tw=()=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return{d:`${p.year}-${p.month}-${p.day}`,t:`${p.hour}:${p.minute}`}};
const addDays=(s,n)=>{const d=new Date(s+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};
const WD='日一二三四五六';
const dow=s=>new Date(s+'T00:00:00Z').getUTCDay();
const lab=s=>{const d=new Date(s+'T00:00:00Z');return(d.getUTCMonth()+1)+'/'+d.getUTCDate()+'（'+WD[d.getUTCDay()]+'）'};
const short=s=>{const d=new Date(s+'T00:00:00Z');return(d.getUTCMonth()+1)+'/'+d.getUTCDate()+' '+WD[d.getUTCDay()]};
const thisWeek=()=>{const t=tw().d;return addDays(t,-((dow(t)+1)%7))};
const inWeek=(d,ws)=>typeof d==='string'&&d>=ws&&d<=addDays(ws,6);
const weekDays=ws=>[0,1,2,3,4,5,6].map(i=>addDays(ws,i));

/* ---------- 資料 ---------- */
const S={};              // key -> {status:'loading'|'ok'|'error', rows, err, at}
const inflight=new Set();
const PH={};             // 手機使用：週開始 -> {status, data:{files, appNames}, err, at}；不放 sessionStorage（事件檔可能很大）
const phInflight=new Set();
let cfg=null;
const SS_KEY='kaishan.cache.v1';

const sheetRows=v=>{
  if(!Array.isArray(v)||!v.length)return[];const cols=v[0];
  return v.slice(1).map((r,i)=>{const o={_row:i+2};cols.forEach((c,j)=>o[c]=r[j]??'');return o}).filter(o=>o[cols[0]]);
};
const photoRows=list=>(Array.isArray(list)?list:[]).map(f=>{
  const m=/^飲食_(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})(?:_(.+?))?\.[A-Za-z0-9]+$/.exec(f.name||'');
  return m?{日期:m[1],時間:m[2]+':'+m[3],餐別:m[4]||'',id:f.id,連結:f.url||''}:null;
}).filter(Boolean).sort((x,y)=>(x.日期+x.時間<y.日期+y.時間?-1:1));

/* 上次讀到的資料先放 sessionStorage，讓畫面先出現；關掉分頁就沒了 */
function persist(){
  try{const o={};for(const k in S)if(S[k].status==='ok')o[k]=S[k].rows;sessionStorage.setItem(SS_KEY,JSON.stringify({rows:o,cfg}))}catch(_){}
}
function hydrate(){
  try{const c=JSON.parse(sessionStorage.getItem(SS_KEY)||'null');if(!c)return;
    for(const k in c.rows)S[k]={status:'ok',rows:c.rows[k],at:0};
    if(c.cfg)cfg=c.cfg;
  }catch(_){}
}
function resetData(){for(const k in S)delete S[k];for(const k in PH)delete PH[k];cfg=null;photoSrc={};try{sessionStorage.removeItem(SS_KEY)}catch(_){}}

const stale=k=>!S[k]||S[k].status!=='ok'||Date.now()-S[k].at>STALE_MS;
function setState(k,st){S[k]=st;rerender(k)}
function fail(k,e){
  if(e&&e.code==='bad_token')authBanner();
  else if(e&&e.code==='no_settings'){}
  // 已經有資料的話，暫時性的錯誤不要把畫面清掉
  if(S[k]&&S[k].status==='ok'&&e.code!=='bad_token')return;
  setState(k,{status:'error',rows:[],err:e.message||'無法載入'});
}
async function load(keys,force=false){
  if(!API.settings)return;
  const want=keys.filter(k=>(force||stale(k))&&!inflight.has(k));
  if(!want.length)return;
  want.forEach(k=>{inflight.add(k);if(!S[k])S[k]={status:'loading',rows:[]}});
  const sheetKeys=want.filter(k=>k!=='photos'),jobs=[];
  if(sheetKeys.length)jobs.push(API.call('read',{keys:sheetKeys}).then(d=>{
    const at=Date.now();sheetKeys.forEach(k=>setState(k,{status:'ok',rows:sheetRows(d&&d[k]),at}));
  }).catch(e=>sheetKeys.forEach(k=>fail(k,e))));
  if(want.includes('photos'))jobs.push(API.call('listPhotos').then(d=>setState('photos',{status:'ok',rows:photoRows(d),at:Date.now()})).catch(e=>fail('photos',e)));
  await Promise.all(jobs);
  want.forEach(k=>inflight.delete(k));
  persist();
}
async function loadConfig(){
  if(!API.settings)return;
  try{cfg=await API.call('config');persist()}catch(e){if(e.code==='bad_token')authBanner()}
  applyLinks();
}
function applyLinks(){
  const set=(id,url)=>{const a=$(id);if(url&&/^https:\/\/(docs|drive)\.google\.com\//.test(url))a.href=url;else a.removeAttribute('href')};
  set('restLink',cfg&&cfg.restaurantsUrl);set('sheetLink',cfg&&cfg.spreadsheetUrl);set('photoLink',cfg&&cfg.photoFolderUrl);
}
const rows=k=>(S[k]&&S[k].rows)||[];
const ready=k=>S[k]&&S[k].status==='ok';
const stateMsg=k=>!API.settings?API.MESSAGES.no_settings:!S[k]||S[k].status==='loading'?'讀取中…':S[k].status==='ok'?'':(S[k].err||'無法載入');

function authBanner(){
  const b=$('banner');b.hidden=false;
  b.innerHTML=`${esc(API.MESSAGES.bad_token)}<br><button type="button" id="toSet">到設定</button>`;
  $('toSet').onclick=()=>{location.hash='#settings'};
}
function hideBanner(){const b=$('banner');b.hidden=true;b.innerHTML=''}

/* ---------- 分頁 ---------- */
let route='record';
function go(){
  route=location.hash==='#weekly'?'weekly':location.hash==='#settings'?'settings':'record';
  if(!API.settings)route='settings';
  for(const v of['record','weekly','settings'])$('v-'+v).hidden=route!==v;
  $('tab-record').toggleAttribute('aria-current',false);$('tab-weekly').toggleAttribute('aria-current',false);
  if(route!=='settings')$('tab-'+route).setAttribute('aria-current','page');
  document.querySelector('.tabs').hidden=!API.settings;
  $('gear').hidden=route==='settings';
  if(route==='weekly'){load([...WEEKLY_KEYS,'photos']);renderWeekly()}
  else if(route==='record'){load(RECORD_KEYS);renderRecord()}
  else renderSettings();
  window.scrollTo(0,0);
}
function rerender(k){if(k==='body'||k==='rest'||k==='sleep'){if(route==='record')renderRecord()}else if(route==='weekly')renderWeekly()}
window.addEventListener('hashchange',go);
$('gear').addEventListener('click',()=>{location.hash='#settings'});

/* ================= 記錄分頁 ================= */
const els={w:$('w'),bf:$('bf'),d:$('d'),t:$('t'),nt:$('nt'),save:$('save'),cancel:$('cancel'),msg:$('msg'),today:$('today'),rows:$('rows'),figW:$('figW'),figF:$('figF')};
let editing=null,busy=false,savedDay='';
const setNow=()=>{const n=tw();els.d.value=n.d;els.t.value=n.t};
const say=(s,k='')=>{els.msg.textContent=s;els.msg.className='msg '+k};
const body=()=>rows('body').map(r=>({row:r._row,d:r['日期'],t:r['時間'],w:num(r['體重kg']),f:num(r['體脂%']),n:r['備註']||''}));

function renderRecord(){
  const data=body(),n=tw(),today=data.filter(r=>r.d===n.d),st=S.body&&S.body.status;
  const done=(ready('body')&&today.length>0)||savedDay===n.d;
  $('form').hidden=!(editing||(st==='ok'&&!done)||st==='error');
  $('recTitle').textContent=done&&!editing?'今天量好了':'今天量了嗎';
  $('recSub').textContent=done&&!editing?'明天早上再量。要改今天這一筆，按最近紀錄裡的「改」。':'起床、上完廁所、喝水前量。存進「改善日記資料」的身體數據分頁。';
  renderEat();renderSleep();
  if(!ready('body'))els.today.textContent=stateMsg('body');
  else if(!data.length)els.today.textContent='還沒有任何紀錄。量完填上面兩格，按「存起來」。';
  else if(today.length){const r=today[today.length-1];els.today.innerHTML=`今天 ${esc(r.t)} 量過：<b>${f1(r.w)} kg</b>、<b>${f1(r.f)} %</b>`}
  else{const r=data[data.length-1];els.today.innerHTML=`今天還沒量。上次 ${esc(r.d.slice(5))} ${esc(r.t)}：<b>${f1(r.w)} kg</b>、<b>${f1(r.f)} %</b>`}
  const last=data.slice(-14).reverse(),lastRow=data.length?data[data.length-1].row:-1;
  els.rows.innerHTML=last.map(r=>`<tr><td>${esc(r.d.slice(5))}</td><td>${esc(r.t)}</td><td class="r">${f1(r.w)}</td><td class="r">${f1(r.f)}</td><td>${r.row===lastRow?'<button class="edit" type="button" data-edit="1">改</button>':''}</td></tr>`).join('')||`<tr><td colspan="5" class="muted" data-l="">${ready('body')?'還沒有紀錄':esc(stateMsg('body'))}</td></tr>`;
  draw(els.figW,'w','kg');draw(els.figF,'f','%');
}
/* ---------- 現在吃什麼 ---------- */
const SLOTS=[{n:'早餐',s:300,e:630,m:['早餐']},{n:'午餐',s:630,e:840,m:['午餐']},{n:'下午茶',s:840,e:1020,m:['下午茶','點心','飲料']},{n:'晚餐',s:1020,e:1260,m:['晚餐']},{n:'宵夜',s:1260,e:1740,m:['宵夜']}];
const hm=m=>{m=((m%1440)+1440)%1440;return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')};
const parseHours=str=>{
  const t=String(str||'').trim();if(!t)return null;
  if(/24\s*(小時|h|hr)/i.test(t))return[[0,1440]];
  const out=[];
  for(const part of t.replace(/：/g,':').replace(/\s*[-~～—–－至到]\s*/g,'-').split(/[,，、;；\s]+/)){
    const m=/^(\d{1,2})(?::(\d{2}))?-(\d{1,2})(?::(\d{2}))?$/.exec(part);if(!m)continue;
    const a=+m[1]*60+(+m[2]||0);let b=+m[3]*60+(+m[4]||0);if(b<=a)b+=1440;out.push([a,b]);
  }
  return out.length?out:null;
};
const restaurants=()=>rows('rest').map(r=>({name:r['店名'],meals:String(r['餐別']||'').split(/[、,，\/\s]+/).filter(Boolean),kind:r['類型']||'',hours:parseHours(r['營業時間']),rawHours:String(r['營業時間']||'').trim(),off:String(r['公休']||''),how:r['方式']||'',note:r['備註']||'',map:/^https:\/\/(www\.)?google\.com\/maps\//.test(r['地圖']||'')?r['地圖']:''}));
const offToday=(off,d)=>{const c=WD[d];return!!off&&(off.includes(c)||(d===0&&/天/.test(off)))};
function openState(r,now,d){
  if(offToday(r.off,d))return{open:false};
  if(!r.hours)return{open:null,txt:r.rawHours?'營業時間：'+r.rawHours:'營業時間未填'};
  for(const[a,b]of r.hours){for(const x of[now,now+1440]){if(x>=a&&x<b)return{open:true,soon:b-x<=30,txt:(b-x<=30?'快打烊・':'營業中・')+'到 '+hm(b)}}}
  return{open:false};
}
function renderEat(){
  const cap=$('eatCap'),box=$('eats');
  if(!ready('rest')){cap.textContent=stateMsg('rest');box.innerHTML='';return}
  const n=tw(),[H,M]=n.t.split(':').map(Number),now=H*60+M,mm=now<300?now+1440:now;
  const d=dow(n.d),slot=SLOTS.find(s=>mm>=s.s&&mm<s.e)||SLOTS[0];
  const list=restaurants().filter(r=>r.name&&r.meals.some(x=>slot.m.includes(x))).map(r=>({...r,...openState(r,now,d)})).filter(r=>r.open!==false).sort((a,b)=>(a.open?0:1)-(b.open?0:1));
  cap.textContent=`${n.t}・${slot.n}時段（${hm(slot.s)}–${hm(slot.e)}）`;
  if(!list.length){const nx=SLOTS[(SLOTS.indexOf(slot)+1)%SLOTS.length];box.innerHTML=`<p class="muted">這個時段常去的店都沒開，或清單裡還沒有${esc(slot.n)}的店。${esc(hm(nx.s))} 起換成${esc(nx.n)}推薦。</p>`;return}
  box.innerHTML=list.map(r=>`<div class="eat-i"><div><b>${r.map?`<a href="${esc(r.map)}" target="_blank" rel="noopener">${esc(r.name)}</a>`:esc(r.name)}</b><span class="muted">${esc([r.kind,r.how].filter(Boolean).join('・'))}${r.note?'・'+esc(r.note):''}</span></div><span class="st${r.open?(r.soon?' soon':' ok'):''}">${esc(r.txt)}</span></div>`).join('');
}
setInterval(()=>{if(route==='record'&&!document.hidden)renderEat()},60000);

const series=key=>{
  const byDay=new Map();for(const r of body()){if(r[key]!=null)byDay.set(r.d,r[key])}
  const pts=[...byDay].map(([d,v])=>({d,v,ts:Date.parse(d+'T00:00:00+08:00')})).filter(p=>isFinite(p.ts)).sort((a,b)=>a.ts-b.ts).slice(-60);
  return pts.map(p=>{const win=pts.filter(q=>q.ts<=p.ts&&q.ts>p.ts-7*864e5);return{...p,avg:win.reduce((a,b)=>a+b.v,0)/win.length}});
};
function draw(box,key,unit){
  if(box.offsetParent===null)return;
  const pts=series(key);
  if(pts.length<2){box.innerHTML=`<div class="empty">${pts.length?'再量幾天就會出現趨勢線':'有紀錄後這裡會畫出趨勢'}</div>`;return}
  const W=box.clientWidth,H=box.clientHeight,L=W<520?34:42,R=12,T=14,B=26;
  const vs=pts.flatMap(p=>[p.v,p.avg]);let lo=Math.min(...vs),hi=Math.max(...vs);const pad=Math.max(.4,(hi-lo)*.15);lo-=pad;hi+=pad;
  const t0=pts[0].ts,t1=pts[pts.length-1].ts;
  const x=ts=>L+(W-L-R)*((ts-t0)/((t1-t0)||1)),y=v=>T+(H-T-B)*(1-(v-lo)/(hi-lo));
  const ticks=[lo+pad,(lo+hi)/2,hi-pad].map(v=>Math.round(v*10)/10);
  const line=pts.map((p,i)=>(i?'L':'M')+x(p.ts).toFixed(1)+' '+y(p.avg).toFixed(1)).join(' ');
  const fmt=ts=>{const d=new Date(ts+8*36e5);return(d.getUTCMonth()+1)+'/'+d.getUTCDate()};
  box.innerHTML=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${key==='w'?'體重':'體脂'}趨勢">
  ${ticks.map(v=>`<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L-6}" y="${y(v)+4}" text-anchor="end" font-size="12" fill="var(--mute)">${v}</text>`).join('')}
  ${pts.map(p=>`<circle cx="${x(p.ts)}" cy="${y(p.v)}" r="3" fill="var(--mute)" opacity=".55"/>`).join('')}
  <path d="${line}" fill="none" stroke="var(--acc)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
  <text x="${L}" y="${H-7}" font-size="12" fill="var(--mute)">${fmt(t0)}</text>
  <text x="${W-R}" y="${H-7}" font-size="12" fill="var(--mute)" text-anchor="end">${fmt(t1)}　7 天平均 ${pts[pts.length-1].avg.toFixed(1)} ${unit}</text></svg>`;
}
const ro=new ResizeObserver(()=>{if(route==='record'){draw(els.figW,'w','kg');draw(els.figF,'f','%')}});ro.observe(els.figW);ro.observe(els.figF);

function startEdit(){
  const data=body(),r=data[data.length-1];if(!r)return;editing=r;
  els.w.value=r.w==null?'':f1(r.w);els.bf.value=r.f==null?'':f1(r.f);els.d.value=r.d;els.t.value=r.t;els.nt.value=r.n.replace(/^'/,'');
  els.save.textContent='更新這一筆';els.cancel.hidden=false;renderRecord();say(`正在修改 ${r.d} ${r.t} 那一筆`);window.scrollTo(0,0);els.w.focus();
}
function stopEdit(){editing=null;els.save.textContent='存起來';els.cancel.hidden=true;els.w.value='';els.bf.value='';els.nt.value='';setNow();if(route==='record')renderRecord()}
async function submit(ev){
  ev.preventDefault();if(busy)return;
  if(!API.settings){say(API.MESSAGES.no_settings,'bad');return}
  const w=num(els.w.value),f=num(els.bf.value);
  if(w==null&&f==null){say('體重或體脂至少填一個。','bad');els.w.focus();return}
  if(w!=null&&(w<30||w>200)){say('體重看起來不太對，請再確認一下。','bad');els.w.focus();return}
  if(f!=null&&(f<3||f>70)){say('體脂看起來不太對，請再確認一下。','bad');els.bf.focus();return}
  if(!els.d.value||!els.t.value){say('請填日期和時間。','bad');return}
  const row={date:els.d.value,time:els.t.value,weight:w??'',bodyFat:f??'',note:els.nt.value.trim()};
  busy=true;els.save.disabled=true;say(editing?'更新中…':'存檔中…');
  try{
    if(editing)await API.call('updateBody',{rowNumber:editing.row,row});
    else await API.call('appendBody',{row});
    const wasEdit=!!editing;if(!wasEdit&&row.date===tw().d)savedDay=row.date;stopEdit();
    say(wasEdit?'已更新。':`已存：${row.date.slice(5)} ${row.time}　${w??'–'} kg、${f??'–'} %`,'good');
    load(['body'],true);
  }catch(e){
    const amb=['network','server_unavailable','server_error'].includes(e.code);
    say(e.message+(amb?' 可能已經存進去了，請先看下面的最近紀錄再決定要不要重按。':''),'bad');
    if(e.code==='bad_token')authBanner();
    if(amb||e.code==='conflict')load(['body'],true);
  }finally{busy=false;els.save.disabled=false}
}
$('form').addEventListener('submit',submit);
els.cancel.addEventListener('click',()=>{stopEdit();say('')});
els.rows.addEventListener('click',e=>{if(e.target.closest('[data-edit]'))startEdit()});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)return;if(!editing&&!els.w.value)setNow();
  if(route==='record'){load(RECORD_KEYS);renderRecord()}else if(route==='weekly')load([...WEEKLY_KEYS,'photos']);
});

/* ================= 睡眠（記錄分頁） ================= */
const sl={form:$('slForm'),ring:$('ring'),arc:$('ringArc'),dur:$('ringDur'),span:$('ringSpan'),ks:$('knobStart'),ke:$('knobEnd'),start:$('slStart'),end:$('slEnd'),note:$('slNote'),save:$('slSave'),cancel:$('slCancel'),msg:$('slMsg'),today:$('slToday'),rows:$('slRows'),title:$('slTitle'),sub:$('slSub')};
const RC=150,RR=118,STEP=5;
let slVal={s:23*60+30,e:7*60+30},slEditing=null,slBusy=false,slSavedDay='',slDirty=false,slDrag=null;
const toMin=t=>{const m=/^(\d{2}):(\d{2})$/.exec(t||'');return m?+m[1]*60+ +m[2]:null};
const slMinutes=(s,e)=>(e-s+1440)%1440;
const durTxt=m=>{const h=Math.floor(m/60),r=m%60;return h+' 小時'+(r?' '+r+' 分':'')};
const sleepRows=()=>rows('sleep').map(r=>({row:r._row,d:r['日期'],s:r['入睡'],e:r['起床'],h:num(r['時數']),n:r['備註']||''}));
const pt=(m,r=RR)=>{const a=m/1440*2*Math.PI;return[RC+r*Math.sin(a),RC-r*Math.cos(a)]};

/* 刻度：每小時一格，每 3 小時標數字 */
$('ringTicks').innerHTML=Array.from({length:24},(_,h)=>{
  const[x1,y1]=pt(h*60,RR-22),[x2,y2]=pt(h*60,RR-(h%3?28:32));
  const lab=h%3?'':(()=>{const[x,y]=pt(h*60,RR-46);return`<text x="${x.toFixed(1)}" y="${(y+5).toFixed(1)}" text-anchor="middle">${h}</text>`})();
  return`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`+lab;
}).join('');

function drawRing(){
  const{s,e}=slVal,span=slMinutes(s,e);
  const[x1,y1]=pt(s),[x2,y2]=pt(e);
  sl.arc.setAttribute('d',span?`M${x1.toFixed(2)} ${y1.toFixed(2)}A${RR} ${RR} 0 ${span>720?1:0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`:'');
  sl.ks.setAttribute('transform',`translate(${x1.toFixed(2)} ${y1.toFixed(2)})`);
  sl.ke.setAttribute('transform',`translate(${x2.toFixed(2)} ${y2.toFixed(2)})`);
  for(const[k,v]of[[sl.ks,s],[sl.ke,e]]){k.setAttribute('aria-valuenow',v);k.setAttribute('aria-valuetext',hm(v))}
  sl.dur.textContent=durTxt(span);sl.span.textContent=hm(s)+' → '+hm(e);
  if(document.activeElement!==sl.start)sl.start.value=hm(s);
  if(document.activeElement!==sl.end)sl.end.value=hm(e);
}
function setSleep(which,m){m=((Math.round(m/STEP)*STEP)%1440+1440)%1440;if(slVal[which]===m)return;slVal={...slVal,[which]:m};slDirty=true;drawRing()}
const ringMin=ev=>{const r=sl.ring.getBoundingClientRect(),x=ev.clientX-(r.left+r.width/2),y=ev.clientY-(r.top+r.height/2);let a=Math.atan2(x,-y);if(a<0)a+=2*Math.PI;return a/(2*Math.PI)*1440};
const angDist=(a,b)=>{const d=Math.abs(a-b)%1440;return Math.min(d,1440-d)};
sl.ring.addEventListener('pointerdown',ev=>{
  const m=ringMin(ev),k=ev.target.closest('.knob');
  slDrag=k?(k===sl.ks?'s':'e'):(angDist(m,slVal.s)<=angDist(m,slVal.e)?'s':'e');
  sl.ring.setPointerCapture(ev.pointerId);sl.ring.classList.add('dragging');
  (slDrag==='s'?sl.ks:sl.ke).focus({preventScroll:true});setSleep(slDrag,m);ev.preventDefault();
});
sl.ring.addEventListener('pointermove',ev=>{if(slDrag)setSleep(slDrag,ringMin(ev))});
const endDrag=()=>{slDrag=null;sl.ring.classList.remove('dragging')};
sl.ring.addEventListener('pointerup',endDrag);sl.ring.addEventListener('pointercancel',endDrag);
for(const[k,which]of[[sl.ks,'s'],[sl.ke,'e']])k.addEventListener('keydown',ev=>{
  const d={ArrowUp:STEP,ArrowRight:STEP,ArrowDown:-STEP,ArrowLeft:-STEP,PageUp:60,PageDown:-60}[ev.key];
  if(d==null)return;ev.preventDefault();setSleep(which,slVal[which]+d);
});
for(const[inp,which]of[[sl.start,'s'],[sl.end,'e']])inp.addEventListener('input',()=>{const m=toMin(inp.value);if(m!=null){slVal={...slVal,[which]:m};slDirty=true;drawRing()}});

function renderSleep(){
  const data=sleepRows(),n=tw(),st=S.sleep&&S.sleep.status,today=data.find(r=>r.d===n.d);
  const done=(ready('sleep')&&!!today)||slSavedDay===n.d;
  sl.form.hidden=!(slEditing||(st==='ok'&&!done)||st==='error');
  sl.title.textContent=slEditing?'修改 '+lab(slEditing.d)+' 的睡眠':done?'昨晚的睡眠記好了':'昨晚睡了多久';
  sl.sub.textContent=slEditing?'拖圓圈上的「睡」和「起」，或直接改下面的時間。':done?'今天已經記了。要改，按下面表格裡的「改」。':'拖圓圈上的「睡」和「起」，或直接改下面的時間。日期記在今天（起床那天）。';
  // 還沒動過的話，預設用上一次的時間
  if(!slEditing&&!slDirty&&data.length){const last=data[data.length-1],s=toMin(last.s),e=toMin(last.e);if(s!=null&&e!=null)slVal={s,e}}
  drawRing();
  if(!ready('sleep'))sl.today.textContent=stateMsg('sleep');
  else if(today)sl.today.innerHTML=`今天已經記了：${esc(today.s)} 睡、${esc(today.e)} 起，共 <b>${f1(today.h)}</b> 小時`;
  else if(!data.length)sl.today.textContent='還沒有睡眠紀錄。拖好時間按「存起來」。';
  else{const r=data[data.length-1];sl.today.innerHTML=`今天還沒記。上次 ${esc(r.d.slice(5))}：${esc(r.s)} → ${esc(r.e)}，<b>${f1(r.h)}</b> 小時`}
  sl.rows.innerHTML=data.slice(-14).reverse().map(r=>`<tr${slEditing&&slEditing.row===r.row?' class="on"':''}><td>${esc(r.d.slice(5))}</td><td>${esc(r.s)}</td><td>${esc(r.e)}</td><td class="r">${f1(r.h)}</td><td><button class="edit" type="button" data-sl="${r.row}">改</button></td></tr>`).join('')||`<tr><td colspan="5" class="muted" data-l="">${ready('sleep')?'還沒有紀錄':esc(stateMsg('sleep'))}</td></tr>`;
}
const slSay=(s,k='')=>{sl.msg.textContent=s;sl.msg.className='msg '+k};
function slStartEdit(rowNo){
  const r=sleepRows().find(x=>x.row===rowNo);if(!r)return;
  const s=toMin(r.s),e=toMin(r.e);slEditing=r;slVal={s:s??slVal.s,e:e??slVal.e};slDirty=false;
  sl.note.value=r.n.replace(/^'/,'');sl.save.textContent='更新這一筆';sl.cancel.hidden=false;
  renderSleep();slSay(`正在修改 ${r.d} 那一筆`);sl.title.scrollIntoView({block:'start',behavior:'smooth'});
}
function slStopEdit(){slEditing=null;slDirty=false;sl.note.value='';sl.save.textContent='存起來';sl.cancel.hidden=true;if(route==='record')renderSleep()}
sl.form.addEventListener('submit',async ev=>{
  ev.preventDefault();if(slBusy)return;
  if(!API.settings){slSay(API.MESSAGES.no_settings,'bad');return}
  const span=slMinutes(slVal.s,slVal.e);
  if(span<10){slSay('入睡和起床時間太接近了。','bad');return}
  const row={date:slEditing?slEditing.d:tw().d,start:hm(slVal.s),end:hm(slVal.e),note:sl.note.value.trim()};
  slBusy=true;sl.save.disabled=true;slSay(slEditing?'更新中…':'存檔中…');
  try{
    if(slEditing)await API.call('updateSleep',{rowNumber:slEditing.row,expectDate:slEditing.d,row});
    else await API.call('appendSleep',{row});
    const wasEdit=!!slEditing;if(!wasEdit)slSavedDay=row.date;slStopEdit();
    slSay(wasEdit?'已更新。':`已存：${row.start} → ${row.end}，${durTxt(span)}`,'good');
    load(['sleep'],true);
  }catch(e){
    const amb=['network','server_unavailable','server_error'].includes(e.code);
    slSay(e.message+(amb?' 可能已經存進去了，請先看下面的最近睡眠再決定要不要重按。':''),'bad');
    if(e.code==='bad_token')authBanner();
    if(amb||e.code==='conflict')load(['sleep'],true);
  }finally{slBusy=false;sl.save.disabled=false}
});
sl.cancel.addEventListener('click',()=>{slStopEdit();slSay('')});
sl.rows.addEventListener('click',e=>{const b=e.target.closest('[data-sl]');if(b)slStartEdit(+b.dataset.sl)});
drawRing();

/* ================= 週總整分頁 ================= */
let ws=thisWeek(),photoId='',photoSrc={};
document.querySelectorAll('.wnav [data-step]').forEach(b=>b.addEventListener('click',()=>{
  const s=+b.dataset.step;ws=s===0?thisWeek():addDays(ws,s);photoId='';renderWeekly();
}));
const wk=k=>rows(k).filter(r=>inWeek(r['日期'],ws));
const byDate=(a,b)=>(a['日期']<b['日期']?-1:a['日期']>b['日期']?1:0);
const placeholder=(k,cols)=>ready(k)?'':`<tr><td colspan="${cols}" class="muted" data-l="">${esc(stateMsg(k))}</td></tr>`;

function renderWeekly(){
  $('wrange').textContent=lab(ws)+' – '+lab(addDays(ws,6));
  const time=wk('time'),ex=wk('exercise'),sc=wk('screen'),sh=wk('screenHours');
  const sum=c=>Math.round(time.filter(r=>r['類別']===c).reduce((s,r)=>s+(+r['小時']||0),0)*10)/10;
  const macH=Math.round(sc.reduce((s,r)=>s+(+r['分鐘']||0),0)/6)/10;
  const late=new Set(sh.filter(r=>+r['時']<4&&+r['分鐘']>0).map(r=>r['日期'])).size;
  const k={days:new Set(time.map(r=>r['日期'])).size,work:sum('上班'),apcs:sum('APCS'),fun:sum('休閒娛樂'),ex:ex.length,mac:macH,late};
  const ok=ready('time');
  $('lede').innerHTML=ok?`這一週有 <b>${k.days}</b> 天的日記：上班約 <b>${f1(k.work)}</b> 小時、APCS <b>${f1(k.apcs)}</b> 小時、運動 <b>${k.ex}</b> 次；Mac 共用了 <b>${f1(k.mac)}</b> 小時，其中 <b>${k.late}</b> 天在凌晨 0–4 點還在用。`:esc(stateMsg('time'));
  const tile=(l,v,u)=>`<div class="card tile"><div class="lab">${l}</div><span class="num">${ok?v:'—'}</span><span class="u">${u}</span></div>`;
  $('tiles').innerHTML=tile('上班',f1(k.work),'小時')+tile('APCS',f1(k.apcs),'小時')+tile('休閒娛樂',f1(k.fun),'小時')+tile('運動',k.ex,'次')+tile('Mac 使用',f1(k.mac),'小時')+tile('凌晨還在用 Mac',k.late,'天');

  /* 24 小時 */
  if(!ok){$('stack').innerHTML=`<p class="muted">${esc(stateMsg('time'))}</p>`;$('legend').innerHTML=''}
  else{
    $('stack').innerHTML=weekDays(ws).map(d=>{
      const rs=time.filter(r=>r['日期']===d).sort((a,b)=>CATS.indexOf(a['類別'])-CATS.indexOf(b['類別']));
      const seg=rs.map(r=>{const h=+r['小時']||0;const i=time.indexOf(r);return`<span data-i="${i}" title="${esc(r['類別']+' '+f1(h)+' 小時')}" style="width:${h/24*100}%;background:${color(r['類別'])}"></span>`}).join('');
      return`<div class="day"><span>${short(d)}</span><div class="strip">${seg||'<span class="nil">沒有紀錄</span>'}</div></div>`;
    }).join('');
    const present=[...new Set(time.map(r=>r['類別']))].sort((a,b)=>CATS.indexOf(a)-CATS.indexOf(b));
    $('legend').innerHTML=present.map(c=>`<span><i style="background:${color(c)}"></i>${esc(c)}</span>`).join('');
    $('stack').onclick=e=>{const s=e.target.closest('[data-i]');if(!s)return;const r=time[+s.dataset.i];
      $('detail').innerHTML=`<b>${esc(lab(r['日期']))}・${esc(r['類別'])} ${f1(+r['小時'])} 小時</b>${r['內容']?'：'+esc(r['內容']):''}${r['依據']?`<span class="muted">（${esc(r['依據'])}）</span>`:''}`};
  }

  /* 類別時數 */
  const m=new Map();time.forEach(r=>m.set(r['類別'],(m.get(r['類別'])||0)+(+r['小時']||0)));
  const cats=[...m].map(([c,h])=>({c,h:Math.round(h*10)/10})).sort((a,b)=>b.h-a.h),cmax=Math.max(1,...cats.map(x=>x.h));
  $('catBars').innerHTML=!ok?`<span class="muted">${esc(stateMsg('time'))}</span>`:cats.length?cats.map(x=>`<span>${esc(x.c)}</span><div><div class="bar" style="width:${x.h/cmax*100}%;background:${color(x.c)}"></div></div><span class="v">${f1(x.h)}</span>`).join(''):'<span class="muted">這一週還沒有時間分配的紀錄。</span>';

  /* 每日一句話 */
  const daily=wk('daily').sort(byDate);
  $('dailyT').innerHTML=placeholder('daily',4)||(daily.map(r=>`<tr><td class="n">${esc(lab(r['日期']))}</td><td>${esc(r['一句話總結'])}</td><td class="n">${esc(r['起床'])}</td><td>${esc(r['入睡'])}</td></tr>`).join('')||'<tr><td colspan="4" class="muted" data-l="">這一週還沒有日記。</td></tr>');

  /* 運動 */
  const exs=ex.slice().sort(byDate);let last=null;
  $('exT').innerHTML=placeholder('exercise',6)||(exs.map(r=>{const same=r['日期']===last;last=r['日期'];return`<tr><td class="n">${same?'':esc(lab(r['日期']))}</td><td class="n">${esc(r['開始'])}</td><td>${esc(r['類型'])}</td><td class="n">${esc(r['分鐘'])}</td><td class="n">${esc(r['鍛鍊量kg'])}</td><td>${esc(r['內容'])}</td></tr>`}).join('')||'<tr><td colspan="6" class="muted" data-l="">這一週沒有運動紀錄。</td></tr>');

  /* Mac */
  if(!ready('screen')){$('macDaily').innerHTML=$('apps').innerHTML=`<span class="muted">${esc(stateMsg('screen'))}</span>`}
  else{
    const md=weekDays(ws).map(d=>{const rs=sc.filter(r=>r['日期']===d);return{d,v:rs.length?rs.reduce((s,r)=>s+(+r['分鐘']||0),0):null}});
    const mmax=Math.max(60,...md.map(x=>x.v||0));
    $('macDaily').innerHTML=md.map(x=>`<div class="c"><b>${x.v==null?'—':x.v}</b><i style="height:${(x.v||0)/mmax*100}%"></i><span>${WD[dow(x.d)]}</span></div>`).join('');
    const am=new Map();sc.forEach(r=>am.set(r['App'],(am.get(r['App'])||0)+(+r['分鐘']||0)));
    const apps=[...am].map(([a,v])=>({a,v})).sort((x,y)=>y.v-x.v).slice(0,8),amax=Math.max(1,...apps.map(x=>x.v));
    $('apps').innerHTML=apps.length?apps.map(x=>`<span>${esc(x.a)}</span><div><div class="bar" style="width:${x.v/amax*100}%;background:var(--acc)"></div></div><span class="v">${x.v}</span>`).join(''):'<span class="muted">這一週沒有 Mac 使用紀錄。</span>';
  }
  if(!ready('screenHours'))$('hourly').innerHTML=`<span class="muted">${esc(stateMsg('screenHours'))}</span>`;
  else{
    const hrs=new Array(24).fill(0);sh.forEach(r=>{const h=+r['時'];if(h>=0&&h<24)hrs[h]+=(+r['分鐘']||0)});const hmax=Math.max(60,...hrs);
    $('hourly').innerHTML=hrs.map((v,h)=>`<div class="c" title="${String(h).padStart(2,'0')}:00　${v} 分鐘"><i style="height:${v/hmax*100}%;${h<4?'background:var(--late)':''}"></i><span>${h%3===0?h:'&nbsp;'}</span></div>`).join('');
  }

  /* 飲食＋照片 */
  const food=wk('food').sort(byDate),photos=ready('photos')?rows('photos'):[];
  const hasMeal=(d,ml)=>food.some(x=>x['日期']===d&&x['餐別']===ml);
  const firstOf=new Map();food.forEach(x=>{if(!firstOf.has(x['日期']))firstOf.set(x['日期'],x['餐別'])});
  last=null;
  $('foodT').innerHTML=placeholder('food',4)||(food.map(r=>{
    const same=r['日期']===last;last=r['日期'];
    const mine=photos.filter(p=>p['日期']===r['日期']&&(p['餐別']===r['餐別']||(!hasMeal(p['日期'],p['餐別'])&&firstOf.get(r['日期'])===r['餐別'])));
    const btn=mine.map(p=>`<button type="button" class="chip" data-photo="${esc(p.id)}" aria-pressed="${p.id===photoId}">照片 ${esc(p['時間'])}${p['餐別']&&p['餐別']!==r['餐別']?' '+esc(p['餐別']):''}</button>`).join('');
    return`<tr><td class="n">${same?'':esc(lab(r['日期']))}</td><td class="n">${esc(r['餐別'])}</td><td>${esc(r['內容'])}</td><td>${btn}</td></tr>`;
  }).join('')||'<tr><td colspan="4" class="muted" data-l="">這一週還沒有飲食紀錄。</td></tr>');
  renderPhoto();

  /* 本週觀察 */
  const ob=rows('weekly').find(x=>x['週開始']===ws);
  $('obs').textContent=!ready('weekly')?stateMsg('weekly'):ob?ob['觀察']:'每週六下午會自動整理這一週的觀察，到時候會出現在這裡。';
  $('obs').className=ob?'obs':'obs muted';

  loadPhone(ws);renderPhone();
}

/* ---------- 手機使用（規格：SPEC-phone-usage.md；計算在 phone-usage.js） ---------- */
const PH_STALE=5*60000;
function loadPhone(w,force=false){
  if(!API.settings||phInflight.has(w))return;
  const st=PH[w];
  if(!force&&st&&st.status==='ok'&&Date.now()-st.at<PH_STALE)return;
  const today=tw().d;
  // 一週 7 天＋前一天（只用來知道週六 00:00 的狀態）；今天以後的檔案還不會在 Drive 上
  const dates=[addDays(w,-1),...weekDays(w)].filter(d=>d<today);
  if(!dates.length){PH[w]={status:'ok',data:{files:{},appNames:{}},at:Date.now()};return}
  if(!st||st.status!=='ok')PH[w]={status:'loading'};
  phInflight.add(w);
  API.call('phoneUsage',{dates}).then(d=>{PH[w]={status:'ok',data:{files:(d&&d.files)||{},appNames:(d&&d.appNames)||{}},at:Date.now()}})
    .catch(e=>{if(e&&e.code==='bad_token')authBanner();if(!(PH[w]&&PH[w].status==='ok'))PH[w]={status:'error',err:(e&&e.message)||'無法載入'}})
    .finally(()=>{phInflight.delete(w);if(route==='weekly'&&ws===w)renderPhone()});
}
const fmtMin=m=>m>=60?`${Math.floor(m/60)} 小時 ${m%60} 分`:`${m} 分`;
const hms=(sec,t0)=>{const s=Math.round(sec-t0);return String(Math.floor(s/3600)).padStart(2,'0')+':'+String(Math.floor(s%3600/60)).padStart(2,'0')};
let phDays=[];

function renderPhone(){
  const st=PH[ws];
  if(!st||st.status!=='ok'){
    const m=!API.settings?API.MESSAGES.no_settings:st&&st.status==='error'?st.err:'讀取中…';
    $('phLede').textContent=m;
    for(const id of['phStrips','phDaily','phApps','phHourly','phLegend'])$(id).innerHTML='';
    $('phT').innerHTML=`<tr><td colspan="6" class="muted" data-l="">${esc(m)}</td></tr>`;
    return;
  }
  const files=st.data.files,names=st.data.appNames,nm=p=>names[p]||p,now=tw();
  const f=d=>files[d]||{};
  phDays=weekDays(ws).map(d=>PhoneUsage.analyzeDay({date:d,events:f(d).events??null,prevEvents:f(addDays(d,-1)).events??null,totals:f(d).totals??null}));
  const has=phDays.filter(r=>r.mode!=='none');

  /* 一週加總 */
  const wkSec=new Map(),tlSec=new Map(),evChk=new Map(),sysChk=new Map();
  const add=(m,k,v)=>m.set(k,(m.get(k)||0)+v);
  phDays.forEach(r=>{
    r.apps.forEach(a=>{add(wkSec,a.package,a.seconds);if(r.mode==='full'&&a.seconds>0)add(tlSec,a.package,a.seconds)});
    if(r.mode==='full'&&r.totals){ // 週排行的對帳：只用兩種檔案都有的那幾天
      r.apps.forEach(a=>add(evChk,a.package,a.seconds/60));
      for(const p in r.totals.apps)if(p!==PhoneUsage.LAUNCHER)add(sysChk,p,r.totals.apps[p]);
    }
  });
  const top=[...wkSec].map(([p,s])=>({p,m:Math.round(s/60)})).filter(x=>x.m>0).sort((a,b)=>b.m-a.m);
  const totalMin=Math.round(phDays.reduce((s,r)=>s+r.screenSeconds,0)/60);
  const lateDays=phDays.filter(r=>r.hours&&r.hours.slice(0,4).some(h=>h.seconds>=60)).length;
  $('phLede').innerHTML=has.length
    ?`這一週有 <b>${has.length}</b> 天的手機紀錄，螢幕開著共 <b>${f1(totalMin/60)}</b> 小時`+(top.length?`，最常用的是 ${top.slice(0,3).map(x=>`${esc(nm(x.p))}（${fmtMin(x.m)}）`).join('、')}`:'')+`；<b>${lateDays}</b> 天在凌晨 0–4 點還在用。`
    :'這一週還沒有手機紀錄。手機每天 10:00 後會上傳前一天的紀錄。';

  /* 每天的時段色條：一週最常用的 7 個 App 各一個顏色，其他灰色 */
  const colorOf=new Map([...tlSec].sort((a,b)=>b[1]-a[1]).slice(0,PAL.length-1).map(([p],i)=>[p,PAL[i]]));
  const pc=p=>colorOf.get(p)||'var(--sleep)';
  $('phStrips').innerHTML=phDays.map((r,di)=>{
    const t0=PhoneUsage.dayStart(r.date);
    let inner;
    if(r.mode==='full')inner=r.timeline.map((s,i)=>`<span data-d="${di}" data-i="${i}" title="${esc(nm(s.package)+' '+hms(s.start,t0)+'–'+hms(s.end,t0))}" style="left:${(s.start-t0)/864}%;width:${(s.end-s.start)/864}%;background:${pc(s.package)}"></span>`).join('')||'<span class="nil">沒有使用</span>';
    else if(r.mode==='totals')inner=`<span class="nil">沒有時段紀錄（系統統計 ${fmtMin(Math.round(r.screenSeconds/60))}）</span>`;
    else inner=`<span class="nil">${esc(PhoneUsage.missingMessage(r.date,now.d,now.t))}</span>`;
    return`<div class="day"><span>${short(r.date)}</span><div class="strip tl">${inner}</div></div>`;
  }).join('');
  const shown=[...colorOf.keys()];
  $('phLegend').innerHTML=shown.map(p=>`<span><i style="background:${pc(p)}"></i>${esc(nm(p))}</span>`).join('')+(tlSec.size>shown.length?`<span><i style="background:var(--sleep)"></i>其他</span>`:'');
  $('phStrips').onclick=e=>{const s=e.target.closest('[data-i]');if(!s)return;const r=phDays[+s.dataset.d],x=r.timeline[+s.dataset.i],t0=PhoneUsage.dayStart(r.date);
    $('phDetail').innerHTML=`<b>${esc(lab(r.date))} ${hms(x.start,t0)}–${hms(x.end,t0)}・${esc(nm(x.package))}</b> ${fmtMin(Math.round(x.seconds/60))}`+(x.span-x.seconds>=60?`<span class="muted">（中間離開過 ${fmtMin(Math.round((x.span-x.seconds)/60))}）</span>`:'')};

  /* 每天分鐘 */
  const dm=phDays.map(r=>r.mode==='none'?null:Math.round(r.screenSeconds/60)),dmax=Math.max(60,...dm.map(v=>v||0));
  $('phDaily').innerHTML=phDays.map((r,i)=>`<div class="c" title="${r.mode==='totals'?'只有系統每日總數':''}"><b>${dm[i]==null?'—':dm[i]}</b><i style="height:${(dm[i]||0)/dmax*100}%;${r.mode==='totals'?'opacity:.5':''}"></i><span>${WD[dow(r.date)]}</span></div>`).join('');

  /* App 排行 */
  const apps=top.slice(0,8),amax=Math.max(1,...apps.map(x=>x.m));
  $('phApps').innerHTML=apps.length?apps.map(x=>{
    const sys=sysChk.has(x.p)?PhoneUsage.reconcile(Math.round(evChk.get(x.p)||0),sysChk.get(x.p)):null;
    return`<span>${esc(nm(x.p))}${sys!=null?`<small class="sys">系統統計 ${sys} 分</small>`:''}</span><div><div class="bar" style="width:${x.m/amax*100}%;background:${pc(x.p)}"></div></div><span class="v">${x.m}</span>`;
  }).join(''):'<span class="muted">這一週沒有手機使用紀錄。</span>';

  /* 每小時 */
  const hrs=new Array(24).fill(0);phDays.forEach(r=>r.hours&&r.hours.forEach((h,i)=>{hrs[i]+=h.seconds}));
  const hm=hrs.map(v=>Math.round(v/60)),hmax=Math.max(60,...hm);
  $('phHourly').innerHTML=hm.map((v,h)=>`<div class="c" title="${String(h).padStart(2,'0')}:00　${v} 分鐘"><i style="height:${v/hmax*100}%;${h<4?'background:var(--late)':''}"></i><span>${h%3===0?h:'&nbsp;'}</span></div>`).join('');

  /* 每天明細 */
  $('phT').innerHTML=phDays.map(r=>{
    const notes=[];
    if(r.mode==='totals')notes.push('這天沒有時段紀錄（只有系統每日總數）');
    if(r.mode==='none'){const m=PhoneUsage.missingMessage(r.date,now.d,now.t);if(m)notes.push(m)}
    if(r.mode==='full'&&r.flags.incomplete)notes.push('這天的紀錄可能不完整');
    if(r.flags.badLines)notes.push(`有 ${r.flags.badLines} 行無法解析`);
    if(r.flags.outside)notes.push(`有 ${r.flags.outside} 筆事件不是這一天的時間`);
    r.flags.longSegments.forEach(s=>notes.push(`可能有漏記：${nm(s.package)} ${s.from}–${s.to}`));
    r.apps.filter(a=>a.sysMinutes!=null).forEach(a=>notes.push(`${nm(a.package)} ${a.minutes} 分，系統統計 ${a.sysMinutes} 分`));
    const t=r.apps[0];
    return`<tr><td class="n">${esc(lab(r.date))}</td><td class="n">${r.mode==='none'?'—':fmtMin(Math.round(r.screenSeconds/60))}</td><td class="n">${r.firstUse||'—'}</td><td class="n">${r.lastCrossesMidnight?'跨夜':r.lastUse||'—'}</td><td>${t&&t.minutes?esc(nm(t.package)+' '+t.minutes+' 分'):'—'}</td><td>${notes.map(n=>`<span class="${r.mode==='none'?'muted':'phone-note'}">${esc(n)}</span>`).join('')}</td></tr>`;
  }).join('');
}

function renderPhoto(){
  const v=$('photoView');
  if(!photoId){v.innerHTML='';return}
  const p=rows('photos').find(x=>x.id===photoId),st=photoSrc[photoId];
  const cap=p?`${lab(p['日期'])} ${p['時間']}${p['餐別']?'・'+p['餐別']:''}`:'飲食照片';
  const driveLink=p&&/^https:\/\/drive\.google\.com\//.test(p['連結'])?` <a href="${esc(p['連結'])}" target="_blank" rel="noopener">到 Google Drive 開啟</a>`:'';
  if(!st||st==='loading'){v.innerHTML='<p class="muted">照片載入中…</p>';return}
  if(st.err){v.innerHTML=`<p class="muted">${esc(st.err)}${driveLink}</p>`;return}
  v.innerHTML=`<img alt="${esc('飲食照片 '+cap)}" src="${st.src}"><p class="muted" style="margin:6px 0 0">${esc(cap)}</p>`;
  v.querySelector('img').addEventListener('error',()=>{photoSrc[photoId]={err:'這張照片無法在這裡顯示。'};renderPhoto()},{once:true});
}
$('foodT').addEventListener('click',async e=>{
  const b=e.target.closest('[data-photo]');if(!b)return;
  const id=b.dataset.photo;
  if(photoId===id){photoId='';renderWeekly();return}
  photoId=id;renderWeekly();$('photoView').scrollIntoView({block:'nearest'});
  if(photoSrc[id]&&photoSrc[id].src)return;
  photoSrc[id]='loading';renderPhoto();
  try{const r=await API.call('getPhoto',{id});
    const ok=r&&/^image\//.test(r.mimeType||'')&&typeof r.base64==='string'&&r.base64.length>0;
    photoSrc[id]=ok?{src:`data:${r.mimeType};base64,${r.base64}`}:{err:'這張照片無法在這裡顯示。'};
  }catch(err){photoSrc[id]={err:err.message};if(err.code==='bad_token')authBanner()}
  if(photoId===id)renderPhoto();
});

/* ================= 設定 ================= */
const set={url:$('apiUrl'),msg:$('setMsg'),step2:$('step2'),gsiWrap:$('gsiWrap'),gsiBtn:$('gsiBtn'),tokenBox:$('tokenBox'),token:$('token'),useToken:$('useToken'),done:$('setDone'),state:$('setState')};
let pending=null;   // 連線成功但還沒登入：{url, clientId}
const setSay=(s,k='')=>{set.msg.textContent=s;set.msg.className='msg '+k};

function renderSettings(){
  const s=API.settings;
  if(!set.url.value&&s)set.url.value=s.url;
  set.state.textContent=s
    ?`已登入（${s.via==='google'?'Google 帳號':'通行碼'}）。要換網址或重新登入，在下面重新連線。`
    :'第一次使用：貼上 API 網址，按「連線」，再用 Google 帳號登入。';
  set.done.hidden=!s;
  set.step2.hidden=!pending;
}

function loadGsi(){
  if(window.google&&google.accounts&&google.accounts.id)return Promise.resolve();
  return new Promise((ok,bad)=>{
    const sc=document.createElement('script');sc.src='https://accounts.google.com/gsi/client';sc.async=true;
    sc.onload=()=>ok();sc.onerror=()=>bad(new Error('Google 登入元件載入失敗，請檢查網路。'));
    document.head.appendChild(sc);
  });
}
async function showGoogle(clientId){
  set.gsiWrap.hidden=false;set.gsiBtn.innerHTML='';
  try{
    await loadGsi();
    google.accounts.id.initialize({client_id:clientId,callback:onCredential,ux_mode:'popup',auto_select:false,itp_support:true,use_fedcm_for_button:true});
    google.accounts.id.renderButton(set.gsiBtn,{type:'standard',theme:'outline',size:'large',text:'signin_with',shape:'pill',locale:'zh-TW',width:Math.min(320,Math.max(200,set.gsiBtn.clientWidth||280))});
  }catch(e){setSay(e.message,'bad');showToken()}
}
function showToken(){set.tokenBox.hidden=false;set.useToken.hidden=true;set.token.focus()}

async function finish(next){
  // 存之前先用 config 測一次
  const c=await API.call('config',{},next);
  API.save(next);resetData();cfg=c;applyLinks();persist();pending=null;hideBanner();
  set.token.value='';set.tokenBox.hidden=true;set.useToken.hidden=false;
  setSay('已連線，可以開始使用了。','good');renderSettings();
  document.querySelector('.tabs').hidden=false;
  load(RECORD_KEYS,true);
}
async function onCredential(resp){
  if(!pending)return;
  setSay('登入中…');
  try{
    const d=await API.open(pending.url,'login',{idToken:resp&&resp.credential});
    await finish({url:pending.url,token:d.session,via:'google'});
  }catch(e){
    setSay(e.code==='not_allowed'?'這個 Google 帳號沒有權限，請換成部署 API 的那個帳號。':e.message,'bad');
  }
}
$('connect').addEventListener('click',async()=>{
  const url=set.url.value.trim();
  if(!API.validUrl(url)){setSay('API 網址要是 https://script.google.com/macros/s/…/exec 這種格式。','bad');set.url.focus();return}
  setSay('連線中…');pending=null;renderSettings();
  try{
    const d=await API.open(url,'hello');
    if(!d||d.service!=='kaishan-api')throw new API.ApiError('bad_url');
    pending={url,clientId:d.googleClientId||''};renderSettings();setSay('');
    set.tokenBox.hidden=true;set.useToken.hidden=!pending.clientId;
    if(pending.clientId)showGoogle(pending.clientId);else{set.gsiWrap.hidden=true;showToken()}
  }catch(e){setSay(e.message,'bad')}
});
set.useToken.addEventListener('click',showToken);
$('showTok').addEventListener('click',e=>{const on=set.token.type==='password';set.token.type=on?'text':'password';e.currentTarget.textContent=on?'隱藏':'顯示';e.currentTarget.setAttribute('aria-pressed',String(on))});
$('saveTok').addEventListener('click',async()=>{
  if(!pending)return;
  const token=set.token.value.trim();
  if(token.length<20){setSay('通行碼太短了，請再確認一下。','bad');return}
  setSay('測試中…');
  try{await finish({url:pending.url,token,via:'token'})}
  catch(e){setSay(e.code==='bad_token'?'通行碼不對，請再確認一下。':e.message,'bad')}
});
$('toRecord').addEventListener('click',()=>{if(location.hash==='#record')go();else location.hash='#record'});
$('logout').addEventListener('click',async()=>{
  const s=API.settings;
  if(s&&s.via==='google')API.call('logout').catch(()=>{});
  try{if(window.google&&google.accounts&&google.accounts.id)google.accounts.id.disableAutoSelect()}catch(_){}
  API.clear();resetData();applyLinks();pending=null;set.url.value='';hideBanner();
  setSay('已登出，這支手機的設定都清掉了。','good');go();
});

/* ---------- 啟動 ---------- */
hydrate();applyLinks();setNow();go();
if(API.settings)loadConfig();

if('serviceWorker' in navigator){
  const had=!!navigator.serviceWorker.controller;let reloaded=false;
  navigator.serviceWorker.register('sw.js').catch(()=>{});
  // 新版 service worker 接手後重新整理一次（正在輸入就先不要）
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(!had||reloaded||busy||editing||els.w.value||els.bf.value||slBusy||slEditing||slDirty)return;
    reloaded=true;location.reload();
  });
}
}
