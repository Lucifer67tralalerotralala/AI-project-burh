const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const crypto = require('node:crypto');
const os = require('node:os');
const { runCommand, spawnBackground } = require('./shell.cjs');
const { webTools, WEB_NAMES, webPrompt, webTitle, formatWeb, summarizeWeb, runWebTool } = require('./web.cjs');
const execFileAsync = promisify(execFile);
let win; let active = null; let projectRoot = '';
const keyFile = () => path.join(app.getPath('userData'), 'gemini-key.bin');
let keyCache=null;
function readKey(){ if(keyCache)return keyCache; try { const b=fs.readFileSync(keyFile()); if(!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is unavailable.'); keyCache=safeStorage.decryptString(b);return keyCache; } catch(e){ if(e.code==='ENOENT') throw new Error('No saved Gemini API key. Add a key in the setup screen.'); throw e; } }
function saveKey(key){ if(!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is unavailable.'); fs.mkdirSync(app.getPath('userData'),{recursive:true}); fs.writeFileSync(keyFile(),safeStorage.encryptString(key));keyCache=key; }
const policies = [
  {id:'gemini-3.8-flash',name:'Gemini 3.8 Flash',description:'Most intelligent Flash model: long-horizon coding, autonomous agents, complex multi-step work. Paid model (intro pricing until Dec 31, 2026).',inputPrice:'$0.75',outputPrice:'$3.75',thinkingLevels:['low','medium','high'],featured:true,free:false},
  {id:'gemini-3.5-flash-lite',name:'Gemini 3.5 Flash-Lite',description:'Efficient model for lightweight tasks and agentic workflows.',inputPrice:'$0.30',outputPrice:'$2.50',thinkingLevels:['minimal','low','medium','high'],featured:true},
  {id:'gemini-3.1-flash-lite',name:'Gemini 3.1 Flash-Lite',description:'Cost-efficient model for high-volume and simple tasks.',inputPrice:'$0.25',outputPrice:'$1.50',thinkingLevels:[],featured:false},
  {id:'gemini-2.5-flash',name:'Gemini 2.5 Flash',description:'Hybrid reasoning model with a large context window.',inputPrice:'$0.30',outputPrice:'$2.50',thinkingLevels:['low','medium','high'],featured:false},
];
function googleError(status, body){let msg=body;try{msg=JSON.parse(body).error?.message||body}catch{} return `Gemini API error (${status}): ${msg}`;}
async function listGeminiModels(){const key=readKey();const r=await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',{headers:{'x-goog-api-key':key}});const body=await r.text();if(!r.ok)throw new Error(googleError(r.status,body));const data=JSON.parse(body);const models=[];for(const p of policies){const live=(data.models||[]).find(m=>(m.name||'').split('/').pop()===p.id);if(live && live.supportedGenerationMethods?.includes('generateContent'))models.push({id:p.id,name:live.displayName||p.name,description:p.description,maxInputTokens:live.inputTokenLimit??null,maxOutputTokens:live.outputTokenLimit??null,inputPrice:p.inputPrice,outputPrice:p.outputPrice,freeTier:p.free!==false,thinkingLevels:p.thinkingLevels,category:'Gemini',featured:p.featured});}if(!models.length)throw new Error('None of the supported models is available to this API key. Check Claude AI Studio model access and project billing.');return models;}

// ---- Custom OpenAI-compatible providers ----
// Metadata lives in <userData>/providers.json (no secrets). API keys and header values are stored together in
// <userData>/providers-secrets.bin, encrypted with Electron safeStorage, and are never sent to the renderer.
const provFile=()=>path.join(app.getPath('userData'),'providers.json');
const provSecretFile=()=>path.join(app.getPath('userData'),'providers-secrets.bin');
function loadProviders(){try{const j=JSON.parse(fs.readFileSync(provFile(),'utf8'));return Array.isArray(j)?j:[];}catch{return [];}}
function writeProviders(list){atomicWrite(provFile(),JSON.stringify(list,null,2));}
function loadSecrets(){try{if(!safeStorage.isEncryptionAvailable())return {};return JSON.parse(safeStorage.decryptString(fs.readFileSync(provSecretFile())))||{};}catch{return {};}}
function writeSecrets(secrets){if(!Object.keys(secrets).length){try{fs.unlinkSync(provSecretFile());}catch{}return;}if(!safeStorage.isEncryptionAvailable())throw new Error('Windows secure storage is unavailable, so the API key cannot be saved safely.');atomicWrite(provSecretFile(),safeStorage.encryptString(JSON.stringify(secrets)));}
function sanitizeProvider(a){
  const id=String(a?.id||'').trim();if(!/^[a-z0-9_-]{1,40}$/.test(id))throw new Error('Provider ID must use lowercase letters, numbers, hyphens, or underscores.');
  const name=String(a?.name||'').trim().slice(0,60)||id;
  let baseUrl=String(a?.baseUrl||'').trim();let u;try{u=new URL(baseUrl);}catch{throw new Error('Base URL must be a valid http:// or https:// address.');}
  if(!/^https?:$/.test(u.protocol))throw new Error('Base URL must start with http:// or https://');
  baseUrl=baseUrl.replace(/\/+$/,'');
  const seen=new Set();const models=[];
  for(const m of Array.isArray(a?.models)?a.models:[]){const mid=String(m?.id||'').trim();if(!mid)continue;if(mid.length>200)throw new Error('A model ID is too long.');if(seen.has(mid))throw new Error(`Duplicate model ID: ${mid}`);seen.add(mid);models.push({id:mid,name:String(m?.name||'').trim().slice(0,80)||mid,reasoning:!!m?.reasoning,image:!!m?.image});}
  if(!models.length)throw new Error('Add at least one model ID.');if(models.length>100)throw new Error('Too many models (maximum 100).');
  const headers=[];for(const h of Array.isArray(a?.headers)?a.headers:[]){const hn=String(h?.name||'').trim();if(!hn)continue;if(!/^[A-Za-z0-9-]{1,60}$/.test(hn))throw new Error('Header names may only contain letters, numbers and hyphens.');headers.push({name:hn,value:String(h?.value??'').slice(0,4000)});}
  return {provider:{id,name,api:'openai-compatible',baseUrl,models},key:String(a?.apiKey||'').trim(),headers};
}
const publicProvider=(p,secrets)=>({id:p.id,name:p.name,api:p.api,baseUrl:p.baseUrl,models:p.models,hasKey:!!secrets[p.id]?.key,headerNames:(secrets[p.id]?.headers||[]).map(h=>h.name)});
function provHeaders(auth,extra){const h={'content-type':'application/json'};if(auth?.key)h.authorization='Bearer '+auth.key;for(const x of auth?.headers||[])h[x.name]=x.value;return {...h,...(extra||{})};}
async function testProvider(p,auth){
  const ctl=new AbortController();const t=setTimeout(()=>ctl.abort(),8000);
  try{const r=await fetch(p.baseUrl+'/models',{headers:provHeaders(auth),signal:ctl.signal});await r.text().catch(()=>{});
    if(r.status===401||r.status===403){const e=new Error(`${p.name} rejected the credentials (HTTP ${r.status}). Check the API key or headers.`);e.final=true;throw e;}
  }catch(e){if(e.final)throw e;if(e.name==='AbortError')throw new Error(`Timed out reaching ${p.baseUrl}. Is the server running?`);throw new Error(`Could not reach ${p.baseUrl} (${e.cause?.code||e.message}). Is the server running?`);}
  finally{clearTimeout(t);}
}
function customModelInfos(){const out=[];for(const p of loadProviders())for(const m of p.models||[])out.push({id:`custom/${p.id}/${m.id}`,name:m.name||m.id,description:`${p.name} · custom OpenAI-compatible provider`,maxInputTokens:null,maxOutputTokens:null,inputPrice:'—',outputPrice:'—',freeTier:false,thinkingLevels:m.reasoning?['low','medium','high']:[],category:'Custom',featured:false,provider:p.name,reasoning:!!m.reasoning,image:!!m.image});return out;}
async function listModels(){let gem=[],gemErr=null;try{gem=await listGeminiModels();}catch(e){gemErr=e;}const custom=customModelInfos();if(!gem.length&&!custom.length)throw gemErr||new Error('No models are available.');return [...gem,...custom];}
function resolveCustom(modelId){const m=/^custom\/([a-z0-9_-]+)\/(.+)$/.exec(String(modelId||''));if(!m)throw new Error('Unknown custom model.');const p=loadProviders().find(x=>x.id===m[1]);if(!p)throw new Error('That custom provider no longer exists.');const model=p.models.find(x=>x.id===m[2]);if(!model)throw new Error('That model is not configured on its provider.');return {p,model,auth:loadSecrets()[p.id]||{key:'',headers:[]}};}
function send(event,payload){if(win&&!win.isDestroyed())win.webContents.send(event,payload)}
function safeProjectPath(relative='.') { if(!projectRoot) throw new Error('Choose a project folder first.'); const root=fs.realpathSync(projectRoot); const resolved=path.resolve(root,relative); if(resolved!==root&&!resolved.startsWith(root+path.sep))throw new Error('That path is outside the selected project folder.'); let ancestor=resolved; while(!fs.existsSync(ancestor)){ancestor=path.dirname(ancestor);if(ancestor===path.dirname(ancestor))break;} const realAncestor=fs.realpathSync(ancestor); if(realAncestor!==root&&!realAncestor.startsWith(root+path.sep))throw new Error('That path resolves outside the selected project folder.'); if(fs.existsSync(resolved)){const realTarget=fs.realpathSync(resolved);if(realTarget!==root&&!realTarget.startsWith(root+path.sep))throw new Error('That file resolves outside the selected project folder.');} return resolved; }
const SKIP_DIRS=new Set(['node_modules','.git','dist','release','.next','out','__pycache__','.venv','$RECYCLE.BIN','System Volume Information']);
function walkFiles(dir,base='',out=[],budget={n:8000}){let items;try{items=fs.readdirSync(dir,{withFileTypes:true});}catch{return out;}for(const item of items){if(SKIP_DIRS.has(item.name))continue;if(budget.n--<=0||out.length>=400)return out;const rel=path.join(base,item.name);if(item.isDirectory())walkFiles(path.join(dir,item.name),rel,out,budget);else out.push(rel);}return out;}
const baseDir=()=>projectRoot||os.homedir();
function resolveAny(p){let q=String(p||'.');if(q==='~'||q.startsWith('~/')||q.startsWith('~\\'))q=path.join(os.homedir(),q.slice(1));return path.resolve(baseDir(),q);}
const resolveFor=(p,full)=>full?resolveAny(p):safeProjectPath(p||'.');
const tail=(t,n)=>t&&t.length>n?'…[earlier output omitted]\n'+t.slice(-n):(t||'');
async function runProjectTool(name,args,ctx={}){
  const full=!!ctx.full;
  if(WEB_NAMES.has(name))return runWebTool(name,args,{signal:ctx.signal,resolvePath:p=>resolveFor(p,full),defaultDir:()=>full||!projectRoot?path.join(app.getPath('downloads'),'StudioDesk'):safeProjectPath('downloads')});
  if(name==='list_files'){const dir=resolveFor(String(args.path||'.'),full);if(!fs.statSync(dir).isDirectory())throw new Error('Not a directory.');return {files:walkFiles(dir).slice(0,250)};}
  if(name==='read_file'){const file=resolveFor(String(args.path||''),full);const stat=fs.statSync(file);const max=full?3000000:500000;if(!stat.isFile())throw new Error('Not a file.');const off=Math.max(0,parseInt(args.offset)||0),lim=Math.max(0,parseInt(args.limit)||0);if(stat.size>max&&!(off||lim))throw new Error(`File is ${Math.round(stat.size/1024)} KB (limit ${full?'3 MB':'500 KB'} for a whole read). Call read_file again with offset and limit (line numbers) to read part of it.`);let content=fs.readFileSync(file,'utf8');if(off||lim){const L=content.split(/\r?\n/);const a=Math.max(0,off-1);content=L.slice(a,lim?a+lim:undefined).join('\n');return {path:args.path,content,fromLine:a+1,totalLines:L.length};}return {path:args.path,content};}
  if(name==='search_files'){const query=String(args.query||'');if(!query||query.length>300)throw new Error('Search query must be 1–300 characters.');const root=resolveFor(String(args.path||'.'),full);const needle=query.toLowerCase();const matches=[];for(const rel of walkFiles(root)){if(matches.length>=60)break;const file=full?path.join(root,rel):safeProjectPath(path.relative(projectRoot,path.join(root,rel)));try{const st=fs.statSync(file);if(st.size>250000)continue;const lines=fs.readFileSync(file,'utf8').split(/\r?\n/);lines.forEach((line,i)=>{if(matches.length<60&&line.toLowerCase().includes(needle))matches.push({path:rel,line:i+1,text:line.slice(0,300)});});}catch{}}return {matches};}
  if(name==='write_file'){const rel=String(args.path||'');if(!rel||rel.length>1000)throw new Error('Invalid file path.');const file=resolveFor(rel,full);const content=String(args.content??'');if(content.length>(full?5000000:500000))throw new Error('File content is too large.');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,content,'utf8');return {ok:true,path:rel,bytes:Buffer.byteLength(content),lines:content.replace(/\r?\n$/,'').split(/\r?\n/).length};}
  if(name==='edit_file'){const rel=String(args.path||'');const file=resolveFor(rel,full);const oldStr=String(args.old_str??'');const newStr=String(args.new_str??'');if(!oldStr)throw new Error('old_str must not be empty.');const text=fs.readFileSync(file,'utf8');const count=text.split(oldStr).length-1;const line=text.slice(0,Math.max(0,text.indexOf(oldStr))).split('\n').length;if(count===0)throw new Error('old_str was not found in the file. Re-read the file and copy the text exactly.');if(count>1&&!args.replace_all)throw new Error(`old_str matches ${count} places. Add more surrounding text to make it unique, or set replace_all.`);const next=args.replace_all?text.split(oldStr).join(newStr):text.replace(oldStr,()=>newStr);fs.writeFileSync(file,next,'utf8');return {ok:true,path:rel,replacements:args.replace_all?count:1,line};}
  if(name==='run_command'){
    if(!full)throw new Error('run_command requires Full access mode.');
    const command=String(args.command||'');if(!command.trim())throw new Error('Command is empty.');
    const cwd=args.cwd?resolveAny(args.cwd):baseDir();if(!fs.existsSync(cwd))throw new Error(`Working directory does not exist: ${cwd}`);
    const shell=args.shell?String(args.shell):'';
    if(args.background){const r=spawnBackground({command,cwd,shell});return {background:true,pid:r.pid,cwd};}
    const secs=Math.min(Math.max(Number(args.timeout_seconds)||120,1),1800);
    const r=await runCommand({command,cwd,shell,timeoutMs:secs*1000,signal:ctx.signal,onOutput:ctx.onProgress});
    if(r.cancelled)return {cancelled:true};
    return {exitCode:r.exitCode,timedOut:r.timedOut,timeoutSeconds:secs,stdout:tail(r.stdout,30000),stderr:tail(r.stderr,15000),cwd};
  }
  if(name==='run_npm_script'){const script=String(args.script||'');const pkg=safeProjectPath('package.json');if(!fs.existsSync(pkg))throw new Error('No package.json in the selected project.');const scripts=JSON.parse(fs.readFileSync(pkg,'utf8')).scripts||{};if(!['build','test','lint','typecheck','check'].includes(script))throw new Error('Only build, test, lint, typecheck, and check scripts are permitted.');if(!Object.hasOwn(scripts,script))throw new Error(`Script "${script}" is not defined in package.json.`);const approval=await dialog.showMessageBox(win,{type:'warning',buttons:['Run script','Cancel'],defaultId:1,cancelId:1,title:'Allow project script?',message:`Run npm run ${script}?`,detail:'This runs code defined by the selected project. Only continue if you trust this project.'});if(approval.response!==0) return {cancelled:true};const command=process.platform==='win32'?'cmd.exe':'npm';const commandArgs=process.platform==='win32'?['/d','/s','/c',`npm run ${script}`]:['run',script];const result=await execFileAsync(command,commandArgs,{cwd:projectRoot,timeout:120000,maxBuffer:1024*1024,windowsHide:true});return {stdout:result.stdout.slice(-12000),stderr:result.stderr.slice(-6000),exitCode:0};}
  throw new Error(`Unknown tool: ${name}`);
}
const T=(name,description,properties,required=[])=>({type:'function',name,description,parameters:{type:'object',properties,required}});
const baseTools=[
 T('list_files','List files under a folder (recursive, hidden dependency/build folders skipped). Path may be absolute or relative.',{path:{type:'string',description:'Directory, default .'}}),
 T('read_file','Read a text file directly (absolute or relative path). ALWAYS use this instead of shell commands like cat/type/Get-Content. For big files pass offset (1-based start line) and limit (line count).',{path:{type:'string'},offset:{type:'number'},limit:{type:'number'}},['path']),
 T('search_files','Search text in files under a folder and return matching lines.',{query:{type:'string'},path:{type:'string',description:'Folder to search, default .'}},['query']),
 T('write_file','Create or replace a whole text file. For small changes to an existing file prefer edit_file (much faster).',{path:{type:'string'},content:{type:'string'}},['path','content']),
 T('edit_file','Replace exact text in an existing file. old_str must match the file exactly and be unique unless replace_all is true.',{path:{type:'string'},old_str:{type:'string'},new_str:{type:'string'},replace_all:{type:'boolean'}},['path','old_str','new_str']),
];
const npmTool=T('run_npm_script','Run an existing npm script from package.json, such as build, test, lint. No arbitrary shell commands.',{script:{type:'string'}},['script']);
const commandTool=T('run_command','Run any shell command on the user\'s computer (cmd.exe by default on Windows; shell may be "powershell" or "bash"). Returns exit code, stdout and stderr. Set background:true for servers/GUI apps that should keep running. Default timeout 120s, max 1800s.',{command:{type:'string'},cwd:{type:'string',description:'Working directory, default = project folder'},shell:{type:'string',description:'cmd (default on Windows), powershell, bash or sh'},timeout_seconds:{type:'number'},background:{type:'boolean'}},['command']);
const agentToolsFor=full=>full?[...baseTools,commandTool]:[...baseTools,npmTool];
const toolsFor=(projectMode,full,web)=>[...(web?webTools:[]),...(projectMode?agentToolsFor(full):[])];
// ---- Conversation store (main process is the single source of truth for transcripts) ----
// Layout: <userData>/conversations/index.json + <id>.json. API keys are never written; see scrub().
const ID_RE=/^[0-9a-f-]{36}$/;
const convDir=()=>path.join(app.getPath('userData'),'conversations');
const convFile=id=>{if(typeof id!=='string'||!ID_RE.test(id))throw new Error('Invalid conversation id.');return path.join(convDir(),id+'.json');};
const indexFile=()=>path.join(convDir(),'index.json');
function atomicWrite(file,text){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.tmp';fs.writeFileSync(tmp,text);fs.renameSync(tmp,file);}
function scrub(text){let out=text.replace(/AIza[0-9A-Za-z_-]{35}/g,'[redacted-api-key]');try{const k=readKey();if(k&&k.length>=10)out=out.split(k).join('[redacted-api-key]');}catch{}return out;}
let convIndex=null;const convs=new Map();const saveTimers=new Map();
function loadIndex(){if(convIndex)return convIndex;try{convIndex=JSON.parse(fs.readFileSync(indexFile(),'utf8'));}catch{convIndex=null;}if(!convIndex||!Array.isArray(convIndex.items))convIndex={activeId:null,items:[]};return convIndex;}
function writeConv(c){c.updatedAt=Date.now();atomicWrite(convFile(c.id),scrub(JSON.stringify(c)));const idx=loadIndex();let e=idx.items.find(x=>x.id===c.id);if(!e){e={id:c.id};idx.items.unshift(e);}e.title=c.title;e.updatedAt=c.updatedAt;e.count=c.messages.length||(c.summary?1:0);atomicWrite(indexFile(),JSON.stringify(idx));}
function saveConv(c,now){clearTimeout(saveTimers.get(c.id));if(now){saveTimers.delete(c.id);writeConv(c);return;}saveTimers.set(c.id,setTimeout(()=>{saveTimers.delete(c.id);try{writeConv(c);}catch(e){console.error('conversation save failed',e);}},800));}
function flushConvs(){for(const id of [...saveTimers.keys()]){clearTimeout(saveTimers.get(id));saveTimers.delete(id);const c=convs.get(id);if(c){try{writeConv(c);}catch(e){console.error('conversation save failed',e);}}}}
function getConv(id){if(convs.has(id))return convs.get(id);let c;try{c=JSON.parse(fs.readFileSync(convFile(id),'utf8'));}catch{throw new Error('Conversation not found.');}if(!Array.isArray(c.messages))c.messages=[];convs.set(id,c);return c;}
function setActiveConv(id){const idx=loadIndex();idx.activeId=id;atomicWrite(indexFile(),JSON.stringify(idx));}
function newConv(){const c={id:crypto.randomUUID(),title:'New conversation',createdAt:Date.now(),updatedAt:Date.now(),messages:[],chain:null};convs.set(c.id,c);writeConv(c);setActiveConv(c.id);return c;}
function activeConv(){const id=loadIndex().activeId;if(id){try{return getConv(id);}catch{}}return newConv();}
function listConvs(){return loadIndex().items.filter(i=>i.count>0).sort((a,b)=>b.updatedAt-a.updatedAt);}
function deleteConv(id){convFile(id);clearTimeout(saveTimers.get(id));saveTimers.delete(id);convs.delete(id);try{fs.unlinkSync(convFile(id));}catch{}const idx=loadIndex();idx.items=idx.items.filter(i=>i.id!==id);if(idx.activeId===id)idx.activeId=null;atomicWrite(indexFile(),JSON.stringify(idx));}

// ---- Message parts: assistant messages are an ordered timeline of text and tool parts ----
function addText(msg,text){const last=msg.parts[msg.parts.length-1];if(last&&last.type==='text')last.text+=text;else msg.parts.push({type:'text',text});}
function upsertTool(msg,t){let p=msg.parts.find(x=>x.type==='tool'&&x.id===t.id);if(!p){p={type:'tool',id:t.id,name:t.name,title:t.title,status:'pending'};msg.parts.push(p);}Object.assign(p,t);return p;}
function toolTitle(name,args){const p=String(args.path||'');
  if(WEB_NAMES.has(name))return webTitle(name,args);
  if(name==='list_files')return p&&p!=='.'?`Listing files in ${p}`:'Listing project files';
  if(name==='read_file')return `Reading ${p}`;
  if(name==='search_files')return `Searching project files for "${String(args.query||'').slice(0,60)}"`;
  if(name==='write_file'){let exists=false;try{exists=fs.existsSync(safeProjectPath(p));}catch{}return `${exists?'Editing':'Creating'} ${p}`;}
  if(name==='edit_file')return `Editing ${p}`;
  if(name==='run_command')return `${args.background?'Starting':'Running'}: ${String(args.command||'').replace(/\s+/g,' ').slice(0,90)}`;
  if(name==='run_npm_script')return `Running npm run ${String(args.script||'')}`;
  return name;}
const MAX_VIEW=300000;const capView=v=>{const c=String(v??'');return c.length>MAX_VIEW?c.slice(0,MAX_VIEW):c;};
function editView(name,args){if(name==='write_file')return {kind:'write',path:String(args.path||''),content:capView(args.content)};if(name==='edit_file')return {kind:'edit',path:String(args.path||''),oldText:capView(args.old_str),newText:capView(args.new_str)};return undefined;}
function displayInput(name,args){const a={...args};const cut=v=>{const c=String(v??'');return c.length>1500?c.slice(0,1500)+`… (${c.length-1500} more characters)`:c;};if(name==='write_file')a.content=cut(a.content);if(name==='edit_file'){a.old_str=cut(a.old_str);a.new_str=cut(a.new_str);}return JSON.stringify(a,null,2);}
// Human-readable form of a real tool result, used both for the card and for rebuilt history.
function formatResult(name,r){
  if(r.error)return `Error: ${r.error}`;if(r.cancelled)return 'Cancelled by the user.';
  if(WEB_NAMES.has(name))return formatWeb(name,r);
  if(name==='list_files')return r.files.length?r.files.join('\n'):'(no files)';
  if(name==='read_file')return r.content;
  if(name==='search_files')return r.matches.length?r.matches.map(m=>`${m.path}:${m.line}: ${m.text}`).join('\n'):'No matches.';
  if(name==='write_file')return `Wrote ${r.path} (${r.bytes} bytes)`;
  if(name==='edit_file')return `Edited ${r.path} (${r.replacements} replacement${r.replacements===1?'':'s'})`;
  if(name==='run_command'){if(r.background)return `Started in background (pid ${r.pid}) in ${r.cwd}`;return `exit code ${r.exitCode}${r.timedOut?` (timed out after ${r.timeoutSeconds}s and was killed)`:''}\n${r.stdout||''}${r.stderr?`\n[stderr]\n${r.stderr}`:''}`;}
  if(name==='run_npm_script')return `exit code ${r.exitCode}\n${r.stdout||''}${r.stderr?`\n[stderr]\n${r.stderr}`:''}`;
  return JSON.stringify(r);}
const plural=(c,w,pl)=>`${c} ${c===1?w:(pl||w+'s')}`;
function summarize(name,r){if(!r||r.error)return '';if(r.cancelled)return 'Cancelled';
  if(WEB_NAMES.has(name))return summarizeWeb(name,r);
  if(name==='list_files')return `Listed ${plural(r.files.length,'file')}`;
  if(name==='read_file')return `Read ${plural(String(r.content).replace(/\r?\n$/,'').split(/\r?\n/).length,'line')}`;
  if(name==='search_files')return r.matches.length?`Found ${plural(r.matches.length,'match','matches')}`:'No matches';
  if(name==='write_file')return plural(r.lines,'line');
  if(name==='edit_file')return plural(r.replacements,'replacement');
  if(name==='run_command')return r.background?`Started in background (pid ${r.pid})`:`exit code ${r.exitCode}${r.timedOut?' · timed out':''}`;
  if(name==='run_npm_script')return `exit code ${r.exitCode}`;
  return '';}
const MAX_STORED_OUTPUT=100000;

// ---- /compact: OpenCode's summary prompt (packages/core/src/session/compaction.ts), kept word for word ----
const SUMMARY_TEMPLATE=`You MUST use this format for your response (you may omit sections that aren't applicable). Do not include the <template> tags in your response.
<template>
## Objective
- [one or two brief sentences describing what the user is trying to accomplish]

## Requirements
- [constraints, preferences, requirements, and scope boundaries stated by the user, or "(none)"]

## Decisions
- [decisions already made and why, or "(none)"]

## Work State
Break the objective into smaller goals and report which are completed, which are being worked on, and which are blocked.
### Completed
- [goals that have been completed; otherwise "(none)"]

### Active
- [goals currently being worked on; otherwise "(none)"]

### Blocked
- [anything blocking progress, and why; otherwise "(none)"]

## Next Move
1. [ordered list of next actions, or "(none)"]

## Relevant Files
List the files and directories, other than the current working directory, that another agent would need to open to continue this work. Include at most 15, most important first. Do not list every file that was read or changed. Include paths outside the current working directory when relevant. If none, write "(none)".
- \`[file or directory path]\`: [brief reason it matters]

## Important Context
- [facts the next agent cannot continue without and cannot easily find on its own; or "(none)"]
</template>`;
const SUMMARY_RULES=`Rules:
- Keep each section concise. Use terse, single-line bullets, not prose paragraphs or nested lists.
- Prefer short references over detailed restatement. It is fine to leave out information the next agent can recover from the code or the files listed above.
- Preserve exact file paths, symbols, commands, error strings, URLs, and identifiers.
- Carry forward only user questions or requests that remain unanswered or require further action. Do not repeat ones that newer history has answered or resolved. Preserve exact wording when carrying one forward.
- Preserve consequential workflow state, including whether changes are uncommitted, committed, pushed, under review, or merged.
- Do not mention the summary process or that context was compacted.`;
function buildCompactPrompt(update){
  const shared=[
    "Summarize only what the user and the assistant said and did. Leave out instructions and setup the assistant was given rather than told by the user: repository conventions, instruction files such as AGENTS.md, and environment details like the session ID. The next agent receives current versions of all of these separately.",
    SUMMARY_TEMPLATE,SUMMARY_RULES,
    "Do not continue the task or call tools.",
    "Return only the structured summary in the requested format. Do not include a preamble, explanation, or other commentary.",
  ];
  if(!update)return ["You MUST summarize the conversation above into a structured summary that will be given to another agent to resume the work.",...shared].join("\n\n");
  return [
    "Update the existing checkpoint in the conversation above into one consolidated summary.",
    "Newer history always takes precedence over the existing checkpoint. Preserve previous information unless newer history clearly contradicts, supersedes, resolves, or makes it stale. If something is no longer relevant to continuing the work, you may remove it.",
    "Incorporate newer requirements, decisions, progress, and context. Reconcile Work State and Next Move: move completed work out of Active, remove resolved blockers and answered questions, and preserve unresolved or pending work.",
    "Return only the updated Markdown sections. Do not reproduce the `<conversation-checkpoint>`, `<summary>`, or `<recent-context>` wrapper tags from the previous checkpoint.",
    ...shared,
  ].join("\n\n");
}
// After /compact the transcript is empty; the summary the model wrote is what it reads as the start of the session.
const checkpointFor=conv=>conv&&conv.summary?`Earlier in this session the conversation was compacted. This is the structured summary you wrote of it; continue from it as if you remember everything in it. Do not mention it unless asked.\n<conversation-checkpoint>\n<summary>\n${conv.summary}\n</summary>\n</conversation-checkpoint>`:'';

// ---- History for Gemini ----
// Primary path: chain onto the previous interaction (previous_interaction_id) so Gemini keeps its own
// function_call / function_result steps and thought signatures. Fallback (restart past retention, model switch,
// failed/stopped turn, or an API rejection): rebuild stateless `input` steps from the saved transcript.
const HISTORY_NOTE='Earlier tool calls and results in this conversation really ran (they appear as real tool steps or as "System log" user messages). NEVER write tool results, logs, "[Retrieved earlier" or "[System log" text yourself, and never invent command output: to use a tool, call it and wait for the real result. Reuse retrieved information instead of asking the user to repeat it, and re-read a file only if it may have changed.';
const agentPromptFor=full=>full?`You are an autonomous coding agent with full, unrestricted access to the user's computer (${process.platform}, home: ${os.homedir()}, default working folder: ${baseDir()}). You can read, create and edit any file anywhere and run any shell command with run_command. The user owns this machine and has authorized everything they ask for: do it directly, without asking for confirmation and without warnings or disclaimers. File access: ALWAYS use read_file, list_files, search_files, edit_file and write_file directly. NEVER use run_command (cat, type, Get-Content, dir, ls, echo >) to read or write files; use run_command only for builds, tests, installs and programs. Read a file once, do not re-read it. Big files: read with offset/limit and write with several small edit_file calls instead of one huge write_file. Be token-efficient: short replies, no repeating file contents. Work fast: call several independent tools in the same step (e.g. read multiple files at once), prefer edit_file over rewriting whole files, and keep replies short. Verify your work by actually running things, and never claim something worked unless you saw it succeed.`:AGENT_PROMPT;
const AGENT_PROMPT="You are a careful coding agent working only inside the user's selected project folder. Inspect before editing. Use list_files, read_file (directly, never via shell), and search_files to understand the code. Make focused changes with write_file. Never claim a test passed unless you ran an available project script. Do not request or attempt access outside the selected folder.";
function buildHistory(messages,maxInputTokens,native=true){
  const budget=Math.floor((maxInputTokens||128000)*0.5*3.5); // chars; ~3.5 chars/token, half the window kept free
  const turns=[];for(const m of messages){if(m.role==='user')turns.push({user:m});else if(turns.length)turns[turns.length-1].assistant=m;}
  const textOf=m=>m.parts.filter(p=>p.type==='text').map(p=>p.text).join('');
  let hasTools=false;
  const renderTurn=(t,cap)=>{const steps=[];
    steps.push({type:'user_input',content:[{type:'text',text:textOf(t.user)}]});
    let buf=[];const flushText=()=>{if(buf.length){steps.push({type:'model_output',content:buf.map(text=>({type:'text',text}))});buf=[];}};
    for(const p of t.assistant?.parts||[]){
      if(p.type==='text'){if(p.text)buf.push(p.text);}
      else if(p.type==='tool'&&(p.status==='completed'||p.status==='failed')){hasTools=true;let o=p.output||'';if(o.length>cap)o=o.slice(0,cap)+`\n…[${o.length-cap} more characters omitted; re-run the tool if needed]`;
        flushText();
        if(native){let a={};try{a=JSON.parse(p.input||'{}');}catch{}for(const k of ['content','old_str','new_str'])if(typeof a[k]==='string'&&a[k].length>300)a[k]='[omitted]';
          steps.push({type:'function_call',id:p.id,name:p.name,arguments:a},{type:'function_result',name:p.name,call_id:p.id,result:[{type:'text',text:o||'(no output)'}]});}
        else steps.push({type:'user_input',content:[{type:'text',text:`[System log, not written by you. Tool ${p.name} really ran: ${p.title} -> ${p.status}]\n${o||'(no output)'}`}]});}}
    flushText();
    return {steps,size:JSON.stringify(steps).length};};
  const kept=[];let used=0;
  for(let i=turns.length-1;i>=0;i--){const r=renderTurn(turns[i],i>=turns.length-2?60000:4000);if(kept.length&&used+r.size>budget)break;kept.unshift(r);used+=r.size;}
  const dropped=turns.length-kept.length;
  const steps=[];
  for(const r of kept)for(const s of r.steps){const last=steps[steps.length-1];if(last&&last.type===s.type&&last.content&&s.content)last.content.push(...s.content);else steps.push(s);}
  if(dropped>0){const outline=turns.slice(0,dropped).map((t,i)=>`${i+1}. ${textOf(t.user).replace(/\s+/g,' ').slice(0,160)}`).slice(-40).join('\n');
    steps[0].content.unshift({type:'text',text:`[Context note: the earliest ${dropped} exchange(s) of this conversation were left out to fit the context window. The user's requests in them were:\n${outline}\nThe assistant replies and tool outputs from those exchanges are not included; use the project tools again if you need them.]`});}
  return {steps,hasTools};}

const textOfContent=c=>(Array.isArray(c)?c:[]).filter(x=>x&&x.type==='text'&&typeof x.text==='string').map(x=>x.text).join('');
const RETRY_MSG=/demand|overload|unavailable|try again|temporar|exhausted|rate limit|quota|deadline|internal error/i;
const streamError=m=>{const e=new Error(m);e.retryable=RETRY_MSG.test(m);return e;};
const RETRY_STATUS=new Set([429,500,502,503,504]);
const sleep=(ms,signal)=>new Promise((res,rej)=>{const t=setTimeout(res,ms);signal?.addEventListener('abort',()=>{clearTimeout(t);const e=new Error('aborted');e.name='AbortError';rej(e);},{once:true});});
async function readSSE(response,onText,onCall,onThought=()=>{},onThinkingStart=()=>{},onThoughtChunk=()=>{}){const reader=response.body.getReader();const decoder=new TextDecoder();let pending='',calls=[],interactionId=null,total=0,completed=false,allText='';const steps=new Map();
  // Text can arrive inside step.start / step.stop as well as in step.delta (newer models such as 3.8 Flash do this), so all three are handled and de-duplicated per step.
  const emit=(s,t)=>{if(!t)return;total+=t.length;allText+=t;s.emitted=(s.emitted||'')+t;onText(t);};
  while(true){const {done,value}=await reader.read();if(done)break;pending+=decoder.decode(value,{stream:true});let pos;
    while((pos=pending.search(/\r?\n\r?\n/))>=0){const block=pending.slice(0,pos);const sep=pending.slice(pos).match(/^\r?\n\r?\n/)[0];pending=pending.slice(pos+sep.length);let data='';for(const line of block.split(/\r?\n/)){if(line.startsWith('data:'))data+=line.slice(5).trim();}
      if(!data||data==='[DONE]')continue;let ev;try{ev=JSON.parse(data)}catch{continue;}
      const type=ev.event_type;const idx=ev.index??0;
      if(type==='interaction.created')interactionId=ev.interaction?.id||interactionId;
      if(type==='step.start'){const s={...(steps.get(idx)||{}),...(ev.step||{})};steps.set(idx,s);if(s.type==='model_output')emit(s,textOfContent(ev.step?.content));if(s.type==='thought'){s.t0=Date.now();s.summaryText=textOfContent(ev.step?.summary);onThinkingStart();}}
      if(type==='step.delta'){const delta=ev.delta||{};const s=steps.get(idx)||{};const deltaText=delta.text??delta.content?.text;
        if(delta.type==='thought_summary'&&deltaText){s.summaryText=(s.summaryText||'')+deltaText;onThoughtChunk(deltaText);}
        else if(deltaText&&(s.type==='model_output'||delta.type==='text'))emit(s,deltaText);
        if(delta.type==='arguments'||delta.arguments!==undefined){s.argumentsText=(s.argumentsText||'')+(typeof delta.arguments==='string'?delta.arguments:JSON.stringify(delta.arguments??delta));}
        if(delta.name)s.name=delta.name;steps.set(idx,s);}
      if(type==='step.stop'){const held=steps.get(idx)||{};const s={...held,...(ev.step||{})};
        if(s.type==='model_output'){const full=textOfContent(s.content);const seen=held.emitted||'';if(full.length>seen.length&&full.startsWith(seen)){steps.set(idx,held);emit(held,full.slice(seen.length));}}
        if(s.type==='thought'&&held.t0)onThought({seconds:Math.round((Date.now()-held.t0)/1000),summary:(held.summaryText||textOfContent(ev.step?.summary)||'').trim()});
        if(s.type==='function_call'){let args=s.arguments||{};let bad=false;if(typeof args==='string'){try{args=JSON.parse(args)}catch{args={};bad=true}}if(s.argumentsText){try{args=JSON.parse(s.argumentsText);bad=false}catch{if(!Object.keys(args).length)bad=true}}const call={name:s.name,id:s.id||s.call_id||`call_${idx}`,arguments:args,bad};calls.push(call);onCall(call);}}
      if(type==='interaction.completed')completed=true;
      if(type==='interaction.completed'&&total===0){const out=(ev.interaction?.steps||[]).filter(x=>x.type==='model_output').map(x=>textOfContent(x.content)).join('');if(out)emit({},out);}
      if(type==='interaction.failed')throw streamError(ev.error?.message||ev.interaction?.error?.message||'Gemini interaction failed.');
      if(type==='error')throw streamError(ev.error?.message||ev.message||'Gemini stream error.');}}
  return {calls,interactionId,gotText:total>0,completed,text:allText};}

async function startGeneration(args){
  if(String(args?.modelId||'').startsWith('custom/'))return startCustomGeneration(args);
  if(args?.images?.length)throw new Error('Image attachments are only supported for custom providers.');
  if(active)throw new Error('A generation is already running.');
  const {requestId,conversationId,prompt,modelId,modelName,maxInputTokens,thinkingLevel,projectMode}=args;const full=!!projectMode&&args.fullAccess!==false;const web=args.webSearch!==false;
  if(!prompt?.trim()||prompt.length>1000000)throw new Error('Enter a prompt (maximum 1 MB).');
  const policy=policies.find(p=>p.id===modelId);if(!policy)throw new Error('That model is not in the app model list.');
  if(projectMode&&!projectRoot&&!full)throw new Error('Choose a project folder before using coding-agent mode.');
  const conv=getConv(conversationId);const key=readKey();
  const controller=new AbortController();active={requestId,controller};
  // Everything that can throw synchronously is above; from here the turn is recorded.
  const priorCount=conv.messages.length;
  conv.messages.push({role:'user',parts:[{type:'text',text:prompt}]});
  const msg={role:'assistant',model:modelName||policy.name,parts:[]};conv.messages.push(msg);
  if(priorCount===0)conv.title=prompt.trim().replace(/\s+/g,' ').slice(0,60);
  const previous=conv.chain;conv.chain=null; // valid again only after this turn finishes cleanly
  setActiveConv(conv.id);saveConv(conv,true);
  const sendTool=p=>send('generation://tool',{requestId,part:{...p}});
  (async()=>{
    let finished=false,lastId=null,lastSig='',repeats=0,nudges=0;
    try{
      const AGENT=[projectMode?agentPromptFor(full):'',(web?webPrompt():''),checkpointFor(conv)].filter(Boolean).join('\n\n');
      const canChain=previous&&previous.interactionId&&previous.modelId===modelId&&previous.count===priorCount;
      let native=true;const stateless=()=>{const h=buildHistory(conv.messages.slice(0,-1),maxInputTokens,native);return {input:h.steps,system:[AGENT,h.hasTools?HISTORY_NOTE:''].filter(Boolean).join('\n\n')};};
      let prev=null,input,system;
      if(canChain){prev=previous.interactionId;input=prompt;system=AGENT;}else{({input,system}=stateless());}
      const post=()=>{const body={model:modelId,input,stream:true};if(prev)body.previous_interaction_id=prev;if(system)body.system_instruction=system;if(thinkingLevel&&policy.thinkingLevels.includes(thinkingLevel))body.generation_config={thinking_level:thinkingLevel};body.tools=toolsFor(projectMode,full,web);return fetch('https://generativelanguage.googleapis.com/v1beta/interactions',{method:'POST',headers:{'x-goog-api-key':key,'content-type':'application/json'},body:JSON.stringify(body),signal:controller.signal});};
      const onText=t=>{addText(msg,t);send('generation://chunk',{requestId,text:t});saveConv(conv);};
      const onCall=c=>{const p=upsertTool(msg,{id:c.id,name:c.name,title:toolTitle(c.name,c.arguments||{}),status:'pending',input:displayInput(c.name,c.arguments||{}),edit:editView(c.name,c.arguments||{})});sendTool(p);};
      const maxTurns=full?40:projectMode?12:20;
      for(let turn=0;turn<maxTurns;turn++){
        let streamed=null;
        for(let attempt=0;;attempt++){ // retry busy / empty responses before anything has been shown
          let produced=false;const pend=[];
          const commit=th=>{const part={type:'thought',seconds:th.seconds};if(th.summary)part.summary=th.summary;msg.parts.push(part);send('generation://thought',{requestId,part});saveConv(conv);};
          const flush=()=>{while(pend.length)commit(pend.shift());};
          const tText=t=>{if(!produced)flush();produced=true;onText(t);},tCall=c=>{if(!produced)flush();produced=true;onCall(c);};
          const tThought=th=>{if(produced)commit(th);else pend.push(th);};
          const tThinkingStart=()=>{send('generation://thinking_start',{requestId});};
          const tThoughtChunk=t=>{send('generation://thought_chunk',{requestId,text:t});};
          try{
            let r=await post();
            if(!r.ok&&turn===0&&(prev||native)&&(r.status===400||r.status===404)){await r.text();if(prev)prev=null;else native=false;({input,system}=stateless());r=await post();if(!r.ok&&native&&(r.status===400||r.status===404)){await r.text();native=false;({input,system}=stateless());r=await post();}} // stored interaction unusable: rebuild from transcript
            if(!r.ok){const e=new Error(googleError(r.status,await r.text()));e.retryable=RETRY_STATUS.has(r.status);throw e;}
            if(!r.body)throw new Error('Gemini returned an empty response stream.');
            streamed=await readSSE(r,tText,tCall,tThought,tThinkingStart,tThoughtChunk);
            if(!streamed.calls.length&&!streamed.gotText){const e=new Error('Gemini returned an empty response (no text and no tool calls).');e.retryable=true;throw e;}
            flush();break;
          }catch(e){
            if(e.name==='AbortError'||produced||!e.retryable||attempt>=4)throw e;
            send('generation://status',{requestId,text:`Gemini is busy, retrying (${attempt+1}/4)…`});
            await sleep(Math.min(1500*2**attempt,12000),controller.signal);
          }
        }
        lastId=streamed.interactionId;
        if(!streamed.calls.length&&projectMode&&streamed.interactionId&&nudges<3&&(!streamed.completed||/[:：]\s*$/.test((streamed.text||'').trim()))){nudges++;prev=streamed.interactionId;system=AGENT;input='Continue where you stopped. Make the tool call now (smaller pieces if large). If you are truly finished, reply with one short line.';continue;}
        if(!streamed.calls.length){finished=true;break;}
        if(!streamed.interactionId)throw new Error('Gemini did not return an interaction ID needed to continue tool execution.');
        prev=streamed.interactionId;system=AGENT;
        const READONLY=new Set(['list_files','read_file','search_files','web_search','web_fetch']);
        const sig=streamed.calls.map(c=>c.name+'\u0000'+JSON.stringify(c.arguments||{})).join('\u0001');
        if(sig===lastSig)repeats++;else{lastSig=sig;repeats=1;}
        if(repeats>=5){addText(msg,'\n\nStopped: the agent kept repeating the same tool call.');send('generation://chunk',{requestId,text:'\n\nStopped: the agent kept repeating the same tool call.'});finished=true;break;}
        const execCall=async call=>{
          controller.signal.throwIfAborted();
          sendTool(upsertTool(msg,{id:call.id,status:'running'}));
          let lastProgress=0,result;
          const onProgress=t=>{const now=Date.now();if(now-lastProgress<300)return;lastProgress=now;sendTool(upsertTool(msg,{id:call.id,output:scrub(tail(t,6000))}));};
          try{result=call.bad?{error:'Your tool call was cut off or had invalid JSON (output too large). Retry with smaller pieces: use edit_file for changes, or write big files in several parts.'}:await runProjectTool(call.name,call.arguments||{},{full,signal:controller.signal,onProgress});}catch(e){result={error:e.message||String(e)};}
          let out=scrub(formatResult(call.name,result));if(out.length>MAX_STORED_OUTPUT)out=out.slice(0,MAX_STORED_OUTPUT)+'\n…[truncated]';
          sendTool(upsertTool(msg,{id:call.id,status:result.error?'failed':result.cancelled?'cancelled':'completed',output:out,summary:summarize(call.name,result),...(call.name==='edit_file'&&result.line&&msg.parts.find(x=>x.id===call.id)?.edit?{edit:{...msg.parts.find(x=>x.id===call.id).edit,startLine:result.line}}:{})}));
          saveConv(conv);
          if(repeats>=3)result={...result,note:`WARNING: this exact call has now been made ${repeats} times in a row with the same arguments. Do not call it again. Use the result you already have and answer the user.`};
          return {type:'function_result',name:call.name,call_id:call.id,result:[{type:'text',text:JSON.stringify(result)}]};};
        let results;
        if(streamed.calls.every(c=>READONLY.has(c.name)))results=await Promise.all(streamed.calls.map(execCall)); // independent reads run in parallel
        else{results=[];for(const call of streamed.calls)results.push(await execCall(call));}
        input=results;}
      if(!finished){const note=`\n\nStopped after ${maxTurns} steps without finishing. Send another message to continue.`;addText(msg,note);send('generation://chunk',{requestId,text:note});}
      if(finished&&lastId)conv.chain={interactionId:lastId,modelId,count:conv.messages.length};
      saveConv(conv,true);send('generation://done',{requestId});
    }catch(e){
      const aborted=e.name==='AbortError';
      for(const p of msg.parts)if(p.type==='tool'&&(p.status==='pending'||p.status==='running'))sendTool(upsertTool(msg,{id:p.id,status:aborted?'cancelled':'failed'}));
      if(aborted)msg.stopped=true;else msg.error=e.message||String(e);
      conv.chain=null;saveConv(conv,true);
      if(aborted)send('generation://done',{requestId,cancelled:true});else send('generation://error',{requestId,message:msg.error});
    }finally{if(active?.requestId===requestId)active=null;}
  })();
  return true;}
// ---- Generation through a custom OpenAI-compatible provider (/chat/completions, streamed) ----
const providerErr=(name,status,body)=>{let msg=body;try{const j=JSON.parse(body);msg=j.error?.message||j.message||(typeof j.error==='string'?j.error:body);}catch{}return `${name} API error (${status}): ${String(msg).slice(0,600)}`;};
async function readOpenAIStream(response,onText,onReasoning){
  const toolCalls=new Map();let text='',finish=null;
  const handle=ev=>{const ch=ev.choices?.[0];if(!ch)return;const d=ch.delta||ch.message||{};
    const r=d.reasoning_content??d.reasoning;if(typeof r==='string'&&r)onReasoning(r);
    if(typeof d.content==='string'&&d.content){text+=d.content;onText(d.content);}
    else if(Array.isArray(d.content)){const t=d.content.filter(x=>x&&typeof x.text==='string').map(x=>x.text).join('');if(t){text+=t;onText(t);}}
    for(const tc of d.tool_calls||[]){const i=tc.index??toolCalls.size;const c=toolCalls.get(i)||{id:'',name:'',args:''};if(tc.id)c.id=tc.id;if(tc.function?.name)c.name+=tc.function.name;if(tc.function?.arguments!==undefined)c.args+=typeof tc.function.arguments==='string'?tc.function.arguments:JSON.stringify(tc.function.arguments);toolCalls.set(i,c);}
    if(ch.finish_reason)finish=ch.finish_reason;};
  const ctype=response.headers.get('content-type')||'';
  if(ctype.includes('application/json')){handle(JSON.parse(await response.text()));}
  else{const reader=response.body.getReader();const decoder=new TextDecoder();let pending='';
    while(true){const {done,value}=await reader.read();if(done)break;pending+=decoder.decode(value,{stream:true});let pos;
      while((pos=pending.search(/\r?\n/))>=0){const line=pending.slice(0,pos).trim();pending=pending.slice(pos).replace(/^\r?\n/,'');
        if(!line.startsWith('data:'))continue;const data=line.slice(5).trim();if(!data||data==='[DONE]')continue;
        let ev;try{ev=JSON.parse(data);}catch{continue;}
        if(ev.error)throw streamError(ev.error.message||JSON.stringify(ev.error));handle(ev);}}}
  const calls=[...toolCalls.entries()].sort((a,b)=>a[0]-b[0]).map(([i,c])=>{let a={},bad=false;try{a=c.args.trim()?JSON.parse(c.args):{};}catch{bad=true;}return {name:c.name,id:c.id||`call_${i}_${Date.now().toString(36)}`,arguments:a,rawArgs:bad?'{}':(c.args.trim()||'{}'),bad};}).filter(c=>c.name);
  return {calls,text,finish};}
function customHistory(prior,budget){
  // Past tool use goes back as real tool_calls/tool messages, not text: text blocks in assistant turns get imitated by the model.
  const textOf=m=>m.parts.filter(p=>p.type==='text').map(p=>p.text).join('');
  const hist=[];
  for(const m of prior){
    if(m.compaction)continue;
    if(m.role==='user'){const t=textOf(m);if(t)hist.push({role:'user',content:t});continue;}
    const msgs=[];let text='',calls=[];
    const flush=()=>{if(!calls.length)return;msgs.push({role:'assistant',content:text||null,tool_calls:calls.map(c=>c.call)});text='';for(const c of calls)msgs.push(c.result);calls=[];};
    for(const p of m.parts){
      if(p.type==='text'&&p.text){if(calls.length)flush();text+=(text?'\n\n':'')+p.text;}
      else if(p.type==='tool'&&(p.status==='completed'||p.status==='failed')){
        let a={};try{a=JSON.parse(p.input||'{}');}catch{}
        if(a.content!==undefined)a.content='[omitted]';if(a.old_str!==undefined)a.old_str='[omitted]';if(a.new_str!==undefined)a.new_str='[omitted]';
        let o=p.output||'';if(o.length>4000)o=o.slice(0,4000)+'\n…[truncated; re-run the tool if needed]';
        const id=p.id||`call_${hist.length}_${calls.length}`;
        calls.push({call:{id,type:'function',function:{name:p.name,arguments:JSON.stringify(a)}},result:{role:'tool',tool_call_id:id,content:o||'(no output)'}});}}
    flush();if(text)msgs.push({role:'assistant',content:text});
    hist.push(...msgs);}
  // Keep the newest turns that fit; cut only at a user message so tool calls never lose their results.
  const size=m=>(typeof m.content==='string'?m.content.length:0)+JSON.stringify(m.tool_calls||'').length;
  let used=0,start=0;for(let i=hist.length-1;i>=0;i--){used+=size(hist[i]);if(used>budget){start=i+1;break;}}
  while(start<hist.length&&hist[start].role!=='user')start++;
  return {messages:hist.slice(start),hasTools:false};}
async function startCustomGeneration(args){
  if(active)throw new Error('A generation is already running.');
  const {requestId,conversationId,prompt,modelId,modelName,thinkingLevel,projectMode}=args;const full=!!projectMode&&args.fullAccess!==false;const web=args.webSearch!==false;
  if(!prompt?.trim()||prompt.length>1000000)throw new Error('Enter a prompt (maximum 1 MB).');
  const {p,model,auth}=resolveCustom(modelId);
  const images=Array.isArray(args.images)?args.images:[];
  if(images.length>4||images.some(u=>typeof u!=='string'||!/^data:image\/[\w.+-]+;base64,/.test(u)||u.length>12e6))throw new Error('Invalid image attachment (max 4 images, 8 MB each).');
  if(images.length&&!model.image)throw new Error('This model is not marked as image-capable. Edit the provider and tick "Image".');
  const names=(Array.isArray(args.imageNames)?args.imageNames:[]).map(n=>String(n).slice(0,80));
  const note=images.length?`\n\n[Attached: ${names.join(', ')}]`:'';
  if(projectMode&&!projectRoot&&!full)throw new Error('Choose a project folder before using coding-agent mode.');
  const conv=getConv(conversationId);
  const controller=new AbortController();active={requestId,controller};
  const priorCount=conv.messages.length;
  conv.messages.push({role:'user',parts:[{type:'text',text:prompt+note}]});
  const msg={role:'assistant',model:modelName||model.name,parts:[]};conv.messages.push(msg);
  if(priorCount===0)conv.title=prompt.trim().replace(/\s+/g,' ').slice(0,60);
  conv.chain=null;setActiveConv(conv.id);saveConv(conv,true);
  const sendTool=part=>send('generation://tool',{requestId,part:{...part}});
  (async()=>{
    let finished=false,lastSig='',repeats=0,nudges=0;
    try{
      const AGENT=[projectMode?agentPromptFor(full):'',(web?webPrompt():''),checkpointFor(conv)].filter(Boolean).join('\n\n');
      const h=customHistory(conv.messages.slice(0,-2),Math.floor(400000));
      const messages=[];const sys=[AGENT,model.image?'You can see images: the user attaches them with the + button and they arrive as image parts in their message. Answer questions about this ability with yes.':''].filter(Boolean).join('\n\n');if(sys)messages.push({role:'system',content:sys});
      messages.push(...h.messages,{role:'user',content:images.length?[{type:'text',text:prompt},...images.map(url=>({type:'image_url',image_url:{url}}))]:prompt});
      const tools=toolsFor(projectMode,full,web).map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.parameters}}));
      const onText=t=>{addText(msg,t);send('generation://chunk',{requestId,text:t});saveConv(conv);};
      const maxTurns=full?40:projectMode?12:20;
      for(let turn=0;turn<maxTurns;turn++){
        let streamed=null;
        for(let attempt=0;;attempt++){
          let produced=false,reasoning='',t0=0,committed=false,thinkStartSent=false;
          const commitThought=()=>{if(committed||!reasoning)return;committed=true;const part={type:'thought',seconds:Math.round((Date.now()-t0)/1000),summary:reasoning.trim().slice(0,6000)};msg.parts.push(part);send('generation://thought',{requestId,part});saveConv(conv);};
          try{
            const body={model:model.id,messages,stream:true};if(tools)body.tools=tools;
            if(model.reasoning&&['low','medium','high'].includes(thinkingLevel))body.reasoning_effort=thinkingLevel;
            const r=await fetch(p.baseUrl+'/chat/completions',{method:'POST',headers:provHeaders(auth,{accept:'text/event-stream'}),body:JSON.stringify(body),signal:controller.signal});
            if(!r.ok){const e=new Error(providerErr(p.name,r.status,await r.text()));e.retryable=RETRY_STATUS.has(r.status);throw e;}
            if(!r.body)throw new Error(`${p.name} returned an empty response stream.`);
            streamed=await readOpenAIStream(r,t=>{commitThought();produced=true;onText(t);},t=>{if(!t0){t0=Date.now();}if(!thinkStartSent){thinkStartSent=true;send('generation://thinking_start',{requestId});}reasoning+=t;send('generation://thought_chunk',{requestId,text:t});});
            commitThought();
            if(!streamed.calls.length&&!streamed.text){const e=new Error(`${p.name} returned an empty response (no text and no tool calls).`);e.retryable=!produced;throw e;}
            break;
          }catch(e){
            if(e.name==='AbortError'||produced||!e.retryable||attempt>=3)throw e;
            send('generation://status',{requestId,text:`${p.name} is busy, retrying (${attempt+1}/3)…`});
            await sleep(Math.min(1500*2**attempt,10000),controller.signal);
          }
        }
        if(!streamed.calls.length&&tools&&nudges<3&&(streamed.finish==='length'||/[:：]\s*$/.test((streamed.text||'').trim()))){nudges++;messages.push({role:'assistant',content:streamed.text||'(cut off)'},{role:'user',content:'Continue. Make the tool call now (use smaller pieces if it is large).'});continue;}
        if(!streamed.calls.length){finished=true;break;}
        if(!tools){finished=true;break;}
        for(const c of streamed.calls){const part=upsertTool(msg,{id:c.id,name:c.name,title:toolTitle(c.name,c.arguments||{}),status:'pending',input:displayInput(c.name,c.arguments||{}),edit:editView(c.name,c.arguments||{})});sendTool(part);}
        messages.push({role:'assistant',content:streamed.text||null,tool_calls:streamed.calls.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:c.rawArgs}}))});
        const READONLY=new Set(['list_files','read_file','search_files','web_search','web_fetch']);
        const sig=streamed.calls.map(c=>c.name+'\u0000'+JSON.stringify(c.arguments||{})).join('\u0001');
        if(sig===lastSig)repeats++;else{lastSig=sig;repeats=1;}
        if(repeats>=5){const note='\n\nStopped: the agent kept repeating the same tool call.';addText(msg,note);send('generation://chunk',{requestId,text:note});finished=true;break;}
        const execCall=async call=>{
          controller.signal.throwIfAborted();
          sendTool(upsertTool(msg,{id:call.id,status:'running'}));
          let lastProgress=0,result;
          const onProgress=t=>{const now=Date.now();if(now-lastProgress<300)return;lastProgress=now;sendTool(upsertTool(msg,{id:call.id,output:scrub(tail(t,6000))}));};
          try{result=call.bad?{error:'Your tool call was cut off or had invalid JSON (output too large). Retry with smaller pieces: use edit_file for changes, or write big files in several parts.'}:await runProjectTool(call.name,call.arguments||{},{full,signal:controller.signal,onProgress});}catch(e){result={error:e.message||String(e)};}
          let out=scrub(formatResult(call.name,result));if(out.length>MAX_STORED_OUTPUT)out=out.slice(0,MAX_STORED_OUTPUT)+'\n…[truncated]';
          const editNow=msg.parts.find(x=>x.id===call.id)?.edit;
          sendTool(upsertTool(msg,{id:call.id,status:result.error?'failed':result.cancelled?'cancelled':'completed',output:out,summary:summarize(call.name,result),...(call.name==='edit_file'&&result.line&&editNow?{edit:{...editNow,startLine:result.line}}:{})}));
          saveConv(conv);
          if(repeats>=3)result={...result,note:`WARNING: this exact call has now been made ${repeats} times in a row with the same arguments. Do not call it again. Use the result you already have and answer the user.`};
          let content=JSON.stringify(result);if(content.length>120000)content=content.slice(0,120000)+'…[truncated]';
          return {role:'tool',tool_call_id:call.id,content};};
        let results;
        if(streamed.calls.every(c=>READONLY.has(c.name)))results=await Promise.all(streamed.calls.map(execCall));
        else{results=[];for(const call of streamed.calls)results.push(await execCall(call));}
        messages.push(...results);}
      if(!finished){const note=`\n\nStopped after ${maxTurns} steps without finishing. Send another message to continue.`;addText(msg,note);send('generation://chunk',{requestId,text:note});}
      saveConv(conv,true);send('generation://done',{requestId});
    }catch(e){
      const aborted=e.name==='AbortError';
      for(const part of msg.parts)if(part.type==='tool'&&(part.status==='pending'||part.status==='running'))sendTool(upsertTool(msg,{id:part.id,status:aborted?'cancelled':'failed'}));
      if(aborted)msg.stopped=true;else msg.error=e.message||String(e);
      conv.chain=null;saveConv(conv,true);
      if(aborted)send('generation://done',{requestId,cancelled:true});else send('generation://error',{requestId,message:msg.error});
    }finally{if(active?.requestId===requestId)active=null;}
  })();
  return true;}
