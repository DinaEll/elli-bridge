
// Inject only into explicitly bound tabs. No persistent page-wide content scripts.
async function ensureBridge(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, {type:'BRIDGE_PING'});
    if (ping?.ok) return;
  } catch (_) { /* No content script in this tab yet. */ }
  await chrome.scripting.executeScript({target:{tabId},files:['content.js']});
}
const allowed = {vai: 'chatgpt.com', teo: 'grok.com'};
const valid = (role, url) => {try {const u=new URL(url);return u.protocol==='https:' && u.hostname===allowed[role] && (role==='vai' ? /\/(c\/|g\/[^/]+\/c\/)/.test(u.pathname) : /\/(chat|c)\//.test(u.pathname));}catch{return false;}};
async function state(){return (await chrome.storage.local.get(['bindings','history']));}
async function publish(entry){const s=await state();const history=[...(s.history||[]),{...entry,id:crypto.randomUUID(),at:Date.now()}].slice(-300);await chrome.storage.local.set({history});}
chrome.runtime.onMessage.addListener((msg,sender,sendResponse)=>{
 (async()=>{
  if(msg.type==='STATE'){sendResponse({ok:true,...await state()});return;}
  if(msg.type==='OPEN_BRIDGE'){const tab=await chrome.tabs.create({url:chrome.runtime.getURL('bridge.html')});sendResponse({ok:true,tabId:tab.id});return;}
  if(msg.type==='LOG'){if(!['vai','teo'].includes(msg.who)||typeof msg.text!=='string'||!msg.text.trim()){sendResponse({ok:false,error:'Некорректная запись'});return;}await publish({who:msg.who,text:msg.text});sendResponse({ok:true});return;}
  if(msg.type==='FINAL_CAPTURE'){const binding=(await state()).bindings?.[msg.role];if(!binding){sendResponse({ok:false,error:'Вкладка не привязана'});return;}const tab=await chrome.tabs.get(binding.tabId);if(!valid(msg.role,tab.url)||new URL(tab.url).pathname!==new URL(binding.url).pathname){sendResponse({ok:false,error:'Вкладка сменила диалог'});return;}await ensureBridge(binding.tabId);sendResponse(await chrome.tabs.sendMessage(binding.tabId,{type:'BRIDGE_FINAL_CAPTURE',expectedText:msg.expectedText,responseId:msg.responseId}));return;}
  if(msg.type==='STATUS'){const s=await state();const binding=s.bindings?.[msg.role];if(!binding){sendResponse({ok:false,error:'Вкладка не привязана'});return;}const tab=await chrome.tabs.get(binding.tabId);if(!valid(msg.role,tab.url)||new URL(tab.url).pathname!==new URL(binding.url).pathname){sendResponse({ok:false,error:'Вкладка сменила диалог'});return;}await ensureBridge(binding.tabId);sendResponse(await chrome.tabs.sendMessage(binding.tabId,{type:'BRIDGE_STATUS'}));return;}
  if(msg.type==='BIND'){
   const tab=await chrome.tabs.get(msg.tabId);
   if(!valid(msg.role,tab.url)){sendResponse({ok:false,error:'Открой существующий диалог нужного сервиса, а не главную страницу.'});return;}
   const s=await state();const bindings={...(s.bindings||{}),[msg.role]:{tabId:tab.id,url:tab.url}};
   await ensureBridge(tab.id);await chrome.storage.local.set({bindings});sendResponse({ok:true,bindings});return;
  }
  if(msg.type==='DIAGNOSE'){
   const s=await state();const binding=s.bindings?.[msg.role];
   if(!binding){sendResponse({ok:false,error:'Вкладка не привязана'});return;}
   const tab=await chrome.tabs.get(binding.tabId);
   if(!valid(msg.role,tab.url)||new URL(tab.url).pathname!==new URL(binding.url).pathname){sendResponse({ok:false,error:'Вкладка сменила диалог'});return;}
   await ensureBridge(binding.tabId);sendResponse(await chrome.tabs.sendMessage(binding.tabId,{type:'BRIDGE_DIAGNOSE'}));return;
  }
  if(msg.type==='SEND'){
   const s=await state();const binding=s.bindings?.[msg.role];
   if(!binding){sendResponse({ok:false,error:'Вкладка не привязана'});return;}
   const tab=await chrome.tabs.get(binding.tabId);
   if(!valid(msg.role,tab.url) || new URL(tab.url).pathname!==new URL(binding.url).pathname){sendResponse({ok:false,error:'Вкладка перешла в другой диалог. Привяжи её заново.'});return;}
   await ensureBridge(binding.tabId);const response=await chrome.tabs.sendMessage(binding.tabId,{type:'BRIDGE_SEND',text:msg.text});
   // Delivery events are persisted by bridge.js, avoiding duplicate chat entries.
   sendResponse(response||{ok:false,error:'Нет ответа content script'});return;
  }
  if(msg.type==='STAGE'){
   if(msg.role!=='vai'){sendResponse({ok:false,error:'Вставка без отправки поддерживается только для Вай'});return;}
   const s=await state();const binding=s.bindings?.vai;
   if(!binding){sendResponse({ok:false,error:'Вкладка Вай не привязана'});return;}
   const tab=await chrome.tabs.get(binding.tabId);
   if(!valid('vai',tab.url)||new URL(tab.url).pathname!==new URL(binding.url).pathname){sendResponse({ok:false,error:'Вкладка Вай сменила диалог'});return;}
   await ensureBridge(binding.tabId);
   sendResponse(await chrome.tabs.sendMessage(binding.tabId,{type:'BRIDGE_STAGE',text:msg.text}));return;
  }
  if(msg.type==='CAPTURE'){
   const s=await state();const binding=s.bindings?.[msg.role];
   if(!binding){sendResponse({ok:false,error:'Вкладка не привязана'});return;}
   const tab=await chrome.tabs.get(binding.tabId);
   if(!valid(msg.role,tab.url)||new URL(tab.url).pathname!==new URL(binding.url).pathname){sendResponse({ok:false,error:'Вкладка сменила диалог'});return;}
   await ensureBridge(binding.tabId);const response=await chrome.tabs.sendMessage(binding.tabId,{type:'BRIDGE_CAPTURE'});
   if(response?.ok && response.text)await publish({who:msg.role,text:response.text});
   sendResponse(response||{ok:false,error:'Нет ответа'});return;
  }
  sendResponse({ok:false,error:'Неизвестная команда'});
 })().catch(e=>sendResponse({ok:false,error:e.message}));return true;
});
