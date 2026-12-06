import { BadRequestException,ConflictException,Inject,Injectable,NotFoundException } from '@nestjs/common';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { CreateEmailIdentityCommand,GetEmailIdentityCommand,SESv2Client } from '@aws-sdk/client-sesv2';
import { z } from 'zod';
import { Database,MongoContext } from '../db/database';
import { config } from '../config';
import { contactInput,campaignInput,templateInput,automationInput,formInput,settingsInput,transactionalInput,parse,Rule } from './schemas';
import { csvCell,readCsv } from './csv';
import { importBody,inspectImport } from './import-mapping';
import { cmdaFeedback } from '../integrations/cmda/feedback';
import { formatFromAddress,resolveSenderName } from '../mail/mime';

const clean=(doc:any)=>{if(!doc)return doc;const {_id,...value}=doc;return value;};
const now=()=>new Date();
const escapeRegex=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const scalarCandidates=(val:string)=>{if(val==='')return ['',null];const out:unknown[]=[val];if(val==='true')out.push(true);else if(val==='false')out.push(false);const n=Number(val);if(val.trim()!==''&&Number.isFinite(n))out.push(n);return out;};

async function eligible(c:MongoContext,contact:any,listId?:string|null){
 if(!contact||contact.status!=='subscribed'||contact.archived_at||await c.collection('suppressions').findOne({email:contact.email}))return false;
 const cmda=await c.collection('cmda_members').findOne({contact_id:contact.id});
 if(cmda&&(!config.CMDA_ENABLED||!cmda.marketing_allowed||cmda.deleted||new Date(cmda.last_synced_at).getTime()<Date.now()-config.CMDA_MAX_SYNC_AGE_HOURS*3600000))return false;
 if(listId){const list=await c.collection('lists').findOne({id:listId});if(list?.integration==='cmda'&&!cmda)return false;}
 return true;
}

export async function enroll(c:MongoContext,contactId:string,type:string,triggerId:string|null){
 const contact=await c.collection('contacts').findOne({id:contactId});if(!await eligible(c,contact,type==='list_join'?triggerId:null))return;
 const automations=await c.collection('automations').find({status:'active',trigger_type:type,trigger_id:triggerId}).toArray();
 for(const automation of automations)await c.collection('automation_enrollments').updateOne({automation_id:automation.id,contact_id:contactId},{$setOnInsert:{id:randomUUID(),automation_id:automation.id,contact_id:contactId,steps:automation.steps,step:0,status:'active',due_at:now(),error:null,executions:0,waiting_message_id:null,created_at:now()}},{upsert:true});
}

