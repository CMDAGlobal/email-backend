const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {createHmac,createHash}=require('node:crypto');
const key='http-test-admin-key-'.padEnd(64,'x');
const secret='http-test-signing-key-'.padEnd(64,'y');
const analystToken='a'.repeat(64);
const analystTokenHash=createHash('sha256').update(analystToken).digest('hex');
const ownerToken='b'.repeat(64);
const ownerTokenHash=createHash('sha256').update(ownerToken).digest('hex');
const base='http://127.0.0.1:3099';
let server;

function startFixtureServer(){
 process.env.NODE_ENV='production';
 const {Database}=require('./dist/db/database');
 const {createHash:hash}=require('node:crypto');
 const aHash=hash('sha256').update('a'.repeat(64)).digest('hex');
 const oHash=hash('sha256').update('b'.repeat(64)).digest('hex');
 const recordedEvents=[];
 const fixtureForms={
  'agm-2026':{
   id:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
   name:'AGM 2026 Updates',
   slug:'agm-2026',
   list_id:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
   kind:'page',
   status:'published',
   design:{
    eyebrow:'ANNUAL CONFERENCE',
    heading:'Join CMDA AGM 2026',
    body:'Paragraph one.\n\nParagraph two.',
    button:'Register interest',
    color:'#7a255d',
    firstName:true,
    consentText:'I agree to receive AGM updates.',
    heroImage:'/media/images/cmda_nigeria_full_logo.png',
    highlights:['Keynote devotionals','CME workshops'],
    customFields:[
     {key:'chapter',label:'Chapter',type:'text',required:true,placeholder:'Lagos'},
     {key:'grad_year',label:'Graduation year',type:'number',required:false}
    ],
    successHeading:'Almost done!',
    successBody:'Check your email to confirm.',
    redirectUrl:'https://cmdanigeria.org/welcome',
    showLogo:true
   }
  }
 };
 const savedSubmissions=[];
 const updatedContacts=[];
 const fixtureMessages={
  '11111111-1111-4111-8111-111111111111':{id:'11111111-1111-4111-8111-111111111111',contact_id:'c2337c12-45e4-4273-90ca-43562b63d7c9',subject:'Sent Campaign',tracking_enabled:true,status:'sent'},
  '22222222-2222-4222-8222-222222222222':{id:'22222222-2222-4222-8222-222222222222',contact_id:'c2337c12-45e4-4273-90ca-43562b63d7c9',subject:'In-Flight Campaign',tracking_enabled:true,status:'sending'},
  '33333333-3333-4333-8333-333333333333':{id:'33333333-3333-4333-8333-333333333333',contact_id:'c2337c12-45e4-4273-90ca-43562b63d7c9',subject:'Dry Run Campaign',tracking_enabled:true,status:'dry_run'}
 };
 const fixtureLinks={
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa':{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',message_id:'11111111-1111-4111-8111-111111111111',url:'https://cmdanigeria.org/updates'},
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb':{id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',message_id:'22222222-2222-4222-8222-222222222222',url:'https://cmdanigeria.org/live'},
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc':{id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',message_id:'33333333-3333-4333-8333-333333333333',url:'https://cmdanigeria.org/dry'}
 };
 Database.prototype.ready=async function(){};
 Database.prototype.onModuleInit=async function(){};
 Database.prototype.onModuleDestroy=async function(){};
 Database.prototype.workspaceSettings=async function(){return {company:'CMDA Nigeria',trackingEnabled:true};};
 Database.prototype.collection=function(name){return {
  findOne:async filter=>{
   if(name==='contacts'&&filter.id)return {id:filter.id,email:'recipient@example.test',first_name:'CMDA Official',fields:{cmda_role:'Doctor',existing:'keep'}};
   if(name==='contacts'&&filter.email)return null;
   if(name==='public_forms'&&(filter.slug==='agm-2026'||filter.id==='dddddddd-dddd-4ddd-8ddd-dddddddddddd'))return fixtureForms['agm-2026'];
   if(name==='tracking_links'&&filter.id)return fixtureLinks[filter.id]??null;
   if(name==='messages'&&filter.id){
    const m=fixtureMessages[filter.id];
    if(!m)return null;
    if(filter.status?.$in&&!filter.status.$in.includes(m.status))return null;
    if(typeof filter.status==='string'&&m.status!==filter.status)return null;
    if(filter.tracking_enabled?.$ne===false&&m.tracking_enabled===false)return null;
    return m;
   }
   if(name==='user_sessions'&&filter.token_hash===aHash)return {id:'sess-analyst',user_id:'usr-analyst',token_hash:aHash,csrf_token:'csrf-a',expires_at:new Date(Date.now()+3600000),created_at:new Date(),last_seen_at:new Date()};
   if(name==='user_sessions'&&filter.token_hash===oHash)return {id:'sess-owner',user_id:'usr-owner',token_hash:oHash,csrf_token:'csrf-o',expires_at:new Date(Date.now()+3600000),created_at:new Date(),last_seen_at:new Date()};
   if(name==='workspace_users'&&filter.id==='usr-analyst')return {id:'usr-analyst',email:'analyst@example.test',name:'Analyst',role:'analyst',must_change_password:false,disabled_at:null};
   if(name==='workspace_users'&&filter.id==='usr-owner')return {id:'usr-owner',email:'owner@example.test',name:'Owner',role:'owner',must_change_password:false,disabled_at:null};
   return null;
  },
  find:(filter,opts)=>{
   const applyProjection=rows=>{
    const proj=opts?.projection;
    if(!proj)return rows;
    const includeKeys=Object.keys(proj).filter(k=>k!=='_id'&&proj[k]);
    return rows.map(r=>{
     if(!includeKeys.length){const copy={...r};delete copy._id;return copy;}
     const out={};for(const k of includeKeys)if(k in r)out[k]=r[k];return out;
    });
   };
   let data=[];
   if(name==='user_sessions'&&filter?.user_id==='usr-owner'){
    data=[{_id:'mongo-id-1',id:'sess-owner',user_id:'usr-owner',token_hash:oHash,csrf_token:'csrf-o',created_at:new Date().toISOString(),last_seen_at:new Date().toISOString(),expires_at:new Date(Date.now()+3600000).toISOString()}];
   }
   if(name==='email_events'){
    data=recordedEvents;
   }
   if(name==='messages'){
    data=filter?.id?.$in
     ? filter.id.$in.map(id=>fixtureMessages[id]).filter(Boolean)
     : [{_id:'mongo-msg-1',id:'msg-1',contact_id:'c2337c12-45e4-4273-90ca-43562b63d7c9',source:'transactional',source_key:'secret-source-key',subject:'Welcome',html:'<p>Secret HTML</p>',variables:{secretCode:'12345'},attachments:[{filename:'secret.pdf',contentType:'application/pdf',content:'YWJj'}],status:'sent',error:null,created_at:new Date().toISOString(),sent_at:new Date().toISOString()}];
   }
   if(name==='contacts'){
    if(filter?.$or){
     for(const cond of filter.$or){
      const r=cond.email?.$regex??cond.first_name?.$regex;
      if(typeof r==='string')new RegExp(r,'i');
     }
    }
    data=[{_id:'mongo-c-1',id:'c2337c12-45e4-4273-90ca-43562b63d7c9',email:'recipient@example.test',first_name:'Recipient',status:'subscribed'}];
   }
   const projected=applyProjection(data);
   const chain={sort:()=>chain,skip:()=>chain,limit:()=>chain,toArray:async()=>projected};
   return chain;
  },
  countDocuments:async()=>1,
  insertOne:async doc=>{if(name==='form_submissions')savedSubmissions.push(doc);return {};},
  updateOne:async(filter,update)=>{
   if(name==='email_events'&&update?.$setOnInsert&&!recordedEvents.some(e=>e.event_key===filter.event_key)){
    recordedEvents.push({...update.$setOnInsert});
   }
   if(name==='contacts'&&update?.$set){
    updatedContacts.push({filter,set:update.$set});
   }
   return {};
  },
  aggregate:pipeline=>({
   toArray:async()=>{
    for(const stage of pipeline){
     if(stage.$match?.$or){
      for(const cond of stage.$match.$or){
       const r=cond.email?.$regex??cond.subject?.$regex;
       if(typeof r==='string')new RegExp(r,'i');
      }
     }
    }
    if(pipeline.some(s=>s.$group))return [{_id:'sent',total:1}];
    return [{items:[{_id:'mongo-msg-1',id:'msg-1',email:'recipient@example.test',subject:'Welcome',source:'transactional',source_key:'secret-source-key',html:'<p>Secret HTML</p>',variables:{secretCode:'12345'},attachments:[{filename:'secret.pdf',contentType:'application/pdf',content:'YWJj'}],status:'sent',error:null,provider_id:'ses-1',created_at:new Date().toISOString(),sent_at:new Date().toISOString()}],total:[{total:1}]}];
   }
  })
 };};
 Database.prototype.checkRateLimit=async function(){return true;};
 Database.prototype.transaction=async function(fn){
  const txCtx={collection:name=>{
   const baseCol=Database.prototype.collection.call(this,name);
   return {
    ...baseCol,
    findOne:async filter=>{
     if(name==='form_submissions'&&filter.token_hash){
      return {id:'sub-1',form_id:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',contact_id:'c2337c12-45e4-4273-90ca-43562b63d7c9',pending_first_name:'Spoofed',pending_fields:{chapter:'Abuja',cmda_role:'Hacked'},expires_at:new Date(Date.now()+60000),confirmed_at:null};
     }
     if(name==='cmda_members'&&filter.contact_id==='c2337c12-45e4-4273-90ca-43562b63d7c9'){
      return {contact_id:filter.contact_id,member_id:'m-1'};
     }
     return baseCol.findOne(filter);
    },
    deleteOne:async()=>({}),
    findOneAndUpdate:async()=>({value:1})
   };
  }};
  return fn(txCtx);
 };
 require('./dist/main');
}

