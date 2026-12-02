"use strict";
const $ = id => document.getElementById(id);
const nonce = document.querySelector('meta[name="cos-chat-nonce"]').content;
const api = async (route, body) => {
  let response;
  try {
    response = await fetch("/api/" + route, {cache:"no-store",headers:{"x-cos-chat":nonce,...(body===undefined?{}:{"content-type":"application/json"})},...(body===undefined?{}:{method:"POST",body:JSON.stringify(body)})});
  } catch { throw new Error("Connection lost. Check the SSH forward; a send may have reached the app."); }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || "Request failed."), {retryAt:data.retryAt,status:response.status});
  return data;
};
const query = (route, parameters) => route + "?" + new URLSearchParams(parameters);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const state = {id:null,epoch:0,view:null,ready:true,generating:false,mode:"recent",project:null,listEpoch:0,next:null,rows:new Map(),pending:null,lastRead:0,retryAt:0,busyRead:false,dirty:false};
const drafts = new Map();
const draftKey = () => state.id ?? "new";
const error = text => { $("error").hidden = !text; $("error").textContent = text || ""; };
const receipt = text => { $("receipt").hidden = !text; $("receipt").textContent = text || ""; };
function composerState() {
  $("refresh").disabled = !state.id || state.busyRead;
  $("message").disabled = state.view?.readOnly === true;
  $("send").disabled = !state.ready || state.generating || state.view?.readOnly === true || !!state.pending || !$("message").value.trim();
}
function activeRows() {
  for (const row of $("list").children) row.setAttribute("aria-current", String(row.dataset.id === state.id));
}
function setListMode(mode, project = null) {
  state.mode = mode; state.project = project; state.next = null;
  state.rows.clear(); $("list").replaceChildren(); $("more").hidden = true;
  for (const button of document.querySelectorAll("[data-list]")) button.setAttribute("aria-pressed", String(button.dataset.list === (mode === "project" ? "projects" : mode)));
  $("list-title").textContent = project?.name ?? ({recent:"Chats",archived:"Archived",projects:"Projects"}[mode]);
  void loadList(true);
}
async function loadList(reset) {
  if (!reset && state.next === null) return;
  const epoch = ++state.listEpoch, mode = state.mode, project = state.project;
  const page = reset ? (mode === "recent" || mode === "archived" ? 0 : "0") : state.next;
  $("more").disabled = true; $("list-status").textContent = "Loading…";
  try {
    const result = await api(mode === "projects" ? query("projects",{cursor:page}) : mode === "project" ? query("project",{id:project.id,cursor:page}) : query("list",{offset:page,archived:mode==="archived"}));
    if (epoch !== state.listEpoch) return;
    if (reset) { state.rows.clear(); $("list").replaceChildren(); }
    for (const item of result.items) {
      if (state.rows.has(item.id)) continue;
      state.rows.set(item.id,item);
      const button = document.createElement("button");
      button.className = "chat-row" + (mode === "projects" ? " project" : "");
      button.dataset.id = item.id;
      button.textContent = (mode === "projects" ? item.name : item.title) || "Untitled chat";
      button.title = button.textContent;
      button.addEventListener("click", () => mode === "projects" ? setListMode("project",item) : select(item.id));
      $("list").append(button);
    }
    state.next = result.nextOffset ?? result.nextCursor ?? null;
    $("more").hidden = state.next === null;
    $("list-status").textContent = state.rows.size ? "" : "No conversations in this list.";
    activeRows();
  } catch (err) {
    if (epoch === state.listEpoch) $("list-status").textContent = err.message;
  } finally { if (epoch === state.listEpoch) $("more").disabled = false; }
}
function render(view, first) {
  const transcript = $("transcript"), atBottom = transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight < 120;
  const oldTop = transcript.scrollTop, fragment = document.createDocumentFragment();
  for (const message of view.messages) {
    const article = document.createElement("article"); article.className = "message " + message.role; article.dataset.messageId = message.id;
    const role = document.createElement("div"); role.className = "role"; role.textContent = message.role === "user" ? "You" : "ChatGPT";
    const body = document.createElement("div"); body.className = "body"; body.textContent = message.text;
    article.append(role,body); fragment.append(article);
  }
  if (!view.messages.length) {const empty=document.createElement("p");empty.className="welcome";empty.textContent="No visible text messages.";fragment.append(empty);}
  transcript.replaceChildren(fragment);
  transcript.scrollTop = first || atBottom ? transcript.scrollHeight : oldTop;
  $("title").textContent = view.title || "Untitled chat";
}
function select(id, carryDraft = false) {
  if (!carryDraft) drafts.set(draftKey(),$("message").value);
  history.replaceState(null,"",id?"#"+id:location.pathname);
  state.id=id;state.epoch++;state.view=null;state.ready=!id;state.generating=false;state.lastRead=0;state.retryAt=0;state.busyRead=false;state.dirty=false;
  $("message").value = drafts.get(draftKey()) ?? "";
  $("title").textContent = id ? state.rows.get(id)?.title || "Conversation" : "New chat";
  $("state").textContent = id ? "Loading conversation…" : "Select a conversation or start a new one.";
  $("transcript").replaceChildren();
  if (!id) {const welcome=document.createElement("div");welcome.className="welcome";welcome.textContent="Start a conversation with your signed-in ChatGPT account.";$("transcript").append(welcome);}
  error("");activeRows();composerState();
  if (id) void readChat(true);
  if (matchMedia("(max-width:720px)").matches) document.body.classList.add("sidebar-hidden");
}
function same(id,epoch) { return state.id===id && state.epoch===epoch; }
async function readChat(first=false) {
  const id=state.id,epoch=state.epoch;
  if (!id || state.busyRead || Date.now()<state.retryAt) return;
  state.busyRead=true;composerState();
  try {
    const view=await api(query("chat",{id}));
    if (!same(id,epoch)) return;
    if (view.id!==id) throw new Error("The server returned a different conversation. Nothing was displayed.");
    state.view=view;state.lastRead=Date.now();state.ready=true;state.dirty=false;
    render(view,first);error("");$("state").textContent=view.readOnly?"Read-only conversation":state.generating?"ChatGPT is generating…":"History loaded";
  } catch(err) {
    if (!same(id,epoch)) return;
    state.retryAt=err.retryAt||Date.now()+30000;
    error(err.message+(err.retryAt?" Retry after "+new Date(err.retryAt).toLocaleTimeString()+".":""));
    $("state").textContent=state.view?"Showing last loaded history":"History unavailable";
  } finally {if(same(id,epoch)){state.busyRead=false;composerState();}}
}
async function poll() {
  const id=state.id,epoch=state.epoch;
  if(!id||document.hidden||state.busyRead) return;
  if(!state.view){if(Date.now()>=state.retryAt)await readChat();return;}
  try {
    const status=await api(query("status",{id}));
    if(!same(id,epoch)) return;
    const wasGenerating=state.generating;
    state.generating=status.state!=="COMPLETE";
    $("state").textContent=state.generating?"ChatGPT is generating…":state.view?.readOnly?"Read-only conversation":state.view?"Up to date":"History unavailable";
    composerState();
    if(wasGenerating&&!state.generating)state.dirty=true;
    const changed=!state.view||status.updatedAt>(state.view.updatedAt??0);
    if((changed||state.dirty)&&Date.now()-state.lastRead>=20000)await readChat();
  }catch(err){if(same(id,epoch)){error(err.message);$("state").textContent="Live status unavailable";}}
}
function restoreDraft(pending) {
  const key=pending.id??"new";
  if(draftKey()===key&&!$("message").value)$("message").value=pending.text;
  else if(!drafts.get(key))drafts.set(key,pending.text);
}
const waitingStates=new Set(["queued","delivering","typed"]);
async function monitor(pending) {
  let failures=0;
  const label=pending.label+": ";
  while(state.pending===pending){
    try{
      const result=await api(query("outcome",{id:pending.commandId}));
      failures=0;receipt(label+result.message);
      if(waitingStates.has(result.state)){await sleep(2500);continue;}
      state.pending=null;
      if(result.state==="sent_verified"&&result.conversationId){
        if(pending.id&&result.conversationId!==pending.id){receipt(label+"The app reported a different conversation. Check both conversations before sending again.");restoreDraft(pending);}
        else{
          if(same(pending.id,pending.epoch)){
            if(!pending.id)select(result.conversationId,true);
            else{state.dirty=true;void readChat();}
            state.generating=true;
          }
          if(!pending.id){drafts.delete("new");setListMode("recent");}
        }
      }else{
        restoreDraft(pending);receipt(label+result.message+" Check the actual conversation before sending again.");
        if(same(pending.id,pending.epoch)){
          if(!pending.id&&result.conversationId)select(result.conversationId);
          else if(pending.id)void readChat();
        }
      }
      composerState();return;
    }catch(err){
      receipt(label+err.message+" Delivery is not yet known.");
      if(++failures>=5){state.pending=null;restoreDraft(pending);composerState();receipt(label+"Delivery could not be checked. Inspect the actual conversation before sending again.");return;}
      await sleep(5000);
    }
  }
}
$("composer").addEventListener("submit",async event=>{
  event.preventDefault();if($("send").disabled)return;
  const text=$("message").value.trim(),pending={id:state.id,epoch:state.epoch,text,commandId:null,label:state.view?.title||"New chat"};
  state.pending=pending;$("message").value="";drafts.delete(draftKey());composerState();receipt(pending.label+": submitting one message to Chat On Steroids…");error("");
  try{const result=await api("send",{conversationId:pending.id,text});pending.commandId=result.commandId;receipt(pending.label+": message queued; waiting for delivery receipt.");void monitor(pending);}
  catch(err){state.pending=null;restoreDraft(pending);receipt(pending.label+": "+err.message);composerState();}
});
$("message").addEventListener("input",composerState);
$("message").addEventListener("keydown",event=>{if(event.key==="Enter"&&!event.shiftKey&&!event.isComposing){event.preventDefault();$("composer").requestSubmit();}});
$("open-form").addEventListener("submit",event=>{
  event.preventDefault();
  const raw=$("open-id").value.trim(),id=raw.match(/^(?:https:\/\/chatgpt\.com\/(?:[^?#]*\/)?c\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#].*)?$/i)?.[1];
  if(!id){error("Enter a ChatGPT conversation ID or chat URL.");return;}
  select(id.toLowerCase());$("open-id").value="";
});
$("new").addEventListener("click",()=>select(null));
$("refresh").addEventListener("click",()=>{if(Date.now()>=state.retryAt)void readChat();else error("History is temporarily unavailable. Try after "+new Date(state.retryAt).toLocaleTimeString()+".");});
$("list-refresh").addEventListener("click",()=>void loadList(true));
$("more").addEventListener("click",()=>void loadList(false));
$("toggle-sidebar").addEventListener("click",()=>document.body.classList.toggle("sidebar-hidden"));
for(const button of document.querySelectorAll("[data-list]"))button.addEventListener("click",()=>setListMode(button.dataset.list));
if(matchMedia("(max-width:720px)").matches)document.body.classList.add("sidebar-hidden");
async function refreshLoop(){await poll();setTimeout(refreshLoop,10000);}
void loadList(true);
if(/^#[0-9a-f-]{36}$/i.test(location.hash))select(location.hash.slice(1).toLowerCase());
composerState();setTimeout(refreshLoop,10000);
