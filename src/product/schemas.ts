import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { hasForbiddenPayload } from '../api/security';
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_TOTAL_BYTES, normalizeBase64, normalizeContentType, sanitizeAttachmentFilename } from '../mail/mime';
export const name=z.string().trim().min(1).max(200);
export const subject=z.string().trim().min(1).max(500).refine(s=>!/[\r\n]/.test(s),'Subject must be a single line');
export const rule=z.object({field:z.string().regex(/^(email|first_name|status|score|tag|days_since_open|days_since_click|days_since_delivery|fields\.[a-zA-Z][a-zA-Z0-9_]*)$/),operator:z.enum(['equals','not_equals','contains','not_contains','greater_than','less_than']),value:z.string().max(200)});
export const rules=z.array(rule).max(20);
export type Rule=z.infer<typeof rule>;
export const safeFieldKey=z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/,'Invalid custom field key').refine(k=>!['__proto__','constructor','prototype'].includes(k),'Reserved key');
export const scalarFieldValue=z.union([z.string().max(2000),z.number().finite(),z.boolean(),z.null()]);
export const safeVariableKey=z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/,'Invalid variable key').refine(k=>!['__proto__','constructor','prototype'].includes(k),'Reserved key');
export const scalarVariableValue=z.union([z.string().max(10000),z.number().finite(),z.boolean(),z.null()]);
export const safeDesignRecord=z.record(z.string(),z.unknown()).refine(v=>!hasForbiddenPayload(v),'Unsafe design object');
export const contactInput=z.object({email:z.email().max(320).transform(s=>s.toLowerCase()),firstName:z.string().max(200).default(''),consentSource:name,fields:z.record(safeFieldKey,scalarFieldValue).default({}),score:z.number().int().min(-100000).max(100000).default(0),listIds:z.array(z.uuid()).max(100).default([]),tagIds:z.array(z.uuid()).max(100).default([])});
export const campaignInput=z.object({name,subject,html:z.string().min(1).max(500000),listId:z.union([z.uuid(),z.literal('')]).nullable().default(null).transform(v=>v||null),listIds:z.array(z.uuid()).max(50).optional(),segmentId:z.uuid().nullable().default(null),tagId:z.uuid().nullable().default(null),previewText:z.string().max(200).default(''),design:safeDesignRecord.default({}),trackingEnabled:z.boolean().default(true),trackClicks:z.boolean().default(true)});
export const templateInput=z.object({name,subject,html:z.string().min(1).max(500000),design:safeDesignRecord.default({})});
export const step=z.object({id:z.uuid(),type:z.enum(['email','delay','tag','score','condition','end']),templateId:z.uuid().optional(),tagId:z.uuid().optional(),minutes:z.number().int().min(1).max(525600).optional(),points:z.number().int().min(-1000).max(1000).optional(),rule:rule.optional(),yes:z.uuid().optional(),no:z.uuid().optional()});
export const automationInput=z.object({name,triggerType:z.enum(['manual','list_join','form_submitted','tag_added']),triggerId:z.uuid().nullable().default(null),steps:z.array(step).min(1).max(100)}).superRefine((a,ctx)=>{
 const ids=new Set(a.steps.map(s=>s.id));
 if(ids.size!==a.steps.length)ctx.addIssue({code:'custom',message:'Step IDs must be unique'});
 if(a.triggerType!=='manual'&&!a.triggerId)ctx.addIssue({code:'custom',message:'Choose a trigger source'});
 for(const s of a.steps){
  if((s.type==='email'&&!s.templateId)||(s.type==='tag'&&!s.tagId)||(s.type==='delay'&&!s.minutes)||(s.type==='score'&&s.points===undefined)||(s.type==='condition'&&!s.rule))ctx.addIssue({code:'custom',message:`Incomplete ${s.type} step`});
  if(s.type==='condition'&&[s.yes,s.no].some(id=>id&&!ids.has(id)))ctx.addIssue({code:'custom',message:'Branch target does not exist'});
 }
});
export type Step=z.infer<typeof step>;
export const formInput=z.object({name,slug:z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100),listId:z.uuid(),kind:z.enum(['form','page']),status:z.enum(['draft','published']),design:z.object({heading:name,body:z.string().max(4000),button:name,color:z.string().regex(/^#[a-fA-F0-9]{6}$/),firstName:z.boolean().default(true),consentText:z.string().min(5).max(500)})});
export const settingsInput=z.object({name,company:z.string().max(200),postalAddress:z.string().max(1000),timezone:z.string().max(100).refine(v=>{try{new Intl.DateTimeFormat('en',{timeZone:v});return true;}catch{return false;}},'Invalid timezone'),replyTo:z.union([z.literal(''),z.email()]),trackingEnabled:z.boolean()});
export const attachmentInput=z.object({filename:z.string().trim().min(1).max(200),contentType:z.string().trim().min(3).max(120).refine(v=>/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(v),'Invalid MIME contentType'),content:z.string().min(4).max(7500000)}).transform((att,ctx)=>{const normalized=normalizeBase64(att.content);if(!normalized){ctx.addIssue({code:'custom',path:['content'],message:'Attachment content must be valid non-empty base64'});return z.NEVER;}if(normalized.bytes>MAX_ATTACHMENT_TOTAL_BYTES){ctx.addIssue({code:'custom',path:['content'],message:`Attachment exceeds ${MAX_ATTACHMENT_TOTAL_BYTES} bytes`});return z.NEVER;}return {filename:sanitizeAttachmentFilename(att.filename),contentType:normalizeContentType(att.contentType),content:normalized.base64};});
export const transactionalInput=z.object({to:z.email().transform(s=>s.toLowerCase()),subject,html:z.string().min(1).max(500000),variables:z.record(safeVariableKey,scalarVariableValue).default({}),attachments:z.array(attachmentInput).max(MAX_ATTACHMENTS).default([]),idempotencyKey:z.string().min(8).max(100).regex(/^[a-zA-Z0-9_-]+$/)}).superRefine((d,ctx)=>{const total=d.attachments.reduce((sum,a)=>sum+(normalizeBase64(a.content)?.bytes??0),0);if(total>MAX_ATTACHMENT_TOTAL_BYTES)ctx.addIssue({code:'custom',path:['attachments'],message:`Total attachments exceed ${MAX_ATTACHMENT_TOTAL_BYTES} bytes`});});
export function parse<T>(schema:z.ZodType<T>,input:unknown):T {const result=schema.safeParse(input);if(!result.success)throw new BadRequestException(result.error.issues.map(i=>`${i.path.join('.')}: ${i.message}`).join('; '));return result.data;}