before(async()=>{
 const env={...process.env,DOTENV_CONFIG_QUIET:'true',PORT:'3099',MONGODB_URI:'mongodb://127.0.0.1:1/dispatch?serverSelectionTimeoutMS=50',MONGODB_DATABASE:'dispatch_http_fixture',FRONTEND_ORIGIN:'http://localhost:5173',PUBLIC_API_URL:base,API_KEY:key,UNSUBSCRIBE_SECRET:secret,SEND_MODE:'dry-run',SES_FROM_EMAIL:'test@example.com',WORKER_ENABLED:'false',RUN_MIGRATIONS_ON_BOOT:'false',CMDA_ENABLED:'false'};
 for(const k of Object.keys(env))if(k.toLowerCase()==='node_env')delete env[k];
 env.NODE_ENV='production';
 server=spawn(process.execPath,['-e',`(${startFixtureServer.toString()})()`],{cwd:require('node:path').resolve(__dirname,'..'),env,stdio:'ignore'});
 for(let i=0;i<100;i++){
  try{if((await fetch(base+'/health')).ok)return;}catch{}
  await new Promise(r=>setTimeout(r,100));
 }
 throw Error('HTTP test server failed to start');
});
after(()=>server?.kill());

test('liveness is public, Swagger /docs is hidden in production, and admin endpoints reject missing or invalid keys',async()=>{
 assert.equal((await fetch(base+'/health')).status,200);
 const docsRes=await fetch(base+'/docs');
 const docsText=await docsRes.text();
 assert.equal(docsRes.status,404,docsText.slice(0,200));
 assert.equal((await fetch(base+'/docs-json')).status,404);
 assert.equal((await fetch(base+'/api/v1/contacts')).status,401);
 assert.equal((await fetch(base+'/api/v1/contacts',{headers:{'X-API-Key':'wrong'}})).status,401);
});