@Injectable()
export class ProductService {
 private cache=new Map<string,{data:any;expires:number}>();
 private inflight=new Map<string,Promise<any>>();
 constructor(@Inject(Database) readonly db:Database){}
 private async cached<T>(key:string,ttlMs:number,fn:()=>Promise<T>):Promise<T>{
  const hit=this.cache.get(key);
  if(hit&&hit.expires>Date.now())return hit.data as T;
  const pending=this.inflight.get(key);
  if(pending)return pending as Promise<T>;
  const promise=fn().then(data=>{this.cache.set(key,{data,expires:Date.now()+ttlMs});this.inflight.delete(key);return data;},err=>{this.inflight.delete(key);throw err;});
  this.inflight.set(key,promise);
  return promise;
 }
 private invalidateCache(){this.cache.clear();}
 private async required(name:string,id:string){const row=await this.db.collection(name).findOne({id});if(!row)throw new NotFoundException('Record not found');return clean(row);}
 private async ineligibleSummary(){
  const cutoff=new Date(Date.now()-config.CMDA_MAX_SYNC_AGE_HOURS*3600000);
  const [suppressions,unsubOrArchived,badCmda]=await Promise.all([
   this.db.collection('suppressions').find({},{projection:{_id:0,email:1}}).toArray(),
   this.db.collection('contacts').find({$or:[{archived_at:{$ne:null}},{status:{$ne:'subscribed'}}]},{projection:{_id:0,id:1,archived_at:1}}).toArray(),
   config.CMDA_ENABLED
    ?this.db.collection('cmda_members').find({$or:[{marketing_allowed:false},{deleted:true},{last_synced_at:{$lt:cutoff}}]},{projection:{_id:0,contact_id:1}}).toArray()
    :this.db.collection('cmda_members').find({},{projection:{_id:0,contact_id:1}}).toArray()
  ]);
  const supEmails=suppressions.map(s=>s.email);
  const supContacts=supEmails.length?await this.db.collection('contacts').find({email:{$in:supEmails}},{projection:{_id:0,id:1}}).toArray():[];
  const archivedSet=new Set<string>();
  const ineligSet=new Set<string>();
  for(const c of unsubOrArchived){if(c.archived_at!==null&&c.archived_at!==undefined)archivedSet.add(c.id);ineligSet.add(c.id);}
  for(const c of supContacts)ineligSet.add(c.id);
  for(const m of badCmda)ineligSet.add(m.contact_id);
  return {archivedSet,ineligSet};
 }
 private matchRuleValue(tags:string[],value:unknown,rule:Rule){
  if(rule.field==='tag'){
   if(rule.operator==='equals')return tags.includes(rule.value);
   if(rule.operator==='not_equals')return !tags.includes(rule.value);
   if(rule.operator==='contains')return tags.some(t=>t.toLowerCase().includes(rule.value.toLowerCase()));
   if(rule.operator==='not_contains')return !tags.some(t=>t.toLowerCase().includes(rule.value.toLowerCase()));
   return false;
  }
  const left=String(value??''),right=rule.value;
  if(rule.operator==='equals')return left===right;
  if(rule.operator==='not_equals')return left!==right;
  if(rule.operator==='contains')return left.toLowerCase().includes(right.toLowerCase());
  if(rule.operator==='not_contains')return !left.toLowerCase().includes(right.toLowerCase());
  const cast=(s:string)=>{const n=Number(s);return s.trim()!==''&&Number.isFinite(n)?n:null;},l=cast(left),r=cast(right);
  return l!==null&&r!==null&&(rule.operator==='greater_than'?l>r:l<r);
 }
 private async matches(contact:any,rules:Rule[],c:MongoContext=this.db){
  const tags=rules.some(r=>r.field==='tag')?await c.collection('contact_tags').find({contact_id:contact.id}).toArray():[];
  const tagDocs=tags.length?await c.collection('tags').find({id:{$in:tags.map(t=>t.tag_id)}}).toArray():[];
  const tagNames=tagDocs.map(t=>t.name);
  for(const rule of rules){
   let value:any;
   if(rule.field==='tag')value=tagNames;
   else if(rule.field.startsWith('fields.'))value=contact.fields?.[rule.field.slice(7)];
   else if(rule.field.startsWith('days_since_')){
    const type=rule.field.replace('days_since_','');const messages=await c.collection('messages').find({contact_id:contact.id},{projection:{id:1}}).toArray();
    const event=await c.collection('email_events').find({message_id:{$in:messages.map(m=>m.id)},type}).sort({created_at:-1}).limit(1).next();
    value=event?(Date.now()-new Date(event.created_at).getTime())/86400000:1000000;
   }else value=contact[rule.field];
   if(!this.matchRuleValue(tagNames,value,rule))return false;
  }
  return true;
 }
 private async buildContactFilter(q:{search:string;status:string;listId?:string;tagId?:string}){
  const trimmed=q.search.trim();
  const filter:any={archived_at:null};
  if(trimmed){const needle=escapeRegex(trimmed);filter.$or=[{email:{$regex:needle,$options:'i'}},{first_name:{$regex:needle,$options:'i'}}];}
  if(q.status!=='all')filter.status=q.status;
  let ids:string[]|undefined;
  if(q.listId)ids=await this.db.collection('list_members').distinct('contact_id',{list_id:q.listId});
  if(q.tagId){const tagIds=await this.db.collection('contact_tags').distinct('contact_id',{tag_id:q.tagId});if(ids){const tagSet=new Set(tagIds);ids=ids.filter(id=>tagSet.has(id));}else ids=tagIds;}
  if(ids!==undefined)filter.id={$in:ids};
  return {filter,empty:ids!==undefined&&ids.length===0};
 }
 async contacts(q:{search:string;status:string;listId?:string;tagId?:string;segmentId?:string;sort?:string;page:number;pageSize:number}){
  await this.db.ready();
  const {filter,empty}=await this.buildContactFilter(q);
  if(empty)return {items:[],total:0,page:q.page,pageSize:q.pageSize};
  const sortDoc:Record<string,1|-1>=q.sort==='oldest'?{created_at:1}:q.sort==='score_desc'?{score:-1,created_at:-1}:q.sort==='score_asc'?{score:1,created_at:-1}:q.sort==='name'?{first_name:1,email:1}:{created_at:-1};
  const projection={_id:0,id:1,email:1,first_name:1,status:1,consent_source:1,score:1,fields:1,created_at:1,archived_at:1};
  let total=0,selected:any[]=[];
  if(q.segmentId){
   const segment=await this.required('segments',q.segmentId);
   const allRows=await this.db.collection('contacts').find(filter,{projection}).sort(sortDoc).toArray();
   const matched=await this.filterSegmentContacts(allRows,segment.rules);
   total=matched.length;
   selected=matched.slice((q.page-1)*q.pageSize,q.page*q.pageSize);
  }else{
   [selected,total]=await Promise.all([
    this.db.collection('contacts').find(filter,{projection}).sort(sortDoc).skip((q.page-1)*q.pageSize).limit(q.pageSize).toArray(),
    this.db.collection('contacts').countDocuments(filter),
   ]);
  }
  const selectedIds=selected.map(r=>r.id);
  const [allMemberships,allLinks,allTags]=selectedIds.length?await Promise.all([this.db.collection('list_members').find({contact_id:{$in:selectedIds}},{projection:{_id:0,list_id:1,contact_id:1}}).toArray(),this.db.collection('contact_tags').find({contact_id:{$in:selectedIds}},{projection:{_id:0,contact_id:1,tag_id:1}}).toArray(),this.db.collection('tags').find({},{projection:{_id:0}}).toArray()]):[[],[],[]];
  const tagById=new Map(allTags.map(t=>[t.id,clean(t)]));
  const listsByContact=new Map<string,string[]>(),tagsByContact=new Map<string,any[]>();
  for(const m of allMemberships){const arr=listsByContact.get(m.contact_id)??[];arr.push(m.list_id);listsByContact.set(m.contact_id,arr);}
  for(const l of allLinks){const t=tagById.get(l.tag_id);if(t){const arr=tagsByContact.get(l.contact_id)??[];arr.push(t);tagsByContact.set(l.contact_id,arr);}}
  const items=selected.map(row=>({...clean(row),tags:tagsByContact.get(row.id)??[],list_ids:listsByContact.get(row.id)??[]}));
  return {items,total,page:q.page,pageSize:q.pageSize};
 }
 private async saveContact(c:MongoContext,data:z.infer<typeof contactInput>,id?:string,triggerWorkflows=true){
  const managed=await c.collection('cmda_members').findOne({contact_id:id??''})??await c.collection('cmda_members').findOne({contact_id:(await c.collection('contacts').findOne({email:data.email}))?.id});
  if(managed){const current=await c.collection('contacts').findOne({id:managed.contact_id});data.firstName=current?.first_name??data.firstName;data.consentSource='cmda-sync';data.fields={...data.fields,...Object.fromEntries(Object.entries(current?.fields??{}).filter(([key])=>key.startsWith('cmda_')))} as typeof data.fields;const audience=await c.collection('lists').findOne({integration:'cmda'});if(audience&&!data.listIds.includes(audience.id))data.listIds.push(audience.id);}
  let record:any;
  if(id){const old=await c.collection('contacts').findOne({id,archived_at:null});if(!old)throw new NotFoundException('Contact not found');if(old.email!==data.email)throw new BadRequestException('Create a new contact for a different email address to preserve consent and history');await c.collection('contacts').updateOne({id},{$set:{first_name:data.firstName,consent_source:data.consentSource,fields:data.fields,score:data.score}});record={...old,first_name:data.firstName,consent_source:data.consentSource,fields:data.fields,score:data.score};}
  else{const existing=await c.collection('contacts').findOne({email:data.email});if(existing){await c.collection('contacts').updateOne({id:existing.id},{$set:{first_name:data.firstName,fields:data.fields,score:data.score,archived_at:null}});record={...existing,first_name:data.firstName,fields:data.fields,score:data.score,archived_at:null};}else{record={id:randomUUID(),email:data.email,first_name:data.firstName,fields:data.fields,status:'subscribed',consent_source:data.consentSource,score:data.score,archived_at:null,created_at:now()};await c.collection('contacts').insertOne(record);}}
  const previousLists=(await c.collection('list_members').find({contact_id:record.id}).toArray()).map(v=>v.list_id),previousTags=(await c.collection('contact_tags').find({contact_id:record.id}).toArray()).map(v=>v.tag_id);
  await c.collection('list_members').deleteMany({contact_id:record.id});await c.collection('contact_tags').deleteMany({contact_id:record.id});
  for(const listId of data.listIds){if(!await c.collection('lists').findOne({id:listId}))throw new BadRequestException('Audience list no longer exists');await c.collection('list_members').insertOne({id:`${listId}:${record.id}`,list_id:listId,contact_id:record.id});if(triggerWorkflows&&!previousLists.includes(listId))await enroll(c,record.id,'list_join',listId);}
  for(const tagId of data.tagIds){if(!await c.collection('tags').findOne({id:tagId}))throw new BadRequestException('Tag no longer exists');await c.collection('contact_tags').insertOne({id:`${record.id}:${tagId}`,contact_id:record.id,tag_id:tagId});if(triggerWorkflows&&!previousTags.includes(tagId))await enroll(c,record.id,'tag_added',tagId);}
  return clean(record);
 }
 async saveContactInput(input:unknown,id?:string){const data=parse(contactInput,input);const saved=await this.db.transaction(async c=>{if(!id&&await c.collection('contacts').findOne({email:data.email}))throw new ConflictException('This email address already exists. Edit the existing contact or use CSV import to update it.');return this.saveContact(c,data,id);});this.invalidateCache();return saved;}
 async archiveContact(id:string){const result=await this.db.collection('contacts').updateOne({id},{$set:{archived_at:now()}});if(!result.matchedCount)throw new NotFoundException();this.invalidateCache();return {ok:true};}
 private async filterSegmentContacts(contacts:any[],rules:Rule[]){
  if(!contacts.length||!rules.length)return contacts;
  const needTags=rules.some(r=>r.field==='tag');
  const [allLinks,allTags]=needTags?await Promise.all([this.db.collection('contact_tags').find({contact_id:{$in:contacts.map(c=>c.id)}},{projection:{_id:0,contact_id:1,tag_id:1}}).toArray(),this.db.collection('tags').find({},{projection:{_id:0,id:1,name:1}}).toArray()]):[[],[]];
  const tagNameById=new Map(allTags.map(t=>[t.id,t.name])),tagsByContact=new Map<string,string[]>();
  for(const l of allLinks){const n=tagNameById.get(l.tag_id);if(n){const arr=tagsByContact.get(l.contact_id)??[];arr.push(n);tagsByContact.set(l.contact_id,arr);}}
  const hasDays=rules.some(r=>r.field.startsWith('days_since_'));
  if(hasDays){
   const out=[] as any[];
   for(const contact of contacts)if(await this.matches(contact,rules))out.push(contact);
   return out;
  }
  return contacts.filter(contact=>{
   const contactTags=tagsByContact.get(contact.id)??[];
   for(const rule of rules){
    const val=rule.field==='tag'?contactTags:rule.field.startsWith('fields.')?contact.fields?.[rule.field.slice(7)]:contact[rule.field];
    if(!this.matchRuleValue(contactTags,val,rule))return false;
   }
   return true;
  });
 }
 async bulkContactsByFilter(q:{search:string;status:string;listId?:string;tagId?:string;segmentId?:string},action:string,targetId?:string){
  await this.db.ready();
  const {filter,empty}=await this.buildContactFilter(q);
  if(empty)return {ok:true,count:0};
  const projection={_id:0,id:1,email:1,first_name:1,status:1,score:1,fields:1};
  let matched=await this.db.collection('contacts').find(filter,{projection}).toArray();
  if(q.segmentId){const segment=await this.required('segments',q.segmentId);matched=await this.filterSegmentContacts(matched,segment.rules);}
  let total=0;
  for(let i=0;i<matched.length;i+=500){
   const res=await this.bulkContacts(matched.slice(i,i+500).map(c=>c.id),action,targetId);
   total+=res.count;
  }
  return {ok:true,count:total};
 }
 private async countSegmentRules(ruleList:Rule[],allTags:any[],archivedSet?:Set<string>):Promise<number|null>{
  if(!ruleList.length)return this.db.collection('contacts').countDocuments({archived_at:null});
  if(ruleList.some(r=>r.field.startsWith('days_since_')||r.operator==='greater_than'||r.operator==='less_than'||r.field==='score'))return null;
  const tagOnly=ruleList.every(r=>r.field==='tag'&&(r.operator==='equals'||r.operator==='contains'));
  if(tagOnly&&archivedSet){
   let first=true,current=new Set<string>();
   for(const rule of ruleList){
    const matchTags=allTags.filter(t=>rule.operator==='equals'?t.name===rule.value:t.name.toLowerCase().includes(rule.value.toLowerCase()));
    const tagIds=matchTags.map(t=>t.id);
    const contactIds:string[]=tagIds.length?await this.db.collection('contact_tags').distinct('contact_id',{tag_id:{$in:tagIds}}):[];
    if(first){first=false;for(const id of contactIds)if(!archivedSet.has(id))current.add(id);}
    else{const next=new Set(contactIds),filtered=new Set<string>();for(const id of current)if(next.has(id))filtered.add(id);current=filtered;}
   }
   return current.size;
  }
  const andConds:any[]=[{archived_at:null}];
  for(const rule of ruleList){
   if(rule.field==='tag'){
    const matchTags=allTags.filter(t=>(rule.operator==='equals'||rule.operator==='not_equals')?t.name===rule.value:t.name.toLowerCase().includes(rule.value.toLowerCase()));
    const tagIds=matchTags.map(t=>t.id);
    const contactIds=tagIds.length?await this.db.collection('contact_tags').distinct('contact_id',{tag_id:{$in:tagIds}}):[];
    if(rule.operator==='equals'||rule.operator==='contains')andConds.push({id:{$in:contactIds}});
    else andConds.push({id:{$nin:contactIds}});
   }else{
    const f=rule.field;
    if(rule.operator==='equals')andConds.push({[f]:{$in:scalarCandidates(rule.value)}});
    else if(rule.operator==='not_equals')andConds.push({[f]:{$nin:scalarCandidates(rule.value)}});
    else if(rule.operator==='contains'){if(rule.value!=='')andConds.push({[f]:{$regex:escapeRegex(rule.value),$options:'i'}});}
    else if(rule.operator==='not_contains'){if(rule.value==='')return 0;andConds.push({[f]:{$not:{$regex:escapeRegex(rule.value),$options:'i'}}});}
    else return null;
   }
  }
  const filter=andConds.length===1?andConds[0]:{$and:andConds};
  return this.db.collection('contacts').countDocuments(filter);
 }
 async bulkContacts(ids:string[],action:string,targetId?:string){
  if(action==='list'&&targetId&&!await this.db.collection('lists').findOne({id:targetId}))throw new BadRequestException('List not found');
  if(action==='tag'&&targetId&&!await this.db.collection('tags').findOne({id:targetId}))throw new BadRequestException('Tag not found');
  const res=await this.db.transaction(async c=>{let count=0;for(const id of ids){if(action==='archive'){await c.collection('contacts').updateOne({id},{$set:{archived_at:now()}});count++;}else if(action==='list'&&targetId){const r=await c.collection('list_members').updateOne({list_id:targetId,contact_id:id},{$setOnInsert:{id:`${targetId}:${id}`,list_id:targetId,contact_id:id}},{upsert:true});if(r.upsertedCount)await enroll(c,id,'list_join',targetId);count++;}else if(action==='remove_list'&&targetId){await c.collection('list_members').deleteOne({list_id:targetId,contact_id:id});count++;}else if(action==='tag'&&targetId){const r=await c.collection('contact_tags').updateOne({contact_id:id,tag_id:targetId},{$setOnInsert:{id:`${id}:${targetId}`,contact_id:id,tag_id:targetId}},{upsert:true});if(r.upsertedCount)await enroll(c,id,'tag_added',targetId);count++;}else if(action==='remove_tag'&&targetId){await c.collection('contact_tags').deleteOne({contact_id:id,tag_id:targetId});count++;}else if(action==='subscribe'){const ct=await c.collection('contacts').findOne({id});if(!ct)continue;const hardSup=await c.collection('suppressions').findOne({email:ct.email,reason:{$in:['bounce','complaint']}});if(hardSup)continue;await c.collection('suppressions').deleteOne({email:ct.email,reason:'unsubscribe'});await c.collection('contacts').updateOne({id},{$set:{status:'subscribed'}});count++;}else if(action==='unsubscribe'){const ct=await c.collection('contacts').findOneAndUpdate({id},{$set:{status:'unsubscribed'}},{returnDocument:'after'});if(!ct)continue;await c.collection('suppressions').updateOne({email:ct.email},{$setOnInsert:{id:ct.email,email:ct.email,reason:'unsubscribe',created_at:now()}},{upsert:true});await cmdaFeedback(c,id,'marketing.unsubscribed',`admin-unsubscribe:${id}:${randomUUID()}`);count++;}}return {ok:true,count};});
  this.invalidateCache();
  return res;
 }
 async unsubscribeContact(id:string){const res=await this.db.transaction(async c=>{const ct=await c.collection('contacts').findOneAndUpdate({id},{$set:{status:'unsubscribed'}},{returnDocument:'after'});if(!ct)throw new NotFoundException();await c.collection('suppressions').updateOne({email:ct.email},{$setOnInsert:{id:ct.email,email:ct.email,reason:'unsubscribe',created_at:now()}},{upsert:true});await cmdaFeedback(c,id,'marketing.unsubscribed',`admin-unsubscribe:${id}:${randomUUID()}`);return {ok:true};});this.invalidateCache();return res;}
 async segmentPreview(input:Rule[]){
  const needTags=input.some(r=>r.field==='tag');
  const [allTags,archivedContacts]=await Promise.all([
   needTags?this.db.collection('tags').find({},{projection:{_id:0,id:1,name:1}}).toArray():Promise.resolve([]),
   needTags?this.db.collection('contacts').find({archived_at:{$ne:null}},{projection:{_id:0,id:1}}).toArray():Promise.resolve([])
  ]);
  const fastCount=await this.countSegmentRules(input,allTags,new Set(archivedContacts.map(c=>c.id)));
  if(fastCount!==null)return {members:fastCount};
  const contacts=await this.db.collection('contacts').find({archived_at:null},{projection:{_id:0,id:1,email:1,first_name:1,status:1,score:1,fields:1}}).toArray();
  const matched=await this.filterSegmentContacts(contacts,input);
  return {members:matched.length};
 }
 async campaignMessages(id:string){const rows=await this.db.collection('messages').find({campaign_id:id},{projection:{_id:0,id:1,contact_id:1,subject:1,status:1,error:1,created_at:1,sent_at:1}}).sort({created_at:-1}).limit(200).toArray();const msgIds=rows.map(v=>v.id);const [contacts,evRows]=await Promise.all([this.db.collection('contacts').find({id:{$in:rows.map(v=>v.contact_id)}}).toArray(),msgIds.length?this.db.collection('email_events').find({message_id:{$in:msgIds}},{projection:{message_id:1,type:1}}).toArray():[]]);const evByMsg=new Map<string,Set<string>>();for(const e of evRows){const set=evByMsg.get(e.message_id)??new Set();set.add(e.type);evByMsg.set(e.message_id,set);}const emailById=new Map(contacts.map(c=>[c.id,c.email]));return rows.map(row=>{const types=evByMsg.get(row.id);return {id:row.id,email:emailById.get(row.contact_id)??null,subject:row.subject,status:row.status,opened:!!types?.has('open'),clicked:!!types?.has('click'),delivered:!!types?.has('delivery'),bounced:!!types?.has('bounce'),error:row.error??null,created_at:row.created_at,sent_at:row.sent_at??null};});}
 async importContacts(input:z.infer<typeof importBody>){
  const inspection=inspectImport(input.csv),mapping={...inspection.suggested,...input.mapping};
  if(!mapping.email||!inspection.columns.includes(mapping.email))throw new BadRequestException('Map a column to email');
  for(const column of Object.values(mapping))if(column&&!inspection.columns.includes(column))throw new BadRequestException('A mapped column does not exist');
  const rows=readCsv(input.csv,false),errors:{row:number;message:string}[]=[],prepared:any[]=[],seen=new Set<string>();

  const parsePersonName=(raw:string)=>{
   const parts=raw.trim().split(/\s+/).filter(Boolean);
   if(!parts.length)return {firstName:''};
   if(parts.length===1)return {firstName:parts[0]};
   const titleRegex=/^(dr\.?|prof\.?|rev\.?|pastor\.?|mr\.?|mrs\.?|ms\.?|engr\.?|pharm\.?)/i;
   if(titleRegex.test(parts[0])&&parts.length>2)return {firstName:`${parts[0]} ${parts[1]}`,lastName:parts.slice(2).join(' ')};
   return {firstName:parts[0],lastName:parts.slice(1).join(' ')};
  };

  for(const [index,row] of rows.entries())try{
   const mappedCols=new Set([...Object.values(mapping).filter(Boolean),'custom_fields_json']);
   const toFieldKey=(raw:string)=>raw.trim().replace(/[^a-zA-Z0-9_]+/g,'_').replace(/^_+|_+$/g,'').slice(0,64);
   const validFieldKey=(k:string)=>/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k)&&!['__proto__','constructor','prototype'].includes(k);
   const extra:Record<string,unknown>={};
   for(const [key,val] of Object.entries(row)){
    if(mappedCols.has(key))continue;
    const cleanKey=toFieldKey(key);
    if(validFieldKey(cleanKey))extra[cleanKey]=val;
   }
   if(row.custom_fields_json){
    const json=JSON.parse(row.custom_fields_json);
    if(!json||Array.isArray(json)||typeof json!=='object')throw new Error('custom_fields_json must be an object');
    for(const [key,val] of Object.entries(json)){
     if(!validFieldKey(key))throw new Error(`Invalid custom field key: ${key}`);
     extra[key]=val;
    }
   }

   let firstName=mapping.firstName?row[mapping.firstName]?.trim()??'':'';
   if(!firstName&&mapping.fullName&&row[mapping.fullName]){
    const parsed=parsePersonName(row[mapping.fullName]);
    firstName=parsed.firstName;
    if(parsed.lastName&&!extra.last_name)extra.last_name=parsed.lastName;
   }
   if(mapping.lastName&&row[mapping.lastName]?.trim())extra.last_name=row[mapping.lastName].trim();
   if(mapping.phone&&row[mapping.phone]?.trim())extra.phone=row[mapping.phone].trim();

   const scoreValue=mapping.score?row[mapping.score]:'';
   const cleanEmail=(row[mapping.email]??'').trim().toLowerCase();
   const data=parse(contactInput,{
    email:cleanEmail,
    firstName,
    consentSource:input.consentSource,
    fields:extra,
    score:scoreValue?Number(scoreValue):0,
    listIds:input.listId?[input.listId]:[]
   });

   if(seen.has(data.email))throw new Error('Duplicate email in this file');
   const state=(mapping.status?row[mapping.status]:'').toLowerCase().trim();
   const statusHeader=(mapping.status??'').toLowerCase().replace(/[^a-z0-9]/g,'');
   const isOptOutCol=['unsubscribed','optout','donotcontact','suppressed'].includes(statusHeader);
   const optOut=isOptOutCol?['unsubscribed','opt-out','optout','opted_out','do_not_contact','inactive','disabled','true','yes','1'].includes(state):['unsubscribed','opt-out','optout','opted_out','do_not_contact','inactive','disabled','false','no','0'].includes(state);
   const tagNames=[...new Set((mapping.tags?row[mapping.tags]:'').split(/[;,|]/).map(v=>v.trim()).filter(Boolean))];
   seen.add(data.email);
   prepared.push({data,row:index+2,optOut,tagNames,hasScore:!!scoreValue});
  }catch(error){
   errors.push({row:index+2,message:error instanceof Error?error.message:'Invalid contact row'});
  }

