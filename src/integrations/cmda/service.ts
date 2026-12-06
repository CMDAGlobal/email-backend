import { BadRequestException,ConflictException,Inject,Injectable,ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Database,MongoContext } from '../../db/database';
import { config } from '../../config';
import { MemberSync } from './schema';
import { bodyHash,signedHeaders } from './protocol';
import { enroll } from '../../product/product.service';

@Injectable()
export class CmdaService {
 private cmdaListId?:string;
 private globalListCache?:{id:string|null;expires:number};
 constructor(@Inject(Database) readonly db:Database){}
 private async globalListId(){
  const now=Date.now();
  if(this.globalListCache&&this.globalListCache.expires>now)return this.globalListCache.id;
  const list=await this.db.collection('lists').findOne({name:'CMDA Nigeria Global Network'},{projection:{_id:0,id:1}});
  const id=list?.id??null;
  this.globalListCache={id,expires:now+60000};
  return id;
 }
 private async insertReceipt(doc:{id:string;event_id:string;member_id:string;revision:number;body_hash:string;result:any;created_at:Date}){
  try{
   await this.db.collection('cmda_sync_receipts').insertOne(doc);
   return doc.result;
  }catch(error:any){
   if(error?.code===11000){
    const existing=await this.db.collection('cmda_sync_receipts').findOne({event_id:doc.event_id});
    if(existing){
     if(existing.body_hash!==doc.body_hash)throw new ConflictException('Event ID was reused with different content');
     return existing.result;
    }
   }
   throw error;
  }
 }
 private async audience(c:MongoContext){
  if(this.cmdaListId)return this.cmdaListId;
  let list=await c.collection('lists').findOne({integration:'cmda'});
  if(list){this.cmdaListId=list.id;return list.id;}
  const id=randomUUID();
  list={id,name:`CMDA members - ${id.slice(0,8)}`,description:'Members synchronized from CMDA. Eligibility follows marketing preferences and suppressions.',integration:'cmda',created_at:new Date()};
  await c.collection('lists').insertOne(list);
  const fields=[['cmda_member_id','CMDA member ID','text'],['cmda_membership_id','Membership number','text'],['cmda_full_name','CMDA full name','text'],['cmda_role','Member type','text'],['cmda_region','CMDA region','text'],['cmda_member_category','Member category','text'],['cmda_is_global','Global network member','boolean'],['cmda_paid_membership','Paid membership','boolean'],['cmda_subscription_expiry','Membership expiry','text'],['cmda_lifetime_membership','Lifetime membership','boolean'],['cmda_active','CMDA account active','boolean'],['cmda_marketing_opt_in','Marketing opt-in','boolean'],['cmda_email_notifications','Email notifications allowed','boolean'],['cmda_email_verified','Email verified','boolean']];
  for(const [key,label,type] of fields)await c.collection('custom_fields').updateOne({key},{$setOnInsert:{id:randomUUID(),key,label,type}},{upsert:true});
  const segments=[{name:'CMDA - Doctors (Nigeria membership)',rules:[{field:'fields.cmda_role',operator:'equals',value:'Doctor'},{field:'fields.cmda_is_global',operator:'equals',value:'false'},{field:'status',operator:'equals',value:'subscribed'}]},{name:'CMDA - Students opted in',rules:[{field:'fields.cmda_role',operator:'equals',value:'Student'},{field:'status',operator:'equals',value:'subscribed'}]},{name:'CMDA - Global Network opted in',rules:[{field:'fields.cmda_role',operator:'equals',value:'GlobalNetwork'},{field:'status',operator:'equals',value:'subscribed'}]}];
  for(const segment of segments)await c.collection('segments').updateOne({name:segment.name},{$setOnInsert:{id:randomUUID(),...segment,created_at:new Date()}},{upsert:true});
  this.cmdaListId=id;
  return id;
 }
 async sync(data:MemberSync){
  const receiptHash=bodyHash(data),{eventId,...business}=data,hash=bodyHash(business);
  const existingReceipt=await this.db.collection('cmda_sync_receipts').findOne({event_id:eventId});
  if(existingReceipt){
   if(existingReceipt.body_hash!==receiptHash)throw new ConflictException('Event ID was reused with different content');
   return existingReceipt.result;
  }
  const listId=await this.audience(this.db);
  const [linkPrefetch,contactPrefetch,suppressionPrefetch]=await Promise.all([
   this.db.collection('cmda_members').findOne({member_id:data.memberId}),
   this.db.collection('contacts').findOne({email:data.email}),
   this.db.collection('suppressions').findOne({email:data.email})
  ]);
  if(linkPrefetch&&data.revision<=Number(linkPrefetch.revision)){
   if(data.revision===Number(linkPrefetch.revision)&&hash!==linkPrefetch.source_hash)throw new ConflictException('Member revision was reused with different content');
   const result={accepted:true,applied:false,reason:'already_applied',memberId:data.memberId,revision:Number(linkPrefetch.revision)};
   return this.insertReceipt({id:randomUUID(),event_id:eventId,member_id:data.memberId,revision:data.revision,body_hash:receiptHash,result,created_at:new Date()});
  }
  const activeFast=data.active&&!data.banned&&!data.deleted,acknowledgedFast=Number(linkPrefetch?.local_optout_sequence??0),consentCurrentFast=acknowledgedFast===0||(data.consentFeedbackSequence>=acknowledgedFast&&!!data.consentChangedAt),allowedFast=activeFast&&data.marketingConsent&&data.emailNotifications&&consentCurrentFast,needUnsubDeleteFast=allowedFast&&acknowledgedFast>0&&data.consentFeedbackSequence>=acknowledgedFast&&!!data.consentChangedAt;
  if(linkPrefetch&&hash===linkPrefetch.source_hash&&!data.deleted&&contactPrefetch&&linkPrefetch.contact_id===contactPrefetch.id&&!needUnsubDeleteFast){
   const suppressedFast=!!suppressionPrefetch,eligibleFast=allowedFast&&!suppressedFast&&!contactPrefetch.archived_at,expectedStatus=eligibleFast?'subscribed':'unsubscribed';
   if(contactPrefetch.status===expectedStatus&&Boolean(linkPrefetch.marketing_allowed)===allowedFast&&Boolean(linkPrefetch.active)===activeFast&&!linkPrefetch.deleted){
    const nowDate=new Date(),result={accepted:true,applied:true,memberId:data.memberId,contactId:contactPrefetch.id,revision:data.revision,marketingEligible:eligibleFast};
    const gId=(data.isGlobal||data.role==='GlobalNetwork')?await this.globalListId():null;
    const ops:Promise<unknown>[]=[
     this.db.collection('cmda_members').updateOne({member_id:data.memberId},{$set:{revision:data.revision,last_synced_at:nowDate}}),
     this.db.collection('cmda_connector_state').updateOne({id:true},{$set:{last_member_sync_at:nowDate}},{upsert:true}),
     this.insertReceipt({id:randomUUID(),event_id:eventId,member_id:data.memberId,revision:data.revision,body_hash:receiptHash,result,created_at:nowDate})
    ];
    if(gId)ops.push(this.db.collection('list_members').updateOne({list_id:gId,contact_id:contactPrefetch.id},{$setOnInsert:{id:`${gId}:${contactPrefetch.id}`,list_id:gId,contact_id:contactPrefetch.id}},{upsert:true}));
    const settled=await Promise.all(ops);
    return settled[2];
   }
  }
  const globalListId=(!data.deleted&&(data.isGlobal||data.role==='GlobalNetwork'))?await this.globalListId():null;
  const result=await this.db.transaction(async c=>{
   const [receipt,link,existingContact]=await Promise.all([
    c.collection('cmda_sync_receipts').findOne({event_id:eventId}),
    c.collection('cmda_members').findOne({member_id:data.memberId}),
    c.collection('contacts').findOne({email:data.email})
   ]);
   if(receipt){
    if(receipt.body_hash!==receiptHash)throw new ConflictException('Event ID was reused with different content');
    return receipt.result;
   }
   if(link&&data.revision<=Number(link.revision)){
    if(data.revision===Number(link.revision)&&hash!==link.source_hash)throw new ConflictException('Member revision was reused with different content');
    const staleResult={accepted:true,applied:false,reason:'already_applied',memberId:data.memberId,revision:Number(link.revision)};
    await c.collection('cmda_sync_receipts').insertOne({id:randomUUID(),event_id:eventId,member_id:data.memberId,revision:data.revision,body_hash:receiptHash,result:staleResult,created_at:new Date()});
    return staleResult;
   }
   let contact=existingContact;
   if(contact&&(!link||link.contact_id!==contact.id)){
    const other=await c.collection('cmda_contact_history').findOne({contact_id:contact.id});
    if(other&&other.member_id!==data.memberId)throw new ConflictException('Email address is linked to a different CMDA member');
   }
   const old=link?(link.contact_id===contact?.id?contact:await c.collection('contacts').findOne({id:link.contact_id})):null;
   if(!contact){
    contact={id:randomUUID(),email:data.email,first_name:data.firstName,status:'unsubscribed',consent_source:'cmda-sync',fields:old?.fields??{},score:old?.score??0,archived_at:null,created_at:new Date()};
    await c.collection('contacts').insertOne(contact);
   }
   if(link&&link.contact_id!==contact.id){
    const [oldMemberships,oldTags]=await Promise.all([
     c.collection('list_members').find({contact_id:link.contact_id}).toArray(),
     c.collection('contact_tags').find({contact_id:link.contact_id}).toArray()
    ]);
    await c.collection('contacts').updateOne({id:link.contact_id},{$set:{status:'unsubscribed'}});
    for(const membership of oldMemberships)await c.collection('list_members').updateOne({list_id:membership.list_id,contact_id:contact.id},{$setOnInsert:{id:`${membership.list_id}:${contact.id}`,list_id:membership.list_id,contact_id:contact.id}},{upsert:true});
    for(const tag of oldTags)await c.collection('contact_tags').updateOne({contact_id:contact.id,tag_id:tag.tag_id},{$setOnInsert:{id:`${contact.id}:${tag.tag_id}`,contact_id:contact.id,tag_id:tag.tag_id}},{upsert:true});
    await c.collection('list_members').deleteOne({list_id:listId,contact_id:link.contact_id});
   }
   const active=data.active&&!data.banned&&!data.deleted,acknowledged=Number(link?.local_optout_sequence??0),consentCurrent=acknowledged===0||(data.consentFeedbackSequence>=acknowledged&&!!data.consentChangedAt),allowed=active&&data.marketingConsent&&data.emailNotifications&&consentCurrent;
   if(allowed&&acknowledged>0&&data.consentFeedbackSequence>=acknowledged&&data.consentChangedAt)await c.collection('suppressions').deleteOne({email:data.email,reason:'unsubscribe'});
   const suppressed=!!await c.collection('suppressions').findOne({email:data.email}),fields={...(contact.fields??{}),cmda_member_id:data.memberId,cmda_membership_id:data.membershipId,cmda_full_name:data.fullName,cmda_role:data.role,cmda_region:data.region,cmda_member_category:data.memberCategory,cmda_is_global:data.isGlobal,cmda_paid_membership:data.paidMembership,cmda_subscription_expiry:data.subscriptionExpiry,cmda_lifetime_membership:data.lifetimeMembership,cmda_email_verified:data.emailVerified,cmda_active:active,cmda_marketing_opt_in:data.marketingConsent,cmda_email_notifications:data.emailNotifications},eligible=allowed&&!suppressed&&!contact.archived_at;
   const nowDate=new Date(),syncResult={accepted:true,applied:true,memberId:data.memberId,contactId:contact.id,revision:data.revision,marketingEligible:eligible};
   const writes:Promise<unknown>[]=[
    c.collection('contacts').updateOne({id:contact.id},{$set:{first_name:data.firstName||contact.first_name,fields,status:eligible?'subscribed':'unsubscribed',consent_source:'cmda-sync',...(data.deleted?{archived_at:contact.archived_at??nowDate}: {})}}),
    c.collection('cmda_members').updateOne({member_id:data.memberId},{$set:{member_id:data.memberId,contact_id:contact.id,revision:data.revision,source_hash:hash,marketing_allowed:allowed,active,deleted:data.deleted,source_updated_at:new Date(data.sourceUpdatedAt),last_synced_at:nowDate},$setOnInsert:{id:randomUUID(),local_optout_sequence:0}},{upsert:true}),
    c.collection('cmda_contact_history').updateOne({contact_id:contact.id},{$setOnInsert:{id:randomUUID(),contact_id:contact.id,member_id:data.memberId}},{upsert:true}),
    data.deleted?c.collection('list_members').deleteOne({list_id:listId,contact_id:contact.id}):c.collection('list_members').updateOne({list_id:listId,contact_id:contact.id},{$setOnInsert:{id:`${listId}:${contact.id}`,list_id:listId,contact_id:contact.id}},{upsert:true}),
    c.collection('cmda_sync_receipts').insertOne({id:randomUUID(),event_id:eventId,member_id:data.memberId,revision:data.revision,body_hash:receiptHash,result:syncResult,created_at:nowDate})
   ];
   if(globalListId)writes.push(c.collection('list_members').updateOne({list_id:globalListId,contact_id:contact.id},{$setOnInsert:{id:`${globalListId}:${contact.id}`,list_id:globalListId,contact_id:contact.id}},{upsert:true}));
   await Promise.all(writes);
   if(eligible){
    if(!link?.marketing_allowed)await enroll(c,contact.id,'list_join',listId);
    const pending=await c.collection('cmda_pending_triggers').find({contact_id:contact.id}).toArray();
    if(pending.length){
     await c.collection('cmda_pending_triggers').deleteMany({contact_id:contact.id});
     for(const trigger of pending)await enroll(c,contact.id,trigger.trigger_type,trigger.trigger_id);
    }
   }
   return syncResult;
  });
  await this.db.collection('cmda_connector_state').updateOne({id:true},{$set:{last_member_sync_at:new Date()}},{upsert:true});
  return result;
 }
 async status(){
  const cutoffDate=new Date(Date.now()-config.CMDA_MAX_SYNC_AGE_HOURS*3600000);
  const [state,suppressions,unsubOrArchived,grouped,recent,audience]=await Promise.all([
   this.db.collection('cmda_connector_state').findOne({id:true}),
   this.db.collection('suppressions').find({},{projection:{_id:0,email:1}}).toArray(),
   this.db.collection('contacts').find({$or:[{archived_at:{$ne:null}},{status:{$ne:'subscribed'}}]},{projection:{_id:0,id:1}}).toArray(),
   this.db.collection('cmda_feedback_outbox').aggregate([{$group:{_id:'$status',total:{$sum:1}}}]).toArray(),
   this.db.collection('cmda_feedback_outbox').find({},{projection:{payload:0}}).sort({created_at:-1}).limit(30).toArray(),
   this.db.collection('lists').findOne({integration:'cmda'}),
  ]);
  const supEmails=suppressions.map(s=>s.email);
  const supContacts=supEmails.length?await this.db.collection('contacts').find({email:{$in:supEmails}},{projection:{_id:0,id:1}}).toArray():[];
  const ineligIds=[...new Set([...unsubOrArchived.map(c=>c.id),...supContacts.map(c=>c.id)])];
  const [members,eligible,stale]=await Promise.all([
   this.db.collection('cmda_members').countDocuments(),
   config.CMDA_ENABLED?this.db.collection('cmda_members').countDocuments({marketing_allowed:true,deleted:false,last_synced_at:{$gte:cutoffDate},contact_id:{$nin:ineligIds}}):Promise.resolve(0),
   this.db.collection('cmda_members').countDocuments({deleted:false,active:true,last_synced_at:{$lt:cutoffDate}})
  ]);
  return {enabled:config.CMDA_ENABLED,inboundConfigured:!!config.CMDA_SYNC_SECRET,feedbackConfigured:!!config.CMDA_FEEDBACK_URL&&!!config.CMDA_FEEDBACK_SECRET,maxSyncAgeHours:config.CMDA_MAX_SYNC_AGE_HOURS,state,members:{members,eligible,stale},outbox:grouped.map(v=>({status:v._id,total:v.total})),recent,audience};
 }
 async retry(id:string){const result=await this.db.collection('cmda_feedback_outbox').updateOne({id,status:'failed'},{$set:{status:'pending',attempts:0,next_attempt_at:new Date(),last_error:null,claim_token:null,claimed_at:null}});if(!result.matchedCount)throw new ConflictException('Only failed feedback can be retried');return {ok:true};}
 async control(action:'rescan'|'status'|'retry',memberId?:string){if(!config.CMDA_ENABLED||!config.CMDA_FEEDBACK_SECRET||!config.CMDA_FEEDBACK_URL)throw new ServiceUnavailableException('CMDA connector is not configured');const url=new URL(config.CMDA_FEEDBACK_URL);url.pathname=url.pathname.replace(/\/feedback\/?$/,'/control');if(!url.pathname.endsWith('/control'))throw new BadRequestException('Configure the CMDA feedback endpoint ending in /feedback');if(memberId&&!/^[a-f0-9]{24}$/.test(memberId))throw new BadRequestException('Invalid CMDA member ID');const body={action,...memberId?{memberId}:{}};const response=await fetch(url,{method:'POST',headers:signedHeaders(config.CMDA_FEEDBACK_SECRET,body),body:JSON.stringify(body),signal:AbortSignal.timeout(15000),redirect:'error'});if(!response.ok)throw new ServiceUnavailableException(`CMDA control request failed (${response.status})`);return response.json();}
 async rescan(){await this.control('rescan');return {ok:true,message:'CMDA reconciliation has been requested'};}
}