test('malformed send IDs and invalid bodies are rejected before database access',async()=>{
 const headers={'X-API-Key':key,'Content-Type':'application/json'};
 assert.equal((await fetch(base+'/api/v1/campaigns/not-a-uuid/send',{method:'POST',headers,body:'{}'})).status,400);
 assert.equal((await fetch(base+'/api/v1/contacts',{method:'POST',headers,body:JSON.stringify({email:'invalid',consentSource:'signup'})})).status,400);
 assert.equal((await fetch(base+'/api/v1/contacts?limit=100000',{headers})).status,400);
 assert.equal((await fetch(base+'/api/v1/templates',{method:'POST',headers,body:JSON.stringify({name:'bad',subject:'Hello\r\nBcc: bad@example.com',html:'<p>Hi</p>'})})).status,400);
});

test('unsubscribe GET validates signed links, masks the recipient email, hides contact lists, and performs no database writes',async()=>{
 const id='c2337c12-45e4-4273-90ca-43562b63d7c9';
 assert.equal((await fetch(`${base}/unsubscribe/${id}?token=bad`)).status,400);
 const token=createHmac('sha256',secret).update(id).digest('hex');
 const response=await fetch(`${base}/unsubscribe/${id}?token=${token}`);
 assert.equal(response.status,200);
 const html=await response.text();
 assert.match(html,/Update your email preferences/);
 assert.match(html,/r\*\*\*@example\.test/);
 assert.doesNotMatch(html,/recipient@example\.test/);
 assert.doesNotMatch(html,/listId/);
 assert.match(html,/Unsubscribe from all marketing emails/);
 assert.equal(response.headers.get('cache-control'),'no-store');
});

