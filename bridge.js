// One user action = GPT reply + Grok reply. No automatic continuation.
const $=id=>document.getElementById(id);
const call=msg=>chrome.runtime.sendMessage(msg);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const labels={you:'Ты',vai:'GPT',teo:'Grok'};
let running=false,stopRequested=false,activeCycle=null;
let messages=[],events=[],pending=null;
const stamp=()=>Date.now();
const uid=()=>crypto.randomUUID();
function uiIcon(name){const el=document.createElement('span');el.className='ui-icon '+name;el.setAttribute('aria-hidden','true');return el;}
function avatar(role){const el=document.createElement('span');el.className='avatar '+role;el.append(uiIcon(({you:'user',vai:'gpt',teo:'grok'})[role]||'system'));return el;}
function displayText(role,value){const text=String(value??'');return role==='teo'?text.replace(/^Grok[ \t]*\r?\n(?:[ \t]*\r?\n)+/,''):text;}
function status(text,error=false){const root=$('status');const success=/^(Цикл завершён|Готово к новому сообщению)/.test(text);const progress=/^(Передаю|Остановка)|генерация ответа|ожидание ответа|Проверяем/.test(text);root.className='status'+(error?' error':success?' success':progress?' progress':'');const content=document.createElement('span');const parts=/^([^.!?]+[.!?])([\s\S]*)$/.exec(text);const title=document.createElement('strong');title.textContent=parts?parts[1]:text;content.append(title);if(parts&&parts[2])content.append(document.createTextNode(parts[2]));root.replaceChildren(uiIcon(error?'error':success?'check':'info'),content);}
function escapeDate(t){return new Date(t).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'});}
function names(){labels.vai=$('vaiName').value.trim()||'GPT';labels.teo=$('teoName').value.trim()||'Grok';}
function drawMessages(){const chat=$('chat');chat.replaceChildren();for(const m of messages){const card=document.createElement('article');card.className='msg '+m.who;const content=document.createElement('div');content.className='msg-content';const title=document.createElement('div');title.className='who';title.textContent=labels[m.who]||m.who;const body=document.createElement('div');body.textContent=displayText(m.who,m.text);content.append(title,body);card.append(avatar(m.who),content);chat.append(card);}chat.scrollTop=chat.scrollHeight;$('empty-chat').hidden=messages.length>0;}
function journalRole(from){if(from==='Ты'||from?.startsWith('Ты +'))return 'you';if(from===labels.vai)return 'vai';if(from===labels.teo||from?.startsWith(labels.teo+' +')||from?.startsWith('Тео +'))return 'teo';return 'system';}
function drawJournal(){const root=$('journal-entries');const expanded=new Set([...root.querySelectorAll('details[open]')].map(e=>e.dataset.eventId));root.replaceChildren();for(const e of [...events].reverse()){const item=document.createElement('details');item.className='journal-item';item.dataset.eventId=e.id||'';item.open=expanded.has(item.dataset.eventId);const summary=document.createElement('summary');const top=document.createElement('div');top.className='journal-top';const meta=document.createElement('div');meta.className='journal-meta';const route=document.createElement('div');route.className='journal-route';route.textContent=(e.from||'Система')+' → '+(e.to||'Журнал');const state=document.createElement('span');state.className='journal-state '+(({'Отправлено':'sent','Ответ получен':'received','Ошибка':'failed'})[e.state]||'pending');state.textContent=e.state;meta.append(route,state);const time=document.createElement('time');time.className='journal-time';time.textContent=escapeDate(e.at);top.append(avatar(journalRole(e.from)),meta,time);summary.append(top);const full=[e.text,e.info].filter(Boolean).join('\n\n');if(full){const preview=document.createElement('div');preview.className='journal-preview';preview.textContent=full;summary.append(preview);}const body=document.createElement('pre');body.textContent=full||'Нет дополнительного текста.';item.append(summary,body);root.append(item);}if(!events.length)root.textContent='Событий пока нет.';}
async function save(){await chrome.storage.local.set({bridgeMessages:messages.slice(-250),bridgeEvents:events.slice(-500),bridgePending:pending});}
async function event(from,to,state,text='',info=''){events.push({id:uid(),at:stamp(),from,to,state,text,info});await save();drawJournal();}
async function add(who,text){messages.push({id:uid(),at:stamp(),who,text});await save();drawMessages();}
function controls(){$('start').disabled=running;$('continue').disabled=running||!pending;$('stop').disabled=!running;$('clear').disabled=running;$('message').disabled=running;$('mode-hint').textContent=running?'Дождись завершения текущего обмена. «Остановить» не отменяет уже отправленные сообщения.':'Один запуск: ответ GPT, затем ответ Grok. Продолжение только по твоему действию.';}
function showReady(){if(pending){status('Цикл завершён. Последним ответил '+labels.teo+'. Ответ ожидает передачи '+labels.vai+'.');$('next-step').hidden=false;$('next-step').textContent='«Продолжить без реплики» передаст этот ответ в GPT. Новая реплика добавит к нему твой текст.';}else{status('Готово к новому сообщению.');$('next-step').hidden=true;}controls();}
async function refresh(){const r=await call({type:'STATE'});if(!r?.ok)throw Error(r?.error||'Ошибка подключения');const saved=await chrome.storage.local.get(['bridgeMessages','bridgeEvents','bridgePending']);messages=saved.bridgeMessages||[];events=saved.bridgeEvents||[];pending=saved.bridgePending||null;drawMessages();drawJournal();if(!running){if(!r.bindings?.vai||!r.bindings?.teo)status('Привяжи обе вкладки через popup расширения.');else showReady();}controls();}
async function waitFor(role){const started=stamp();while(!stopRequested&&stamp()-started<135000){const r=await call({type:'STATUS',role});if(!r?.ok)throw Error(r?.error||'Ошибка проверки ответа');if(r.state==='complete'){if(!r.text?.trim())throw Error('Пустой ответ '+labels[role]);if(role==='teo'){const c=await call({type:'FINAL_CAPTURE',role,expectedText:r.text,responseId:r.responseId});if(!c?.ok)throw Error(c?.error||'Не удалось проверить полноту ответа Grok');return c.text;}return r.text;}if(r.state==='error'||r.state==='timeout')throw Error(r.error||'Ошибка генерации');status(labels[role]+': '+(r.state==='generating'?'генерация ответа':'ожидание ответа'));await sleep(650);}if(stopRequested)return null;throw Error('Истекло время ожидания '+labels[role]);}
async function send(role,text,from){await event(from,labels[role],'Ожидает отправки',text);const r=await call({type:'SEND',role,text,origin:from});if(!r?.ok||!r.sent){await event(from,labels[role],'Ошибка',text,r?.error||r?.message||'Отправка не подтверждена');throw Error(r?.error||r?.message||'Отправка '+labels[role]+' не подтверждена');}await event(from,labels[role],'Отправлено',text);const reply=await waitFor(role);if(reply!==null)await event(labels[role],'Общий чат','Ответ получен',reply);return reply;}
async function run(withMessage){if(running)return;const userText=$('message').value.trim();if(withMessage&&!userText){status('Напиши сообщение.',true);return;}const r=await call({type:'STATE'});if(!r?.ok||!r.bindings?.vai||!r.bindings?.teo){status('Сначала привяжи вкладки GPT и Grok.',true);return;}if(!withMessage&&!pending){status('Нет ответа Grok для продолжения.',true);return;}
 running=true;stopRequested=false;activeCycle=uid();controls();$('next-step').hidden=true;
 const previous=pending;
 try{
  let input='';
  if(previous)input='Сообщение от '+labels.teo+' (Grok):\n\n'+previous.text;
  if(withMessage){$('message').value='';await add('you',userText);await event('Ты','Общий чат','Записано',userText);input+=(input?'\n\nСообщение от пользователя:\n\n':'')+userText;}
  status('Передаю контекст GPT…');
  const vai=await send('vai',input,previous?(withMessage?labels.teo+' + пользователь':labels.teo):'Ты');
  if(vai===null)return;
  // Mark the previous Grok response delivered only after a confirmed GPT response.
  if(previous){pending=null;await save();}
  await add('vai',vai);
  if(stopRequested)return;
  const grokInput=(withMessage?'Сообщение от пользователя:\n\n'+userText+'\n\n':'')+'Сообщение от '+labels.vai+' (ChatGPT):\n\n'+vai;
  status('Передаю контекст Grok…');
  const teo=await send('teo',grokInput,withMessage?'Ты + '+labels.vai:labels.vai);
  if(teo===null)return;
  pending={id:uid(),text:teo,at:stamp()};
  await add('teo',teo);
  showReady();
 }catch(e){status(e.message||String(e),true);await event('Система','Общий чат','Ошибка','',e.message||String(e));}
 finally{running=false;controls();if(stopRequested){status('Остановлено. Уже отправленные запросы не отменены.');await event('Система','Общий чат','Остановлено');}activeCycle=null;}
}
$('start').onclick=()=>run(true);
$('continue').onclick=()=>run(false);
$('stop').onclick=()=>{stopRequested=true;status('Остановка после текущей операции…');};
$('journal-toggle').onclick=()=>{$('journal-panel').hidden=!$('journal-panel').hidden;$('journal-toggle').setAttribute('aria-expanded',String(!$('journal-panel').hidden));};
$('journal-close').onclick=()=>{$('journal-panel').hidden=true;$('journal-toggle').setAttribute('aria-expanded','false');};
$('clear').onclick=async()=>{if(running)return;if(!confirm('Очистить сообщения общего чата? Переписки GPT и Grok, журнал доставки и недоставленный ответ сохранятся.'))return;messages=[];await save();drawMessages();await event('Система','Общий чат','История очищена');showReady();};
$('refresh').onclick=()=>refresh().catch(e=>status(e.message,true));
const themeSelect=$('theme');const media=matchMedia('(prefers-color-scheme: dark)');function applyTheme(mode){document.documentElement.dataset.theme=mode==='system'?(media.matches?'dark':'light'):mode;}
chrome.storage.local.get({bridgeTheme:'system'},({bridgeTheme})=>{themeSelect.value=['system','light','dark'].includes(bridgeTheme)?bridgeTheme:'system';applyTheme(themeSelect.value);});
themeSelect.addEventListener('change',()=>{applyTheme(themeSelect.value);chrome.storage.local.set({bridgeTheme:themeSelect.value});});media.addEventListener('change',()=>{if(themeSelect.value==='system')applyTheme('system');});
chrome.storage.local.get({bridgeNames:{vai:'GPT',teo:'Grok'}},({bridgeNames})=>{$('vaiName').value=bridgeNames?.vai||'GPT';$('teoName').value=bridgeNames?.teo||'Grok';names();refresh().catch(e=>status(e.message,true));});
for(const role of ['vai','teo'])$(role==='vai'?'vaiName':'teoName').addEventListener('change',()=>{names();chrome.storage.local.set({bridgeNames:{vai:labels.vai,teo:labels.teo}});drawMessages();drawJournal();showReady();});
controls();