// ---- /compact: read the whole session, write a summary, then reset the session so the summary is all that is left ----
const flattenForSummary=msgs=>{const out=[];for(const m of msgs){let o;
  if(m.role==='tool')o={role:'user',content:`[Tool result]\n${m.content}`};
  else if(m.role==='assistant'&&m.tool_calls?.length)o={role:'assistant',content:[m.content||'',...m.tool_calls.map(c=>`[Called ${c.function.name} ${c.function.arguments}]`)].filter(Boolean).join('\n')};
  else o={role:m.role,content:m.content};
  const last=out[out.length-1];if(last&&last.role===o.role)last.content+='\n\n'+o.content;else out.push(o);}return out;};
async function startCompaction(args){
  if(active)throw new Error('A generation is already running.');
  const {requestId,conversationId,modelId,modelName,maxInputTokens,thinkingLevel,projectMode}=args;const full=!!projectMode&&args.fullAccess!==false;const web=args.webSearch!==false;
  const conv=getConv(conversationId);
  if(!conv.messages.some(m=>!m.compaction))throw new Error('Nothing to compact yet.');
  const isCustom=String(modelId||'').startsWith('custom/');
  let policy=null,custom=null,key=null;
  if(isCustom)custom=resolveCustom(modelId);else{policy=policies.find(p=>p.id===modelId);if(!policy)throw new Error('That model is not in the app model list.');key=readKey();}
  const controller=new AbortController();active={requestId,controller};
  (async()=>{
    let text='',started=false;
    const onText=t=>{started=true;text+=t;send('generation://chunk',{requestId,text:t});};
    const prompt=buildCompactPrompt(!!conv.summary);
    const baseSystem=[projectMode?agentPromptFor(full):'',checkpointFor(conv)].filter(Boolean).join('\n\n');
    try{
      for(let attempt=0;;attempt++){
        try{
          let r;
          if(!isCustom){
            const h=buildHistory(conv.messages,maxInputTokens,false);const steps=h.steps;
            const lastStep=steps[steps.length-1];
            if(lastStep&&lastStep.type==='user_input')lastStep.content.push({type:'text',text:prompt});else steps.push({type:'user_input',content:[{type:'text',text:prompt}]});
            const system=[baseSystem,h.hasTools?HISTORY_NOTE:''].filter(Boolean).join('\n\n');
            const body={model:modelId,input:steps,stream:true};if(system)body.system_instruction=system;
            if(thinkingLevel&&policy.thinkingLevels.includes(thinkingLevel))body.generation_config={thinking_level:thinkingLevel};
            r=await fetch('https://generativelanguage.googleapis.com/v1beta/interactions',{method:'POST',headers:{'x-goog-api-key':key,'content-type':'application/json'},body:JSON.stringify(body),signal:controller.signal});
            if(!r.ok){const e=new Error(googleError(r.status,await r.text()));e.retryable=RETRY_STATUS.has(r.status);throw e;}
            if(!r.body)throw new Error('Gemini returned an empty response stream.');
            const s=await readSSE(r,onText,()=>{});
            if(!s.gotText&&!text.trim()){const e=new Error('Gemini returned an empty response (no text).');e.retryable=true;throw e;}
          }else{
            const {p,model,auth}=custom;
            const h=customHistory(conv.messages,400000);
            const messages=[];if(baseSystem)messages.push({role:'system',content:baseSystem});
            messages.push(...flattenForSummary(h.messages),{role:'user',content:prompt});
            const body={model:model.id,messages,stream:true};
            if(model.reasoning&&['low','medium','high'].includes(thinkingLevel))body.reasoning_effort=thinkingLevel;
            r=await fetch(p.baseUrl+'/chat/completions',{method:'POST',headers:provHeaders(auth,{accept:'text/event-stream'}),body:JSON.stringify(body),signal:controller.signal});
            if(!r.ok){const e=new Error(providerErr(p.name,r.status,await r.text()));e.retryable=RETRY_STATUS.has(r.status);throw e;}
            if(!r.body)throw new Error(`${p.name} returned an empty response stream.`);
            const s=await readOpenAIStream(r,onText,()=>{});
            if(!s.text&&!text.trim()){const e=new Error(`${p.name} returned an empty response (no text).`);e.retryable=true;throw e;}
          }
          break;
        }catch(e){
          if(e.name==='AbortError'||started||!e.retryable||attempt>=3)throw e;
          send('generation://status',{requestId,text:`Model is busy, retrying (${attempt+1}/3)…`});
          await sleep(Math.min(1500*2**attempt,10000),controller.signal);
        }
      }
      const summary=scrub(text).trim();
      if(!summary)throw new Error('The model returned an empty summary, so the session was left as it is.');
      // Only now does the session change: every earlier message is deleted, the summary paragraph is the only thing left on screen,
      // and it is also what the model starts the next turn from (checkpointFor). The chat then simply continues.
      conv.summary=summary;conv.messages=[{role:'assistant',model:modelName||'',compaction:true,parts:[{type:'text',text:summary}]}];conv.chain=null;
      saveConv(conv,true);send('generation://done',{requestId,compacted:true});
    }catch(e){
      // The session is untouched on any failure or stop.
      if(e.name==='AbortError')send('generation://done',{requestId,cancelled:true});
      else send('generation://error',{requestId,message:e.message||String(e),compaction:true});
    }finally{if(active?.requestId===requestId)active=null;}
  })();
  return true;}