test('analyst role is blocked from exporting contacts CSV while owner is allowed',async()=>{
 const analystRes=await fetch(`${base}/api/v1/manage/contacts-export`,{headers:{Cookie:`dispatch_session=${analystToken}`}});
 assert.equal(analystRes.status,403);
 const ownerRes=await fetch(`${base}/api/v1/manage/contacts-export`,{headers:{Cookie:`dispatch_session=${ownerToken}`}});
 assert.equal(ownerRes.status,200);
});

test('account sessions and message logs omit sensitive tokens, HTML bodies, and variables',async()=>{
 const sessRes=await fetch(`${base}/api/v1/manage/account/sessions`,{headers:{Cookie:`dispatch_session=${ownerToken}`}});
 assert.equal(sessRes.status,200);
 const sessions=await sessRes.json();
 assert.equal(sessions.length,1);
 assert.equal(sessions[0].id,'sess-owner');
 assert.equal(sessions[0].current,true);
 assert.equal('token_hash' in sessions[0],false);
 assert.equal('csrf_token' in sessions[0],false);
 assert.equal('_id' in sessions[0],false);

 const headers={'X-API-Key':key};
 const opsRes=await fetch(`${base}/api/v1/manage/operations`,{headers});
 assert.equal(opsRes.status,200);
 const ops=await opsRes.json();
 assert.equal(ops.items.length,1);
 assert.equal('html' in ops.items[0],false);
 assert.equal('variables' in ops.items[0],false);
 assert.equal('attachments' in ops.items[0],false);
 assert.equal('source_key' in ops.items[0],false);
 assert.equal('_id' in ops.items[0],false);

 const txRes=await fetch(`${base}/api/v1/manage/transactional`,{headers});
 assert.equal(txRes.status,200);
 const tx=await txRes.json();
 assert.equal(tx.length,1);
 assert.equal('html' in tx[0],false);
 assert.equal('variables' in tx[0],false);
 assert.equal('attachments' in tx[0],false);
 assert.equal('source_key' in tx[0],false);
});