  const existingRows=await this.db.collection('contacts').find({email:{$in:prepared.map(v=>v.data.email)}}).toArray(),existing=new Map(existingRows.map(row=>[row.email,row])),valid=prepared.filter(entry=>{if(existing.get(entry.data.email)?.archived_at&&!input.restoreArchived){errors.push({row:entry.row,message:'Archived contact skipped'});return false;}return true;});
  if(input.dryRun)return {total:rows.length,valid:valid.length,imported:0,errors,preview:valid.slice(0,5).map(v=>({...v.data,status:v.optOut?'unsubscribed':input.autoSubscribe?'subscribed':existing.get(v.data.email)?.status??'subscribed',tags:v.tagNames}))};
  let imported=0;
  if(input.listId&&!await this.db.collection('lists').findOne({id:input.listId}))throw new BadRequestException('Target list no longer exists');
  for(let i=0;i<valid.length;i+=50){
   const chunk=valid.slice(i,i+50);
   await this.db.transaction(async c=>{
    for(const entry of chunk){
     const record=entry.data,old=await c.collection('contacts').findOne({email:record.email});
     if(old){record.listIds=[...new Set([...record.listIds,...(await c.collection('list_members').find({contact_id:old.id}).toArray()).map(v=>v.list_id)])];record.tagIds=(await c.collection('contact_tags').find({contact_id:old.id}).toArray()).map(v=>v.tag_id);record.fields={...old.fields,...record.fields};if(!entry.hasScore)record.score=old.score;if(!mapping.firstName)record.firstName=old.first_name;}
     for(const tagName of entry.tagNames){const tag=await c.collection('tags').findOneAndUpdate({name:tagName},{$setOnInsert:{id:randomUUID(),name:tagName,color:'#7A255D'}},{upsert:true,returnDocument:'after'});if(tag&&!record.tagIds.includes(tag.id))record.tagIds.push(tag.id);}
     const saved=await this.saveContact(c,record,undefined,input.triggerWorkflows&&!entry.optOut);
     if(entry.optOut){await c.collection('contacts').updateOne({id:saved.id},{$set:{status:'unsubscribed'}});await c.collection('suppressions').updateOne({email:record.email},{$setOnInsert:{id:record.email,email:record.email,reason:'unsubscribe',created_at:now()}},{upsert:true});}
     else if(input.autoSubscribe&&old&&old.status!=='subscribed'){const suppressed=await c.collection('suppressions').findOne({email:record.email});if(!suppressed)await c.collection('contacts').updateOne({id:saved.id},{$set:{status:'subscribed'}});}
    }
   });
   imported+=chunk.length;
  }
  this.invalidateCache();
  return {total:rows.length,valid:valid.length,imported,errors};
 }
 async lists(){
  return this.cached('lists',15000,async()=>{
   const [rows,totalByList,{archivedSet,ineligSet}]=await Promise.all([
    this.db.collection('lists').find().sort({created_at:-1}).toArray(),
    this.db.collection('list_members').aggregate([{$group:{_id:'$list_id',total:{$sum:1}}}]).toArray(),
    this.ineligibleSummary()
   ]);
   const archivedIds=[...archivedSet],ineligibleIds=[...ineligSet];
   const [archivedByList,ineligibleByList]=await Promise.all([
    archivedIds.length?this.db.collection('list_members').aggregate([{$match:{contact_id:{$in:archivedIds}}},{$group:{_id:'$list_id',total:{$sum:1}}}]).toArray():Promise.resolve([]),
    ineligibleIds.length?this.db.collection('list_members').aggregate([{$match:{contact_id:{$in:ineligibleIds}}},{$group:{_id:'$list_id',total:{$sum:1}}}]).toArray():Promise.resolve([])
   ]);
   const totalMap=new Map(totalByList.map((r:any)=>[r._id,r.total]));
   const archMap=new Map(archivedByList.map((r:any)=>[r._id,r.total]));
   const ineligMap=new Map(ineligibleByList.map((r:any)=>[r._id,r.total]));
   return Promise.all(rows.map(async list=>{
    const raw=totalMap.get(list.id)??0;
    if(raw>0&&raw<=50&&list.integration==='cmda'&&config.CMDA_ENABLED){
     const links=await this.db.collection('list_members').find({list_id:list.id},{projection:{_id:0,contact_id:1}}).toArray();
     const cids=links.map(l=>l.contact_id);
     const [contacts,cmdaDocs]=cids.length?await Promise.all([
      this.db.collection('contacts').find({id:{$in:cids},archived_at:null},{projection:{_id:0,id:1}}).toArray(),
      this.db.collection('cmda_members').find({contact_id:{$in:cids}},{projection:{_id:0,contact_id:1}}).toArray()
     ]):[[],[]];
     const activeIds=new Set(contacts.map(c=>c.id)),cmdaIds=new Set(cmdaDocs.map(m=>m.contact_id));
     let eligible=0;
     for(const cid of cids)if(activeIds.has(cid)&&cmdaIds.has(cid)&&!ineligSet.has(cid))eligible++;
     return {...clean(list),members:activeIds.size,eligible};
    }
    const members=Math.max(0,raw-(archMap.get(list.id)??0));
    const eligible=(list.integration==='cmda'&&!config.CMDA_ENABLED)?0:Math.max(0,raw-(ineligMap.get(list.id)??0));
    return {...clean(list),members,eligible};
   }));
  });
 }
 async listSave(data:{name:string;description:string},id?:string){if(id){const row=await this.db.collection('lists').findOneAndUpdate({id},{$set:data},{returnDocument:'after'});if(!row)throw new NotFoundException();this.invalidateCache();return clean(row);}const row={id:randomUUID(),...data,integration:null,created_at:now()};try{await this.db.collection('lists').insertOne(row);}catch(error:any){if(error?.code===11000)throw new ConflictException('List name already exists');throw error;}this.invalidateCache();return row;}
 async listDelete(id:string){const list=await this.required('lists',id);if(list.integration)throw new ConflictException('The synchronized CMDA audience cannot be deleted');if(await this.db.collection('campaigns').findOne({$or:[{list_id:id},{list_ids:id}]})||await this.db.collection('public_forms').findOne({list_id:id})||await this.db.collection('automations').findOne({trigger_type:'list_join',trigger_id:id}))throw new ConflictException('This list is used by a campaign, form, or automation. Move those first.');await this.db.collection('lists').deleteOne({id});await this.db.collection('list_members').deleteMany({list_id:id});this.invalidateCache();return {ok:true};}
 async tags(){return this.cached('tags',15000,async()=>{const [rows,counts]=await Promise.all([this.db.collection('tags').find().sort({name:1}).toArray(),this.db.collection('contact_tags').aggregate([{$group:{_id:'$tag_id',total:{$sum:1}}}]).toArray()]);const countMap=new Map(counts.map(c=>[c._id,c.total]));return rows.map(row=>({...clean(row),contacts:countMap.get(row.id)??0}));});}
 async tagSave(data:{name:string;color:string},id?:string){try{if(id){const row=await this.db.collection('tags').findOneAndUpdate({id},{$set:data},{returnDocument:'after'});if(!row)throw new NotFoundException();this.invalidateCache();return clean(row);}const row={id:randomUUID(),...data};await this.db.collection('tags').insertOne(row);this.invalidateCache();return row;}catch(error:any){if(error?.code===11000)throw new ConflictException('Tag name already exists');throw error;}}
 async tagDelete(id:string){if(await this.db.collection('automations').findOne({$or:[{trigger_id:id},{'steps.tagId':id}]}))throw new ConflictException('Tag is used by an automation');await this.db.collection('tags').deleteOne({id});await this.db.collection('contact_tags').deleteMany({tag_id:id});this.invalidateCache();return {ok:true};}
 async fields(){return this.cached('fields',15000,async()=>(await this.db.collection('custom_fields').find().sort({label:1}).toArray()).map(clean));}
 async fieldSave(data:{key:string;label:string;type:string}){const row=await this.db.collection('custom_fields').findOneAndUpdate({key:data.key},{$set:data,$setOnInsert:{id:randomUUID()}},{upsert:true,returnDocument:'after'});this.invalidateCache();return clean(row);}
 async segments(){
  return this.cached('segments',15000,async()=>{
   const rows=await this.db.collection('segments').find().sort({created_at:-1}).toArray();
   if(!rows.length)return [];
   const needTags=rows.some(s=>s.rules.some((r:Rule)=>r.field==='tag'));
   const [allTags,archivedContacts]=await Promise.all([
    needTags?this.db.collection('tags').find({},{projection:{_id:0,id:1,name:1}}).toArray():Promise.resolve([]),
    needTags?this.db.collection('contacts').find({archived_at:{$ne:null}},{projection:{_id:0,id:1}}).toArray():Promise.resolve([])
   ]);
   const archivedSet=new Set(archivedContacts.map(c=>c.id));
   let fallbackContacts:any[]|null=null;
   const getFallbackContacts=async()=>{
    if(fallbackContacts)return fallbackContacts;
    fallbackContacts=await this.db.collection('contacts').find({archived_at:null},{projection:{_id:0,id:1,email:1,first_name:1,status:1,score:1,fields:1}}).toArray();
    return fallbackContacts;
   };
   return Promise.all(rows.map(async row=>{
    const fast=await this.countSegmentRules(row.rules as Rule[],allTags,archivedSet);
    if(fast!==null)return {...clean(row),members:fast};
    const contacts=await getFallbackContacts();
    return {...clean(row),members:(await this.filterSegmentContacts(contacts,row.rules)).length};
   }));
  });
 }
 async segmentSave(data:{name:string;rules:Rule[]},id?:string){if(id){const row=await this.db.collection('segments').findOneAndUpdate({id},{$set:data},{returnDocument:'after'});if(!row)throw new NotFoundException();this.invalidateCache();return clean(row);}const row={id:randomUUID(),...data,created_at:now()};await this.db.collection('segments').insertOne(row);this.invalidateCache();return row;}
 async segmentDelete(id:string){if(await this.db.collection('campaigns').findOne({segment_id:id,status:{$in:['scheduled','queued','paused']}}))throw new ConflictException('Segment is in use by a pending campaign');await this.db.collection('segments').deleteOne({id});this.invalidateCache();return {ok:true};}
 async templates(){return this.cached('templates',60000,async()=>(await this.db.collection('templates').find().sort({created_at:-1}).toArray()).map(clean));}
 async templateSave(input:unknown,id?:string){const d=parse(templateInput,input);if(id){const row=await this.db.collection('templates').findOneAndUpdate({id},{$set:d},{returnDocument:'after'});if(!row)throw new NotFoundException();this.invalidateCache();return clean(row);}const row={id:randomUUID(),...d,created_at:now()};await this.db.collection('templates').insertOne(row);this.invalidateCache();return row;}
 async templateDelete(id:string){if(await this.db.collection('automations').findOne({'steps.templateId':id})||await this.db.collection('automation_enrollments').findOne({status:{$in:['active','failed']},'steps.templateId':id}))throw new ConflictException('Template is used by an automation');await this.db.collection('templates').deleteOne({id});this.invalidateCache();return {ok:true};}
 private campaignListIds(row:any):string[]{return Array.isArray(row?.list_ids)&&row.list_ids.length?row.list_ids:row?.list_id?[row.list_id]:[];}
 async campaigns(){
  const [rows,lists,segments,tags,msgAgg]=await Promise.all([
   this.db.collection('campaigns').find().sort({created_at:-1}).toArray(),
   this.db.collection('lists').find().toArray(),
   this.db.collection('segments').find().toArray(),
   this.db.collection('tags').find().toArray(),
   this.db.collection('messages').aggregate([{$match:{campaign_id:{$ne:null}}},{$group:{_id:{campaign_id:'$campaign_id',status:'$status'},total:{$sum:1}}}]).toArray(),
  ]);
  const campaignIds=rows.map(r=>r.id);
  const allCampaignMessages=campaignIds.length?await this.db.collection('messages').find({campaign_id:{$in:campaignIds}},{projection:{id:1,campaign_id:1}}).toArray():[];
  const msgToCamp=new Map(allCampaignMessages.map(m=>[m.id,m.campaign_id]));
  const msgIds=allCampaignMessages.map(m=>m.id);
  const evRows=msgIds.length?await this.db.collection('email_events').find({message_id:{$in:msgIds},type:{$in:['open','click','delivery']}},{projection:{message_id:1,type:1}}).toArray():[];
  const openMap=new Map<string,Set<string>>(),clickMap=new Map<string,Set<string>>(),delivMap=new Map<string,Set<string>>();
  for(const ev of evRows){const cid=msgToCamp.get(ev.message_id);if(!cid)continue;const target=ev.type==='open'?openMap:ev.type==='click'?clickMap:delivMap;const s=target.get(cid)??new Set<string>();s.add(ev.message_id);target.set(cid,s);}
  const listById=new Map(lists.map(l=>[l.id,l])),segById=new Map(segments.map(s=>[s.id,s])),tagById=new Map(tags.map(t=>[t.id,t])),countsByCamp=new Map<string,Record<string,number>>();
  for(const item of msgAgg){const cid=item._id.campaign_id;if(!cid)continue;const obj=countsByCamp.get(cid)??{};obj[item._id.status]=item.total;countsByCamp.set(cid,obj);}
  return rows.map(row=>{const lIds=this.campaignListIds(row),lNames=lIds.map(id=>listById.get(id)?.name).filter(Boolean);return {...clean(row),list_ids:lIds,list_names:lNames,list_name:lNames.join(', '),segment_name:segById.get(row.segment_id)?.name,tag_name:tagById.get(row.tag_id)?.name,counts:countsByCamp.get(row.id)??{},opens:openMap.get(row.id)?.size??0,clicks:clickMap.get(row.id)?.size??0,delivered:delivMap.get(row.id)?.size??0};});
 }
 async campaignSave(input:unknown,id?:string){
  const d=parse(campaignInput,input);
  const listIds=[...new Set((d.listIds?.length?d.listIds:d.listId?[d.listId]:[]).filter(Boolean))];
  if(listIds.length){const found=await this.db.collection('lists').find({id:{$in:listIds}}).toArray();if(found.length!==listIds.length)throw new BadRequestException('Choose existing audience groups');}
  if(d.segmentId&&!await this.db.collection('segments').findOne({id:d.segmentId}))throw new BadRequestException('Segment not found');
  if(d.tagId&&!await this.db.collection('tags').findOne({id:d.tagId}))throw new BadRequestException('Tag not found');
  const data={name:d.name,subject:d.subject,html:d.html,list_id:listIds[0]??null,list_ids:listIds,segment_id:d.segmentId,tag_id:d.tagId,preview_text:d.previewText,design:d.design,tracking_enabled:d.trackingEnabled,track_clicks:d.trackClicks};
  if(id){const existing=await this.required('campaigns',id);if(existing.status!=='draft')throw new ConflictException('Only draft campaigns can be edited');const row=await this.db.collection('campaigns').findOneAndUpdate({id},{$set:data},{returnDocument:'after'});return clean(row);}
  const row={id:randomUUID(),...data,status:'draft',scheduled_at:null,audience_ready:false,audience_rules:null,created_at:now()};await this.db.collection('campaigns').insertOne(row);return row;
 }
 async campaignDuplicate(id:string){const c=await this.required('campaigns',id);const listIds=this.campaignListIds(c);return this.campaignSave({name:c.name+' (copy)',subject:c.subject,html:c.html,listId:listIds[0]??null,listIds,segmentId:c.segment_id,tagId:c.tag_id??null,previewText:c.preview_text,design:c.design,trackingEnabled:c.tracking_enabled!==false,trackClicks:c.track_clicks!==false});}
 async campaignAudiencePreview(listIds:string[],segmentId:string|null,tagId:string|null=null){
  const uniqueListIds=[...new Set(listIds.filter(Boolean))];
  if(!uniqueListIds.length)return {total:0,eligible:0};
  const [lists,tagLinks,segment]=await Promise.all([
   this.db.collection('lists').find({id:{$in:uniqueListIds}},{projection:{_id:0,id:1,integration:1}}).toArray(),
   tagId?this.db.collection('contact_tags').distinct('contact_id',{tag_id:tagId}):Promise.resolve(null),
   segmentId?this.required('segments',segmentId):Promise.resolve(null)
  ]);
  const cmdaListIds=lists.filter(l=>l.integration==='cmda').map(l=>l.id);
  const nonCmdaListIds=lists.filter(l=>l.integration!=='cmda').map(l=>l.id);
  const [nonCmdaDistinct,cmdaDistinct]=await Promise.all([
   nonCmdaListIds.length?this.db.collection('list_members').distinct('contact_id',{list_id:{$in:nonCmdaListIds}}):Promise.resolve([]),
   cmdaListIds.length?this.db.collection('list_members').distinct('contact_id',{list_id:{$in:cmdaListIds}}):Promise.resolve([])
  ]);
  const allowedByTag=tagLinks?new Set(tagLinks):null;
  const contactNonCmda=new Set<string>();
  const uniqueContactIds=new Set<string>();
  for(const cid of nonCmdaDistinct){if(allowedByTag&&!allowedByTag.has(cid))continue;contactNonCmda.add(cid);uniqueContactIds.add(cid);}
  for(const cid of cmdaDistinct){if(allowedByTag&&!allowedByTag.has(cid))continue;uniqueContactIds.add(cid);}
  const targetIds=[...uniqueContactIds];
  if(!targetIds.length)return {total:0,eligible:0};
  const rules=(segment?.rules??[]) as Rule[];
  const {archivedSet,ineligSet}=await this.ineligibleSummary();
  if(!rules.length){
   let total=0,eligibleCount=0;
   const cmdaOnlyIds:string[]=[];
   for(const cid of targetIds){
    if(archivedSet.has(cid))continue;
    total++;
    if(ineligSet.has(cid))continue;
    if(contactNonCmda.has(cid))eligibleCount++;
    else cmdaOnlyIds.push(cid);
   }
   if(cmdaOnlyIds.length&&config.CMDA_ENABLED){
    if(cmdaOnlyIds.length<=500)eligibleCount+=await this.db.collection('cmda_members').countDocuments({contact_id:{$in:cmdaOnlyIds}});
    else eligibleCount+=cmdaOnlyIds.length;
   }
   return {total,eligible:eligibleCount};
  }
  const projection:Record<string,0|1>={_id:0,id:1,email:1,status:1};
  for(const r of rules){
   if(r.field==='first_name'||r.field==='score'||r.field==='consent_source')projection[r.field]=1;
   else if(r.field.startsWith('fields.'))projection[r.field]=1;
  }
  const contacts=await this.db.collection('contacts').find({id:{$in:targetIds},archived_at:null},{projection}).toArray();
  const matchedContacts=await this.filterSegmentContacts(contacts,rules);
  let total=0,eligibleCount=0;
  const cmdaOnlyEligible:string[]=[];
  for(const contact of matchedContacts){
   total++;
   if(ineligSet.has(contact.id))continue;
   if(contactNonCmda.has(contact.id))eligibleCount++;
   else cmdaOnlyEligible.push(contact.id);
  }
  if(cmdaOnlyEligible.length&&config.CMDA_ENABLED){
   if(cmdaOnlyEligible.length<=500)eligibleCount+=await this.db.collection('cmda_members').countDocuments({contact_id:{$in:cmdaOnlyEligible}});
   else eligibleCount+=cmdaOnlyEligible.length;
  }
  return {total,eligible:eligibleCount};
 }
 async campaignAudience(id:string){const campaign=await this.required('campaigns',id);return this.campaignAudiencePreview(this.campaignListIds(campaign),campaign.segment_id??null,campaign.tag_id??null);}
 async campaignAction(id:string,action:string,scheduledAt?:string){return this.db.transaction(async c=>{const campaign=await c.collection('campaigns').findOne({id});if(!campaign)throw new NotFoundException();if(action==='send'||action==='schedule'){if(campaign.status!=='draft')throw new ConflictException('Campaign must be a draft');if(!this.campaignListIds(campaign).length)throw new BadRequestException('Choose at least one audience group before queueing');if(action==='schedule'&&(!scheduledAt||new Date(scheduledAt).getTime()<Date.now()+60000))throw new BadRequestException('Schedule at least one minute in the future');const settings=await this.db.workspaceSettings();if(config.SEND_MODE==='ses'&&(!settings.company||!settings.postalAddress))throw new BadRequestException('Set your company and postal address before live sending');const segment=campaign.segment_id?await c.collection('segments').findOne({id:campaign.segment_id}):null;if(campaign.segment_id&&!segment)throw new ConflictException('The audience segment changed. Review the draft again.');await c.collection('campaigns').updateOne({id},{$set:{status:action==='schedule'?'scheduled':'queued',scheduled_at:scheduledAt?new Date(scheduledAt):null,audience_rules:segment?.rules??[]}});}else if(action==='pause'){if(!['queued','scheduled'].includes(campaign.status))throw new ConflictException('Campaign is not pending');await c.collection('campaigns').updateOne({id},{$set:{status:'paused'}});}else if(action==='resume'){if(campaign.status!=='paused')throw new ConflictException('Campaign is not paused');await c.collection('campaigns').updateOne({id},{$set:{status:campaign.scheduled_at&&new Date(campaign.scheduled_at)>now()?'scheduled':'queued'}});}else if(action==='cancel'){if(!['draft','scheduled','queued','paused'].includes(campaign.status))throw new ConflictException('Campaign cannot be cancelled');await c.collection('campaigns').updateOne({id},{$set:{status:'cancelled'}});await c.collection('messages').updateMany({campaign_id:id,status:'queued'},{$set:{status:'suppressed',error:'Campaign cancelled'}});}return {ok:true};});}
 async campaignDelete(id:string){const result=await this.db.collection('campaigns').deleteOne({id,status:'draft'});if(!result.deletedCount)throw new ConflictException('Only draft campaigns can be deleted');return {ok:true};}
 async reports(days:number){
  const end=new Date(),start=new Date(end.getTime()-(days-1)*86400000),previousStart=new Date(start.getTime()-days*86400000);
  const [settings,totalContacts,subscribedContacts,suppressionCount,messages,events,campaignDocs,lists]=await Promise.all([
   this.db.workspaceSettings(),
   this.db.collection('contacts').countDocuments({archived_at:null}),
   this.db.collection('contacts').countDocuments({archived_at:null,status:'subscribed'}),
   this.db.collection('suppressions').countDocuments(),
   this.db.collection('messages').find({created_at:{$gte:previousStart}},{projection:{_id:0,id:1,campaign_id:1,contact_id:1,status:1,created_at:1,sent_at:1}}).toArray(),
   this.db.collection('email_events').find({created_at:{$gte:previousStart}},{projection:{_id:0,message_id:1,type:1,url:1,created_at:1}}).toArray(),
   this.db.collection('campaigns').find({},{projection:{_id:0,html:0,design:0}}).sort({created_at:-1}).limit(100).toArray(),
   this.db.collection('lists').find({},{projection:{_id:0,id:1,name:1}}).toArray(),
  ]);
  const messageMap=new Map(messages.map(m=>[m.id,m]));
  const missingEventMsgIds=[...new Set(events.map(e=>e.message_id).filter(id=>id&&!messageMap.has(id)))];
  if(missingEventMsgIds.length){
   const olderMsgs=await this.db.collection('messages').find({id:{$in:missingEventMsgIds}},{projection:{_id:0,id:1,campaign_id:1,contact_id:1,status:1,created_at:1,sent_at:1}}).toArray();
   for(const m of olderMsgs)messageMap.set(m.id,m);
  }
  const refContactIds=[...new Set([...messageMap.values()].map(m=>m.contact_id).filter(Boolean))];
  const contactRows=refContactIds.length?await this.db.collection('contacts').find({id:{$in:refContactIds}},{projection:{_id:0,id:1,email:1}}).toArray():[];
  const contactEmailById=new Map(contactRows.map(c=>[c.id,c.email]));
  const sentByDay=new Map<string,number>(),dryByDay=new Map<string,number>();
  for(const m of messages){
   if(!m.sent_at)continue;
   const day=new Date(m.sent_at).toISOString().slice(0,10);
   if(m.status==='sent')sentByDay.set(day,(sentByDay.get(day)??0)+1);
   else if(m.status==='dry_run')dryByDay.set(day,(dryByDay.get(day)??0)+1);
  }
  const delivByDay=new Map<string,Set<string>>(),openByDay=new Map<string,Set<string>>(),clickByDay=new Map<string,Set<string>>();
  for(const ev of events){
   const day=new Date(ev.created_at).toISOString().slice(0,10);
   if(ev.type==='delivery'){const s=delivByDay.get(day)??new Set();s.add(ev.message_id);delivByDay.set(day,s);}
   else if(ev.type==='open'){const cid=messageMap.get(ev.message_id)?.contact_id;if(cid){const s=openByDay.get(day)??new Set();s.add(cid);openByDay.set(day,s);}}
   else if(ev.type==='click'){const cid=messageMap.get(ev.message_id)?.contact_id;if(cid){const s=clickByDay.get(day)??new Set();s.add(cid);clickByDay.set(day,s);}}
  }
  const timeline=[] as any[];
  for(let i=0;i<days;i++){
   const day=new Date(start.getTime()+i*86400000).toISOString().slice(0,10);
   timeline.push({day,sent:sentByDay.get(day)??0,dry_run:dryByDay.get(day)??0,delivered:delivByDay.get(day)?.size??0,opens:openByDay.get(day)?.size??0,clicks:clickByDay.get(day)?.size??0});
  }
  const campaignIds=campaignDocs.map(c=>c.id);
  const [campMsgAgg,allCampMsgs]=campaignIds.length?await Promise.all([
   this.db.collection('messages').aggregate([{$match:{campaign_id:{$in:campaignIds}}},{$group:{_id:{campaign_id:'$campaign_id',status:'$status'},total:{$sum:1}}}]).toArray(),
   this.db.collection('messages').find({campaign_id:{$in:campaignIds}},{projection:{_id:0,id:1,campaign_id:1}}).toArray(),
  ]):[[],[]];
  const campMsgToCamp=new Map(allCampMsgs.map(m=>[m.id,m.campaign_id]));
  const campMsgIds=allCampMsgs.map(m=>m.id);
  const campEvs=campMsgIds.length?await this.db.collection('email_events').find({message_id:{$in:campMsgIds},type:{$in:['open','click']}},{projection:{_id:0,message_id:1,type:1}}).toArray():[];
  const campCounts=new Map<string,Record<string,number>>(),campOpens=new Map<string,Set<string>>(),campClicks=new Map<string,Set<string>>();
  for(const item of campMsgAgg){const cid=item._id.campaign_id;const obj=campCounts.get(cid)??{};obj[item._id.status]=item.total;campCounts.set(cid,obj);}
  for(const ev of campEvs){const cid=campMsgToCamp.get(ev.message_id);if(!cid)continue;const target=ev.type==='open'?campOpens:campClicks;const s=target.get(cid)??new Set();s.add(ev.message_id);target.set(cid,s);}
  const listById=new Map(lists.map(l=>[l.id,l.name]));
  const campaigns=campaignDocs.map(campaign=>{const lIds=this.campaignListIds(campaign),lNames=lIds.map(id=>listById.get(id)).filter(Boolean);return {...clean(campaign),list_ids:lIds,list_name:lNames.join(', '),counts:campCounts.get(campaign.id)??{},opens:campOpens.get(campaign.id)?.size??0,clicks:campClicks.get(campaign.id)?.size??0};});
  const currentMessages=messages.filter(m=>new Date(m.created_at)>=start),currentEvents=events.filter(e=>new Date(e.created_at)>=start),previousMessages=messages.filter(m=>new Date(m.created_at)<start),previousEvents=events.filter(e=>new Date(e.created_at)<start);
  const aggregate=(ms:any[],es:any[])=>({sent:ms.filter(m=>m.status==='sent').length,opens:es.filter(e=>e.type==='open').length,clicks:es.filter(e=>e.type==='click').length,delivered:es.filter(e=>e.type==='delivery').length});
  const stateMap:any={};for(const m of currentMessages)stateMap[m.status]=(stateMap[m.status]??0)+1;
  const recent=[] as any[];
  for(const event of [...currentEvents].sort((a,b)=>+new Date(b.created_at)-+new Date(a.created_at)).slice(0,30)){const message=messageMap.get(event.message_id);recent.push({type:event.type,created_at:event.created_at,email:(message&&contactEmailById.get(message.contact_id))??'Unknown recipient'});}
  const deliveredIds=new Set<string>(),linkMap:any={},providers:any={},heat:any={};
  for(const event of currentEvents){
   if(event.type==='delivery')deliveredIds.add(event.message_id);
   else if(event.type==='click'&&event.url)linkMap[event.url]=(linkMap[event.url]??0)+1;
   else if(event.type==='open'){const d=new Date(event.created_at),key=`${d.getUTCDay()}:${Math.floor(d.getUTCHours()/2)*2}`;heat[key]=(heat[key]??0)+1;}
  }
  for(const m of currentMessages){
   const email=contactEmailById.get(m.contact_id),domain=email?.split('@')[1]??'unknown';
   providers[domain]??={domain,sends:0,delivered:0};
   if(m.status==='sent')providers[domain].sends++;
   if(deliveredIds.has(m.id))providers[domain].delivered++;
  }
  const reputation={sends:currentMessages.filter(m=>m.status==='sent').length,delivered:deliveredIds.size,bounces:currentEvents.filter(e=>e.type==='bounce').length,complaints:currentEvents.filter(e=>e.type==='complaint').length};
  return {timezone:settings.timezone??'UTC',totals:{contacts:totalContacts,subscribed:subscribedContacts,suppressions:suppressionCount},timeline,campaigns,recent,links:Object.entries(linkMap).map(([url,clicks])=>({url,clicks})),states:Object.entries(stateMap).map(([status,total])=>({status,total})),sendMode:config.SEND_MODE,previous:aggregate(previousMessages,previousEvents),reputation,providers:Object.values(providers),heatmap:Object.entries(heat).map(([key,opens])=>{const [dow,hr]=key.split(':').map(Number);return {dow,hr,opens};})};
 }
 async reportCsv(days:number){const r=await this.reports(days);return [['Date','Sent','Dry run','Delivered','Unique opened per day','Unique clicked per day'],...r.timeline.map((v:any)=>[v.day,v.sent,v.dry_run,v.delivered,v.opens,v.clicks])].map(row=>row.map(csvCell).join(',')).join('\r\n');}
 async suppressions(){return (await this.db.collection('suppressions').find().sort({created_at:-1}).toArray()).map(clean);}
 async unsuppress(email:string){const row=await this.db.collection('suppressions').findOne({email:email.toLowerCase()});if(!row||['bounce','complaint','unsubscribe'].includes(row.reason))throw new ConflictException('Bounce, complaint, and unsubscribe records cannot be manually removed here');await this.db.collection('suppressions').deleteOne({email:email.toLowerCase()});this.invalidateCache();return {ok:true};}
 async settings(){const ws=await this.db.workspaceSettings();return {...ws,delivery:{mode:config.SEND_MODE,from:config.SES_FROM_EMAIL,fromFormatted:formatFromAddress(config.SES_FROM_EMAIL,resolveSenderName(ws,config.SES_FROM_NAME)),region:config.AWS_REGION,configurationSet:config.SES_CONFIGURATION_SET??'',rate:config.SEND_RATE_PER_SECOND,eventsConfigured:!!config.SES_EVENTS_QUEUE_URL,publicUrl:config.PUBLIC_API_URL}};}
 async settingsSave(input:unknown){const data=parse(settingsInput,input);await this.db.saveWorkspaceSettings(data);return data;}
 async keys(){return (await this.db.collection('api_keys').find({}, {projection:{key_hash:0}}).sort({created_at:-1}).toArray()).map(clean);}
 async keyCreate(name:string){const secret='dsp_'+randomBytes(32).toString('base64url'),row={id:randomUUID(),name,prefix:secret.slice(0,12),key_hash:createHash('sha256').update(secret).digest('hex'),created_at:now(),last_used_at:null,revoked_at:null};await this.db.collection('api_keys').insertOne(row);const {key_hash,...safe}=row;return {...safe,secret};}
 async keyRevoke(id:string){await this.db.collection('api_keys').updateOne({id},{$set:{revoked_at:now()}});return {ok:true};}
 async transactionals(){
  const rows=await this.db.collection('messages').find({source:{$in:['transactional','test','opt_in']}},{projection:{_id:0,id:1,contact_id:1,source:1,subject:1,status:1,error:1,created_at:1,sent_at:1}}).sort({created_at:-1}).limit(100).toArray();
  const cIds=[...new Set(rows.map(r=>r.contact_id).filter(Boolean))];
  const contacts=cIds.length?await this.db.collection('contacts').find({id:{$in:cIds}},{projection:{_id:0,id:1,email:1}}).toArray():[];
  const emailById=new Map(contacts.map(c=>[c.id,c.email]));
  return rows.map(row=>({id:row.id,email:emailById.get(row.contact_id)??null,source:row.source,subject:row.subject,status:row.status,error:row.error??null,created_at:row.created_at,sent_at:row.sent_at??null}));
 }
 async transactional(input:unknown,namespace:string,source='transactional'){const d=parse(transactionalInput,input);return this.db.transaction(async c=>{if(await c.collection('suppressions').findOne({email:d.to}))throw new BadRequestException('Recipient is suppressed');let contact=await c.collection('contacts').findOne({email:d.to});if(!contact){contact={id:randomUUID(),email:d.to,first_name:'',status:'unsubscribed',consent_source:'transactional-api',fields:{},score:0,archived_at:null,created_at:now()};await c.collection('contacts').insertOne(contact);}const key=`${namespace}:${d.idempotencyKey}`,old=await c.collection('messages').findOne({source_key:key});if(old){if(old.contact_id!==contact.id||old.subject!==d.subject||old.html!==d.html||JSON.stringify(old.variables)!==JSON.stringify(d.variables)||JSON.stringify(old.attachments??[])!==JSON.stringify(d.attachments))throw new ConflictException('Idempotency key was already used with different content');return {id:old.id,status:old.status};}const row={id:randomUUID(),contact_id:contact.id,source,source_key:key,subject:d.subject,html:d.html,variables:d.variables,...(d.attachments.length?{attachments:d.attachments}:{}),status:'queued',delivery_generation:0,tracking_enabled:false,created_at:now(),sent_at:null,error:null};await c.collection('messages').insertOne(row);return {id:row.id,status:row.status};});}
 async identities(domain:string,create=false){const client=new SESv2Client({region:config.AWS_REGION});try{if(create)await client.send(new CreateEmailIdentityCommand({EmailIdentity:domain}));const r=await client.send(new GetEmailIdentityCommand({EmailIdentity:domain}));return {domain,verified:r.VerifiedForSendingStatus,dkimStatus:r.DkimAttributes?.Status,dkimRecords:(r.DkimAttributes?.Tokens??[]).map(t=>({name:`${t}._domainkey.${domain}`,value:`${t}.dkim.amazonses.com`,type:'CNAME'})),mailFrom:r.MailFromAttributes};}catch(error){throw new BadRequestException(error instanceof Error?error.message:'SES identity request failed');}finally{client.destroy();}}
 async automations(){
  const [rows,agg]=await Promise.all([
   this.db.collection('automations').find().sort({created_at:-1}).toArray(),
   this.db.collection('automation_enrollments').aggregate([{$group:{_id:{automation_id:'$automation_id',status:'$status'},total:{$sum:1}}}]).toArray(),
  ]);
  const countsByAuto=new Map<string,{entered:number;in_progress:number;completed:number;failed:number}>();
  for(const item of agg){
   const aid=item._id.automation_id;if(!aid)continue;
   const obj=countsByAuto.get(aid)??{entered:0,in_progress:0,completed:0,failed:0};
   obj.entered+=item.total;
   if(item._id.status==='active')obj.in_progress+=item.total;
   else if(item._id.status==='completed')obj.completed+=item.total;
   else if(item._id.status==='failed')obj.failed+=item.total;
   countsByAuto.set(aid,obj);
  }
  return rows.map(row=>({...clean(row),...(countsByAuto.get(row.id)??{entered:0,in_progress:0,completed:0,failed:0})}));
 }
 async automationSave(input:unknown,id?:string){
  const d=parse(automationInput,input);
  return this.db.transaction(async c=>{
   for(const step of d.steps){
    if(step.templateId){
     const template=await c.collection('templates').findOne({id:step.templateId});
     if(!template)throw new BadRequestException('An email step references a missing template');
     if(!/{{\s*unsubscribe_url\s*}}/.test(String(template.html??'')))throw new BadRequestException(`Template "${template.name}" needs an {{unsubscribe_url}} link for automation emails`);
    }
    if(step.tagId&&!await c.collection('tags').findOne({id:step.tagId}))throw new BadRequestException('A tag step references a missing tag');
   }
   if(d.triggerType!=='manual'){const collection=d.triggerType==='list_join'?'lists':d.triggerType==='tag_added'?'tags':'public_forms';if(!await c.collection(collection).findOne({id:d.triggerId}))throw new BadRequestException('Trigger source no longer exists');}
   const data={name:d.name,trigger_type:d.triggerType,trigger_id:d.triggerId,steps:d.steps};
   if(id){const old=await c.collection('automations').findOne({id});if(!old)throw new NotFoundException();if(old.status==='active')throw new ConflictException('Pause the automation before editing');return clean(await c.collection('automations').findOneAndUpdate({id},{$set:data},{returnDocument:'after'}));}
   const row={id:randomUUID(),...data,status:'paused',created_at:now()};await c.collection('automations').insertOne(row);return row;
  });
 }
 async automationStatus(id:string,status:string){
  if(status==='active'){
   const auto=await this.required('automations',id);
   for(const step of auto.steps??[]){
    if(step.templateId){
     const template=await this.db.collection('templates').findOne({id:step.templateId});
     if(!template)throw new BadRequestException('An email step references a missing template');
     if(!/{{\s*unsubscribe_url\s*}}/.test(String(template.html??'')))throw new BadRequestException(`Template "${template.name}" needs an {{unsubscribe_url}} link before activating`);
    }
   }
  }
  const r=await this.db.collection('automations').updateOne({id},{$set:{status}});if(!r.matchedCount)throw new NotFoundException();return {ok:true};
 }
 async automationDelete(id:string){
  return this.db.transaction(async c=>{
   const row=await c.collection('automations').findOne({id});
   if(!row)throw new NotFoundException();
   if(row.status==='active')throw new ConflictException('Pause the automation before deleting it');
   await c.collection('automations').deleteOne({id});
   await c.collection('automation_enrollments').deleteMany({automation_id:id});
   return {ok:true};
  });
 }
 async automationEnroll(id:string,contactId:string){return this.db.transaction(async c=>{const automation=await c.collection('automations').findOne({id,status:'active'});if(!automation)throw new ConflictException('Activate the automation first');const contact=await c.collection('contacts').findOne({id:contactId});if(!await eligible(c,contact))throw new BadRequestException('Choose a subscribed, eligible contact');await c.collection('automation_enrollments').updateOne({automation_id:id,contact_id:contactId},{$setOnInsert:{id:randomUUID(),automation_id:id,contact_id:contactId,steps:automation.steps,step:0,status:'active',due_at:now(),error:null,executions:0,waiting_message_id:null,created_at:now()}},{upsert:true});return {ok:true};});}
 async automationEnrollments(id:string){
  const rows=await this.db.collection('automation_enrollments').find({automation_id:id}).sort({created_at:-1}).limit(100).toArray();
  const cIds=[...new Set(rows.map(r=>r.contact_id).filter(Boolean))];
  const contacts=cIds.length?await this.db.collection('contacts').find({id:{$in:cIds}},{projection:{_id:0,id:1,email:1,first_name:1}}).toArray():[];
  const contactById=new Map(contacts.map(c=>[c.id,c]));
  return rows.map(row=>{const contact=contactById.get(row.contact_id);return {...clean(row),email:contact?.email,first_name:contact?.first_name};});
 }
 async forms(){
  const [rows,lists,subAgg,confAgg]=await Promise.all([
   this.db.collection('public_forms').find().sort({created_at:-1}).toArray(),
   this.db.collection('lists').find({},{projection:{_id:0,id:1,name:1}}).toArray(),
   this.db.collection('form_submissions').aggregate([{$group:{_id:'$form_id',total:{$sum:1}}}]).toArray(),
   this.db.collection('form_submissions').aggregate([{$match:{confirmed_at:{$ne:null}}},{$group:{_id:'$form_id',total:{$sum:1}}}]).toArray(),
  ]);
  const listById=new Map(lists.map(l=>[l.id,l.name])),subMap=new Map(subAgg.map(s=>[s._id,s.total])),confMap=new Map(confAgg.map(c=>[c._id,c.total]));
  return rows.map(row=>({...clean(row),list_name:listById.get(row.list_id),submissions:subMap.get(row.id)??0,confirmed:confMap.get(row.id)??0,url:`${config.PUBLIC_API_URL}/public/forms/${row.slug}`}));
 }
 async formSave(input:unknown,id?:string){const d=parse(formInput,input);if(!await this.db.collection('lists').findOne({id:d.listId}))throw new BadRequestException('Choose an existing list');const data={name:d.name,slug:d.slug,list_id:d.listId,kind:d.kind,status:d.status,design:d.design};if(id){const row=await this.db.collection('public_forms').findOneAndUpdate({id},{$set:data},{returnDocument:'after'});if(!row)throw new NotFoundException();return clean(row);}const row={id:randomUUID(),...data,created_at:now()};await this.db.collection('public_forms').insertOne(row);return row;}
 async formDelete(id:string){await this.db.collection('public_forms').deleteOne({id});return {ok:true};}
}
