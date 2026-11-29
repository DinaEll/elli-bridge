const $=id=>document.getElementById(id);
const call=msg=>chrome.runtime.sendMessage(msg);
function status(s,error=false){$('status').textContent=s;$('status').className=error?'error':'small';}
async function refresh(){try{const s=await call({type:'STATE'});if(!s?.ok)throw Error(s?.error||'Ошибка состояния');$('bindings').textContent=`GPT: ${s.bindings?.vai?.tabId?'привязан':'не привязан'} | Grok: ${s.bindings?.teo?.tabId?'привязан':'не привязан'}`;}catch(e){status(String(e),true);}}
async function bind(role){try{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});if(!tab){status('Активная вкладка не найдена',true);return;}const r=await call({type:'BIND',role,tabId:tab.id});status(r?.ok?'Диалог привязан':r?.error||'Ошибка привязки',!r?.ok);await refresh();}catch(e){status(String(e),true);}}
async function diagnose(role){try{const r=await call({type:'DIAGNOSE',role});$('diagnostics').textContent=r?.ok?JSON.stringify(r.diagnostics,null,2):r?.error||'Ошибка';status(r?.ok?'Диагностика готова':'Ошибка диагностики',!r?.ok);}catch(e){status(String(e),true);}}
$('bindVai').onclick=()=>bind('vai');$('bindTeo').onclick=()=>bind('teo');$('diagnoseVai').onclick=()=>diagnose('vai');$('diagnoseTeo').onclick=()=>diagnose('teo');
$('openBridge').onclick=async()=>{try{const r=await call({type:'OPEN_BRIDGE'});status(r?.ok?'Общий чат открыт':r?.error||'Ошибка',!r?.ok);}catch(e){status(String(e),true);}};
refresh();