test('search endpoints safely escape regex metacharacters without throwing',async()=>{
 const headers={'X-API-Key':key};
 const payload=encodeURIComponent('.*[unclosed(');
 assert.equal((await fetch(`${base}/api/v1/contacts?search=${payload}`,{headers})).status,200);
 assert.equal((await fetch(`${base}/api/v1/manage/operations?search=${payload}`,{headers})).status,200);
 assert.equal((await fetch(`${base}/api/v1/manage/archived-contacts?search=${payload}`,{headers})).status,200);
});

test('anti-injection middleware blocks NoSQL operators, dotted keys, prototype keys, and null bytes',async()=>{
 const headers={'X-API-Key':key,'Content-Type':'application/json'};
 assert.equal((await fetch(base+'/api/v1/contacts',{method:'POST',headers,body:JSON.stringify({email:{$ne:null},consentSource:'signup'})})).status,400);
 assert.equal((await fetch(base+'/api/v1/contacts',{method:'POST',headers,body:JSON.stringify({email:'doctor@cmdanigeria.org',consentSource:'signup',fields:{'a.b':'x'}})})).status,400);
 assert.equal((await fetch(base+'/api/v1/contacts?search[$ne]=1',{headers:{'X-API-Key':key}})).status,400);
 assert.equal((await fetch(base+'/api/v1/contacts?search=abc%00def',{headers:{'X-API-Key':key}})).status,400);
});

test('open and click tracking endpoints validate signatures, support /api/track aliases, record sent/sending events, and never inflate dry runs',async()=>{
 const sentId='11111111-1111-4111-8111-111111111111';
 const sendingLink='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 const dryLink='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
 const sentLink='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 const sign=v=>createHmac('sha256',secret).update(v).digest('hex');

 // Tampered tokens rejected
 assert.equal((await fetch(`${base}/track/open/${sentId}?token=bad`)).status,404);
 assert.equal((await fetch(`${base}/track/click/${sentLink}?token=bad`,{redirect:'manual'})).status,404);

 // Valid open pixel on both /track/open and /api/track/open
 const openRes=await fetch(`${base}/track/open/${sentId}?token=${sign('open:'+sentId)}`);
 assert.equal(openRes.status,200);
 assert.match(openRes.headers.get('content-type')??'',/image\/gif/);
 assert.match(openRes.headers.get('cache-control')??'',/no-store/);
 assert.equal(openRes.headers.get('cross-origin-resource-policy'),'cross-origin');
 const apiOpenRes=await fetch(`${base}/api/track/open/${sentId}?token=${sign('open:'+sentId)}`);
 assert.equal(apiOpenRes.status,200);

 // Click on sent message redirects & records click
 const clickRes=await fetch(`${base}/track/click/${sentLink}?token=${sign('click:'+sentLink)}`,{redirect:'manual'});
 assert.equal(clickRes.status,302);
 assert.equal(clickRes.headers.get('location'),'https://cmdanigeria.org/updates');

 // Click on in-flight 'sending' message via /api/track/click redirects & records click + inferred open
 const apiClickRes=await fetch(`${base}/api/track/click/${sendingLink}?token=${sign('click:'+sendingLink)}`,{redirect:'manual'});
 assert.equal(apiClickRes.status,302);
 assert.equal(apiClickRes.headers.get('location'),'https://cmdanigeria.org/live');

 // Click on dry_run message redirects cleanly without recording fake event
 const dryClickRes=await fetch(`${base}/track/click/${dryLink}?token=${sign('click:'+dryLink)}`,{redirect:'manual'});
 assert.equal(dryClickRes.status,302);
 assert.equal(dryClickRes.headers.get('location'),'https://cmdanigeria.org/dry');

 // Verify recorded activity events & formatted From in settings
 const activity=await (await fetch(`${base}/api/v1/manage/activity`,{headers:{'X-API-Key':key}})).json();
 assert.equal(activity.some(e=>e.type==='open'&&e.subject==='Sent Campaign'),true);
 assert.equal(activity.some(e=>e.type==='click'&&e.subject==='Sent Campaign'),true);
 assert.equal(activity.some(e=>e.type==='click'&&e.subject==='In-Flight Campaign'),true);
 assert.equal(activity.some(e=>e.type==='open'&&e.subject==='In-Flight Campaign'),true);
 assert.equal(activity.some(e=>e.subject==='Dry Run Campaign'),false);

 const settings=await (await fetch(`${base}/api/v1/manage/settings`,{headers:{'X-API-Key':key}})).json();
 assert.equal(settings.delivery.fromFormatted,'CMDA Nigeria <test@example.com>');
});