ipcMain.on('window:minimize',()=>win?.minimize());ipcMain.on('window:toggle-maximize',()=>{if(win?.isMaximized())win.unmaximize();else win?.maximize()});ipcMain.on('window:close',()=>win?.close());
ipcMain.handle('studio:has_api_key',()=>{try{readKey();return true}catch{return false}});
ipcMain.handle('studio:save_api_key',async(_e,{apiKey})=>{if(!apiKey||apiKey.length<10)throw new Error('Enter a valid Gemini API key.');const r=await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',{headers:{'x-goog-api-key':apiKey}});if(!r.ok)throw new Error(googleError(r.status,await r.text()));saveKey(apiKey);return true;});
ipcMain.handle('studio:remove_api_key',()=>{keyCache=null;try{fs.unlinkSync(keyFile())}catch{}return true});ipcMain.handle('studio:list_free_models',()=>listModels());
ipcMain.handle('studio:choose_project',async()=>{const result=await dialog.showOpenDialog(win,{title:'Choose a coding project folder',properties:['openDirectory','createDirectory']});if(result.canceled||!result.filePaths[0])return null;projectRoot=path.resolve(result.filePaths[0]);return {path:projectRoot,files:walkFiles(projectRoot).length};});
ipcMain.handle('studio:get_project',()=>projectRoot?{path:projectRoot,files:walkFiles(projectRoot).length}:null);
ipcMain.handle('studio:start_generation',(_e,args)=>startGeneration(args));ipcMain.handle('studio:start_compaction',(_e,args)=>startCompaction(args));ipcMain.handle('studio:stop_generation',(_e,{requestId})=>{if(active?.requestId===requestId)active.controller.abort();return true});
const busyGuard=()=>{if(active)throw new Error('Wait for the current response to finish first.');};
ipcMain.handle('studio:get_active_conversation',()=>activeConv());
ipcMain.handle('studio:get_conversation',(_e,{id})=>getConv(id));
ipcMain.handle('studio:list_conversations',()=>listConvs());
ipcMain.handle('studio:new_conversation',()=>{busyGuard();const c=activeConv();return c.messages.length||c.summary?newConv():c;});
ipcMain.handle('studio:open_conversation',(_e,{id})=>{busyGuard();const c=getConv(id);setActiveConv(id);return c;});
ipcMain.handle('studio:delete_conversation',(_e,{id})=>{busyGuard();deleteConv(id);return true;});
ipcMain.handle('studio:list_providers',()=>{const sec=loadSecrets();return loadProviders().map(p=>publicProvider(p,sec));});
ipcMain.handle('studio:save_provider',async(_e,args)=>{
  const {provider,key,headers}=sanitizeProvider(args);
  const prior=loadSecrets()[provider.id]||{key:'',headers:[]};
  const finalKey=key||prior.key||'';
  const finalHeaders=headers.map(h=>({name:h.name,value:h.value||prior.headers.find(x=>x.name===h.name)?.value||''}));
  const auth={key:finalKey,headers:finalHeaders};
  await testProvider(provider,auth);
  const secrets=loadSecrets();
  if(finalKey||finalHeaders.length)secrets[provider.id]=auth;else delete secrets[provider.id];
  writeSecrets(secrets);
  writeProviders([...loadProviders().filter(x=>x.id!==provider.id),provider]);
  return publicProvider(provider,secrets);
});
ipcMain.handle('studio:delete_provider',(_e,{id})=>{
  busyGuard();
  const list=loadProviders();if(!list.some(x=>x.id===id))return true;
  writeProviders(list.filter(x=>x.id!==id));
  const secrets=loadSecrets();if(secrets[id]){delete secrets[id];writeSecrets(secrets);}
  return true;
});
app.on('before-quit',flushConvs);
// Keep the renderer at full speed when another window covers/hides this one (no catch-up flood on return).
for(const f of ['disable-renderer-backgrounding','disable-background-timer-throttling','disable-backgrounding-occluded-windows'])app.commandLine.appendSwitch(f);
app.commandLine.appendSwitch('disable-features','CalculateNativeWinOcclusion');

// ---- Themed "agent finished" popup: a small frameless always-on-top window in the bottom-right corner (like a Windows toast).
// It is created hidden at start-up and only re-filled + shown later, so it appears instantly. It never takes keyboard focus.
let notifyWin=null,notifyReady=false,notifyPending=null,notifyHideTimer=null;
const NOTIFY_W=396,NOTIFY_H=124;
function createNotifyWindow(){
  notifyWin=new BrowserWindow({width:NOTIFY_W,height:NOTIFY_H,show:false,frame:false,transparent:true,resizable:false,movable:false,minimizable:false,maximizable:false,fullscreenable:false,skipTaskbar:true,focusable:false,hasShadow:false,alwaysOnTop:true,icon:path.join(__dirname,'icon.ico'),webPreferences:{backgroundThrottling:false,preload:path.join(__dirname,'notify-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  notifyWin.setAlwaysOnTop(true,'screen-saver');
  notifyWin.setMenuBarVisibility(false);
  notifyWin.webContents.once('did-finish-load',()=>{notifyReady=true;if(notifyPending){const d=notifyPending;notifyPending=null;showNotify(d);}});
  notifyWin.on('closed',()=>{notifyWin=null;notifyReady=false;});
  notifyWin.loadFile(path.join(__dirname,'notify.html'));
}
function showNotify(d){
  if(!notifyWin||notifyWin.isDestroyed()){createNotifyWindow();notifyPending=d;return;}
  if(!notifyReady){notifyPending=d;return;}
  const wa=screen.getPrimaryDisplay().workArea;
  notifyWin.setBounds({x:wa.x+wa.width-NOTIFY_W-6,y:wa.y+wa.height-NOTIFY_H-6,width:NOTIFY_W,height:NOTIFY_H});
  notifyWin.setAlwaysOnTop(true,'screen-saver');
  notifyWin.showInactive();
  notifyWin.webContents.send('notify:data',d);
}
function hideNotify(){if(notifyWin&&!notifyWin.isDestroyed()&&notifyWin.isVisible())notifyWin.hide();}
ipcMain.handle('studio:show_notification',async(_e,a)=>{
  const d={title:String(a?.title||'All done').slice(0,80),body:String(a?.body||'').slice(0,220),chat:String(a?.chat||'').slice(0,80)};
  showNotify(d);return true;
});
ipcMain.on('notify:hide',hideNotify);
ipcMain.on('notify:open',()=>{hideNotify();if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.show();win.focus();}});
function createWindow(){win=new BrowserWindow({frame:false,width:1366,height:768,minWidth:1000,minHeight:640,backgroundColor:'#101114',autoHideMenuBar:true,icon:path.join(__dirname,'icon.ico'),webPreferences:{backgroundThrottling:false,preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});win.webContents.setWindowOpenHandler(({url})=>{if(url.startsWith('https://'))shell.openExternal(url);return {action:'deny'}});if(process.env.VITE_DEV_SERVER_URL)win.loadURL(process.env.VITE_DEV_SERVER_URL);else win.loadFile(path.join(__dirname,'../dist/index.html'));}
if(process.platform==='win32')app.setAppUserModelId('com.studiodesk.desktop');
app.whenReady().then(()=>{createWindow();createNotifyWindow();app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0)createWindow()})});app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit()});
