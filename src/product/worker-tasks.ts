import { randomUUID } from 'node:crypto';import { Database,MongoContext } from '../db/database';import { parse,rules,step,Step,Rule } from './schemas';import { z } from 'zod';import { config } from '../config';import { enroll } from './product.service';
async function eligible(c:MongoContext,contact:any,listId?:string){if(!contact||contact.status!=='subscribed'||contact.archived_at||await c.collection('suppressions').findOne({email:contact.email}))return false;const member=await c.collection('cmda_members').findOne({contact_id:contact.id});if(member&&(!config.CMDA_ENABLED||!member.marketing_allowed||member.deleted||new Date(member.last_synced_at).getTime()<Date.now()-config.CMDA_MAX_SYNC_AGE_HOURS*3600000))return false;if(listId&&(await c.collection('lists').findOne({id:listId}))?.integration==='cmda'&&!member)return false;return true;}
async function matches(c:MongoContext,contact:any,input:Rule){let value:any;if(input.field==='tag'){const links=await c.collection('contact_tags').find({contact_id:contact.id}).toArray(),tags=await c.collection('tags').find({id:{$in:links.map(v=>v.tag_id)}}).toArray(),names=tags.map(t=>t.name);if(input.operator==='equals')return names.includes(input.value);if(input.operator==='not_equals')return !names.includes(input.value);if(input.operator==='contains')return names.some(n=>n.toLowerCase().includes(input.value.toLowerCase()));if(input.operator==='not_contains')return !names.some(n=>n.toLowerCase().includes(input.value.toLowerCase()));return false;}if(input.field.startsWith('fields.'))value=contact.fields?.[input.field.slice(7)];else if(input.field.startsWith('days_since_')){const type=input.field.replace('days_since_',''),messages=await c.collection('messages').find({contact_id:contact.id},{projection:{id:1}}).toArray(),event=await c.collection('email_events').find({message_id:{$in:messages.map(m=>m.id)},type}).sort({created_at:-1}).limit(1).next();value=event?(Date.now()-new Date(event.created_at).getTime())/86400000:1000000;}else value=contact[input.field];const left=String(value??''),right=input.value;if(input.operator==='equals')return left===right;if(input.operator==='not_equals')return left!==right;if(input.operator==='contains')return left.toLowerCase().includes(right.toLowerCase());if(input.operator==='not_contains')return !left.toLowerCase().includes(right.toLowerCase());const castNumber=(value:string)=>{const parsed=Number(value);return value.trim()!==''&&Number.isFinite(parsed)?parsed:null},l=castNumber(left),r=castNumber(right);return l!==null&&r!==null&&(input.operator==='greater_than'?l>r:l<r);}
export async function prepareCampaigns(db:Database){
 for(;;){
  const campaign=await db.collection('campaigns').findOneAndUpdate(
   {status:{$in:['queued','scheduled']},audience_ready:false,$or:[{scheduled_at:null},{scheduled_at:{$lte:new Date()}}]},
   {$set:{audience_ready:'preparing' as any}},
   {sort:{created_at:1},returnDocument:'after'}
  );
  if(!campaign)break;
  try{
   const audienceRules=parse(rules,Array.isArray(campaign.audience_rules)?campaign.audience_rules:[]);
   const listIds=Array.isArray(campaign.list_ids)&&campaign.list_ids.length?campaign.list_ids:campaign.list_id?[campaign.list_id]:[];
   const [lists,links]=await Promise.all([
    listIds.length?db.collection('lists').find({id:{$in:listIds}},{projection:{_id:0,id:1,integration:1}}).toArray():[],
    listIds.length?db.collection('list_members').find({list_id:{$in:listIds}},{projection:{_id:0,list_id:1,contact_id:1}}).toArray():[]
   ]);
   const nonCmdaIds=new Set(lists.filter(l=>l.integration!=='cmda').map(l=>l.id));
   const contactNonCmda=new Set<string>();
   const contactIds=[...new Set(links.map(l=>{if(nonCmdaIds.has(l.list_id))contactNonCmda.add(l.contact_id);return l.contact_id;}))];
   const needTagRules=audienceRules.some(r=>r.field==='tag');
   const [contacts,suppressions,cmdaMembers,tagLinks,ruleTagLinks,ruleTags]=await Promise.all([
    contactIds.length?db.collection('contacts').find({id:{$in:contactIds},archived_at:null,status:'subscribed'}).toArray():[],
    db.collection('suppressions').find({},{projection:{_id:0,email:1}}).toArray(),
    contactIds.length?db.collection('cmda_members').find({contact_id:{$in:contactIds}},{projection:{_id:0,contact_id:1,marketing_allowed:1,deleted:1,last_synced_at:1}}).toArray():[],
    campaign.tag_id?db.collection('contact_tags').find({tag_id:campaign.tag_id},{projection:{_id:0,contact_id:1}}).toArray():Promise.resolve(null),
    (needTagRules&&contactIds.length)?db.collection('contact_tags').find({contact_id:{$in:contactIds}},{projection:{_id:0,contact_id:1,tag_id:1}}).toArray():Promise.resolve([]),
    needTagRules?db.collection('tags').find({},{projection:{_id:0,id:1,name:1}}).toArray():Promise.resolve([])
   ]);
   const allowedByTag=tagLinks?new Set(tagLinks.map(l=>l.contact_id)):null;
   const tagNameById=new Map(ruleTags.map(t=>[t.id,t.name])),tagsByContact=new Map<string,string[]>();
   for(const l of ruleTagLinks){const n=tagNameById.get(l.tag_id);if(n){const arr=tagsByContact.get(l.contact_id)??[];arr.push(n);tagsByContact.set(l.contact_id,arr);}}
   const contactMap=new Map(contacts.map(x=>[x.id,x])),suppressedSet=new Set(suppressions.map(s=>s.email)),cmdaMap=new Map(cmdaMembers.map(m=>[m.contact_id,m])),cutoff=Date.now()-config.CMDA_MAX_SYNC_AGE_HOURS*3600000;
   const seenEmails=new Set<string>(),ops:any[]=[];
   for(const cid of contactIds){
    if(allowedByTag&&!allowedByTag.has(cid))continue;
    const contact=contactMap.get(cid);
    if(!contact||seenEmails.has(contact.email)||contact.status!=='subscribed'||suppressedSet.has(contact.email))continue;
    seenEmails.add(contact.email);
    const member=cmdaMap.get(contact.id);
    if(member&&(!config.CMDA_ENABLED||!member.marketing_allowed||member.deleted||new Date(member.last_synced_at).getTime()<cutoff))continue;
    if(!member&&!contactNonCmda.has(contact.id))continue;
    let okay=true;
    for(const rule of audienceRules){
     if(rule.field==='tag'){
      const names=tagsByContact.get(contact.id)??[],v=rule.value;
      if(rule.operator==='equals')okay=names.includes(v);
      else if(rule.operator==='not_equals')okay=!names.includes(v);
      else if(rule.operator==='contains')okay=names.some(n=>n.toLowerCase().includes(v.toLowerCase()));
      else if(rule.operator==='not_contains')okay=!names.some(n=>n.toLowerCase().includes(v.toLowerCase()));
      else okay=false;
     }else if(!rule.field.startsWith('days_since_')){
      const val=rule.field.startsWith('fields.')?contact.fields?.[rule.field.slice(7)]:contact[rule.field];
      const left=String(val??''),right=rule.value;
      if(rule.operator==='equals')okay=left===right;
      else if(rule.operator==='not_equals')okay=left!==right;
      else if(rule.operator==='contains')okay=left.toLowerCase().includes(right.toLowerCase());
      else if(rule.operator==='not_contains')okay=!left.toLowerCase().includes(right.toLowerCase());
      else{const l=left.trim()!==''&&Number.isFinite(Number(left))?Number(left):null,r=right.trim()!==''&&Number.isFinite(Number(right))?Number(right):null;okay=l!==null&&r!==null&&(rule.operator==='greater_than'?l>r:l<r);}
     }else okay=await matches(db,contact,rule);
     if(!okay)break;
    }
    if(!okay)continue;
    ops.push({updateOne:{filter:{campaign_id:campaign.id,contact_id:contact.id},update:{$setOnInsert:{id:randomUUID(),campaign_id:campaign.id,contact_id:contact.id,source:'campaign',subject:campaign.subject,html:campaign.html,tracking_enabled:campaign.tracking_enabled!==false,track_clicks:campaign.track_clicks!==false,status:'queued',delivery_generation:0,created_at:new Date()}},upsert:true}});
   }
   for(let i=0;i<ops.length;i+=500)await db.collection('messages').bulkWrite(ops.slice(i,i+500),{ordered:false});
   const latest=await db.collection('campaigns').findOne({id:campaign.id},{projection:{status:1}});
   const nextStatus=latest?.status==='scheduled'?'queued':latest?.status??'queued';
   await db.collection('campaigns').updateOne({id:campaign.id},{$set:{status:nextStatus,audience_ready:true}});
  }catch(err){
   await db.collection('campaigns').updateOne({id:campaign.id},{$set:{audience_ready:false}});
   throw err;
  }
 }
}
export async function advanceAutomations(db:Database){const due=await db.collection('automation_enrollments').find({status:'active',due_at:{$lte:new Date()}}).sort({due_at:1}).limit(100).toArray();for(const entry of due){try{await db.transaction(async c=>{const enrollment=await c.collection('automation_enrollments').findOne({id:entry.id,status:'active',due_at:{$lte:new Date()}}),automation=enrollment&&await c.collection('automations').findOne({id:enrollment.automation_id,status:'active'});if(!enrollment||!automation)return;const contact=await c.collection('contacts').findOne({id:enrollment.contact_id});if(enrollment.waiting_message_id){const pending=await c.collection('messages').findOne({id:enrollment.waiting_message_id});if(!pending)throw new Error('Workflow delivery record is missing');if(['queued','sending'].includes(pending.status)){await c.collection('automation_enrollments').updateOne({id:entry.id},{$set:{due_at:new Date(Date.now()+10000)}});return;}if(['failed','unknown'].includes(pending.status))throw new Error(`Email ${pending.status}: reconcile delivery before retrying this enrollment`);if(pending.status==='suppressed'||!await eligible(c,contact)){await c.collection('automation_enrollments').updateOne({id:entry.id},{$set:{status:'completed'}});return;}await c.collection('automation_enrollments').updateOne({id:entry.id},{$set:{step:enrollment.step+1,waiting_message_id:null,due_at:new Date()}});return;}if(enrollment.executions>=1000)throw new Error('Workflow stopped after 1,000 executed steps');const steps=parse(z.array(step),enrollment.steps),current:Step|undefined=steps[enrollment.step];if(!await eligible(c,contact)||!current||current.type==='end'){await c.collection('automation_enrollments').updateOne({id:entry.id},{$set:{status:'completed'}});return;}let next=enrollment.step+1,minutes=0;if(current.type==='email'){const template=await c.collection('templates').findOne({id:current.templateId});if(!template)throw new Error('Email template was removed');if(!/{{\s*unsubscribe_url\s*}}/.test(template.html))throw new Error('Automation template needs an unsubscribe link');const sourceKey=`automation:${entry.id}:${current.id}:${enrollment.executions}`,message=await c.collection('messages').findOneAndUpdate({source_key:sourceKey},{$setOnInsert:{id:randomUUID(),contact_id:contact!.id,source:'automation',source_key:sourceKey,subject:template.subject,html:template.html,automation_id:enrollment.automation_id,tracking_enabled:true,track_clicks:true,status:'queued',delivery_generation:0,created_at:new Date()}},{upsert:true,returnDocument:'after'});await c.collection('automation_enrollments').updateOne({id:entry.id},{$set:{waiting_message_id:message!.id,due_at:new Date(Date.now()+10000)},$inc:{executions:1}});return;}if(current.type==='delay')minutes=current.minutes??1;else if(current.type==='score')await c.collection('contacts').updateOne({id:contact!.id},{$set:{score:Math.max(-100000,Math.min(100000,Number(contact!.score??0)+(current.points??0)))}});else if(current.type==='tag'){if(!await c.collection('tags').findOne({id:current.tagId}))throw new Error('Workflow tag was removed');const result=await c.collection('contact_tags').updateOne({contact_id:contact!.id,tag_id:current.tagId},{$setOnInsert:{id:`${contact!.id}:${current.tagId}`,contact_id:contact!.id,tag_id:current.tagId}},{upsert:true});if(result.upsertedCount)await enroll(c,contact!.id,'tag_added',current.tagId!);}else if(current.type==='condition'&&current.rule){const target=(await matches(c,contact,current.rule))?current.yes:current.no;if(target){const index=steps.findIndex(s=>s.id===target);if(index<0)throw new Error('Branch target missing');next=index;}}await c.collection('automation_enrollments').updateOne({id:entry.id},{$set:{step:next,due_at:new Date(Date.now()+minutes*60000),status:next>=steps.length?'completed':'active'},$inc:{executions:1}});});}catch(error){await db.collection('automation_enrollments').updateOne({id:entry.id},{$set:{status:'failed',error:error instanceof Error?error.message:'Workflow failed'}});}}}