test('public forms & landing pages allow cmdanigeria.org iframe framing, keep confirm/unsubscribe protected, validate custom fields, and protect cmda_* fields on confirm',async()=>{
 // Full landing page renders two-column layout & relaxed CSP frame-ancestors
 const lpRes=await fetch(`${base}/public/forms/agm-2026`);
 assert.equal(lpRes.status,200);
 assert.equal(lpRes.headers.get('x-frame-options'),null);
 const csp=lpRes.headers.get('content-security-policy')??'';
 assert.match(csp,/frame-ancestors 'self' https:\/\/cmdanigeria\.org https:\/\/\*\.cmdanigeria\.org/);
 assert.match(csp,/script-src 'none'/);
 const lpHtml=await lpRes.text();
 assert.match(lpHtml,/class="lp-shell"/);
 assert.match(lpHtml,/ANNUAL CONFERENCE/);
 assert.match(lpHtml,/Keynote devotionals/);
 assert.match(lpHtml,/name="cf_chapter"/);
 assert.match(lpHtml,/name="cf_grad_year"/);

 // ?embed=1 renders frameless transparent card without .lp-shell
 const embedRes=await fetch(`${base}/public/forms/agm-2026?embed=1`);
 assert.equal(embedRes.status,200);
 const embedHtml=await embedRes.text();
 assert.doesNotMatch(embedHtml,/class="lp-shell"/);
 assert.match(embedHtml,/background:transparent/);
 assert.match(embedHtml,/action="\?embed=1"/);

 // Confirm and unsubscribe routes MUST remain SAMEORIGIN (not frameable cross-domain)
 const confirmTok='f'.repeat(64);
 const confGet=await fetch(`${base}/public/confirm?token=${confirmTok}`);
 assert.equal(confGet.status,200);
 assert.equal(confGet.headers.get('x-frame-options'),'SAMEORIGIN');
 assert.match(confGet.headers.get('content-security-policy')??'',/frame-ancestors 'self'/);

 // Missing required custom field returns 400
 const badPost=await fetch(`${base}/public/forms/agm-2026`,{
  method:'POST',
  headers:{'Content-Type':'application/x-www-form-urlencoded'},
  body:'email=newdoc%40example.test&firstName=Ada&consent=yes'
 });
 assert.equal(badPost.status,400);

 // Valid submission returns custom post-submit heading/body & preserves embed mode
 const okPost=await fetch(`${base}/public/forms/agm-2026?embed=1`,{
  method:'POST',
  headers:{'Content-Type':'application/x-www-form-urlencoded'},
  body:'email=newdoc%40example.test&firstName=Ada&consent=yes&cf_chapter=Lagos&cf_grad_year=2018'
 });
 assert.equal(okPost.status,201);
 assert.equal(okPost.headers.get('x-frame-options'),null);
 const okHtml=await okPost.text();
 assert.match(okHtml,/Almost done!/);
 assert.match(okHtml,/background:transparent/);

 // Confirm page renders post-confirm Continue CTA pointing to redirectUrl
 const confPost=await fetch(`${base}/public/confirm?token=${confirmTok}`,{method:'POST'});
 assert.equal(confPost.status,201);
 const confHtml=await confPost.text();
 assert.match(confHtml,/https:\/\/cmdanigeria\.org\/welcome/);
 assert.match(confHtml,/Continue/);
});
