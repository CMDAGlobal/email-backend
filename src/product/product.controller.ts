import { BadRequestException,Body,Controller,Delete,Get,Header,Inject,Param,ParseUUIDPipe,Patch,Post,Query,UseGuards } from '@nestjs/common';
import { existsSync,mkdirSync,readdirSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config';
import { ApiKeyGuard } from '../api/auth.guard';
import { hasValidImageSignature } from '../api/security';
import { ProductService } from './product.service';
import { name,parse,rules } from './schemas';
import { importBody,inspectImport } from './import-mapping';
const uuid=new ParseUUIDPipe();
const idSchema=z.object({id:z.uuid()});
@Controller('api/v1/manage') @UseGuards(ApiKeyGuard)
export class ProductController {
 constructor(@Inject(ProductService) private readonly service:ProductService){}
 @Get('activity') async activity(@Query('contactId') contactId?:string){
  if(contactId&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contactId))throw new BadRequestException('Invalid contact');
  if(contactId){
   const messages=await this.service.db.collection('messages').find({contact_id:contactId},{projection:{_id:0,id:1,contact_id:1,subject:1}}).toArray();
   if(!messages.length)return [];
   const events=await this.service.db.collection('email_events').find({message_id:{$in:messages.map(m=>m.id)}},{projection:{_id:0,type:1,created_at:1,message_id:1}}).sort({created_at:-1}).limit(30).toArray();
   const contact=await this.service.db.collection('contacts').findOne({id:contactId},{projection:{_id:0,id:1,email:1}});
   const msgById=new Map(messages.map(m=>[m.id,m]));
   return events.map(event=>({type:event.type,created_at:event.created_at,email:contact?.email,subject:msgById.get(event.message_id)?.subject}));
  }
  const events=await this.service.db.collection('email_events').find({},{projection:{_id:0,type:1,created_at:1,message_id:1}}).sort({created_at:-1}).limit(30).toArray();
  if(!events.length)return [];
  const msgIds=[...new Set(events.map(e=>e.message_id).filter(Boolean))];
  const messages=msgIds.length?await this.service.db.collection('messages').find({id:{$in:msgIds}},{projection:{_id:0,id:1,contact_id:1,subject:1}}).toArray():[];
  const contactIds=[...new Set(messages.map(m=>m.contact_id).filter(Boolean))];
  const contacts=contactIds.length?await this.service.db.collection('contacts').find({id:{$in:contactIds}},{projection:{_id:0,id:1,email:1}}).toArray():[];
  const msgById=new Map(messages.map(m=>[m.id,m])),emailById=new Map(contacts.map(c=>[c.id,c.email]));
  return events.map(event=>{const msg=msgById.get(event.message_id);return {type:event.type,created_at:event.created_at,email:msg?emailById.get(msg.contact_id):undefined,subject:msg?.subject};});
 }
 @Get('contacts') contacts(@Query() q:unknown){return this.service.contacts(parse(z.object({search:z.string().max(200).default(''),status:z.enum(['all','subscribed','unsubscribed']).default('all'),listId:z.uuid().optional(),tagId:z.uuid().optional(),segmentId:z.uuid().optional(),sort:z.enum(['newest','oldest','score_desc','score_asc','name']).default('newest'),page:z.coerce.number().int().min(1).default(1),pageSize:z.coerce.number().int().min(1).max(100).default(25)}),q));}
 @Post('contacts') contactCreate(@Body() d:unknown){return this.service.saveContactInput(d);}
 @Patch('contacts/:id') contactEdit(@Param('id',uuid) id:string,@Body() d:unknown){return this.service.saveContactInput(d,id);}
 @Delete('contacts/:id') archive(@Param('id',uuid) id:string){return this.service.archiveContact(id);}
 @Post('contacts/bulk') bulk(@Body() d:unknown){
  const bulkFilter=z.object({search:z.string().max(200).default(''),status:z.enum(['all','subscribed','unsubscribed']).default('all'),listId:z.uuid().optional(),tagId:z.uuid().optional(),segmentId:z.uuid().optional()}).optional();
  const v=parse(z.object({
   ids:z.array(z.uuid()).max(500).default([]),
   selectAllMatching:z.boolean().optional(),
   filter:bulkFilter,
   action:z.enum(['archive','list','remove_list','tag','remove_tag','subscribe','unsubscribe']),
   targetId:z.uuid().optional()
  }).refine(v=>['archive','subscribe','unsubscribe'].includes(v.action)||!!v.targetId,'Choose a destination').refine(v=>v.selectAllMatching||v.ids.length>0,'Choose at least one contact'),d);
  if(v.selectAllMatching)return this.service.bulkContactsByFilter(v.filter??{search:'',status:'all'},v.action,v.targetId);
  return this.service.bulkContacts(v.ids,v.action,v.targetId);
 }
 @Post('contacts/:id/unsubscribe') unsubscribe(@Param('id',uuid) id:string){return this.service.unsubscribeContact(id);}
 @Post('contacts/import') import(@Body() d:unknown){return this.service.importContacts(parse(importBody,d));}
 @Post('contacts/import/inspect') inspect(@Body() d:unknown){return inspectImport(parse(z.object({csv:z.string().max(900000)}),d).csv);}
 @Get('lists') lists(){return this.service.lists();}
 @Post('lists') listCreate(@Body() d:unknown){return this.service.listSave(parse(z.object({name,description:z.string().max(1000).default('')}),d));}
 @Patch('lists/:id') listEdit(@Param('id',uuid) id:string,@Body() d:unknown){return this.service.listSave(parse(z.object({name,description:z.string().max(1000).default('')}),d),id);}
 @Delete('lists/:id') listDelete(@Param('id',uuid) id:string){return this.service.listDelete(id);}
 @Get('tags') tags(){return this.service.tags();}
 @Post('tags') tagCreate(@Body() d:unknown){return this.service.tagSave(parse(z.object({name,color:z.string().regex(/^#[a-fA-F0-9]{6}$/)}),d));}
 @Patch('tags/:id') tagEdit(@Param('id',uuid) id:string,@Body() d:unknown){return this.service.tagSave(parse(z.object({name,color:z.string().regex(/^#[a-fA-F0-9]{6}$/)}),d),id);}
 @Delete('tags/:id') tagDelete(@Param('id',uuid) id:string){return this.service.tagDelete(id);}
 @Get('fields') fields(){return this.service.fields();}
 @Post('fields') fieldCreate(@Body() d:unknown){return this.service.fieldSave(parse(z.object({key:z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),label:name,type:z.enum(['text','number','date','boolean'])}),d));}
 @Get('segments') segments(){return this.service.segments();}
 @Post('segments/preview') preview(@Body() d:unknown){return this.service.segmentPreview(parse(z.object({rules}),d).rules);}
 @Post('segments') segmentCreate(@Body() d:unknown){return this.service.segmentSave(parse(z.object({name,rules}),d));}
 @Patch('segments/:id') segmentEdit(@Param('id',uuid) id:string,@Body() d:unknown){return this.service.segmentSave(parse(z.object({name,rules}),d),id);}
 @Delete('segments/:id') segmentDelete(@Param('id',uuid) id:string){return this.service.segmentDelete(id);}
 @Get('templates') templates(){return this.service.templates();}
 @Post('templates') templateCreate(@Body() d:unknown){return this.service.templateSave(d);}
 @Patch('templates/:id') templateEdit(@Param('id',uuid) id:string,@Body() d:unknown){return this.service.templateSave(d,id);}
 @Delete('templates/:id') templateDelete(@Param('id',uuid) id:string){return this.service.templateDelete(id);}
 @Get('campaigns') campaigns(){return this.service.campaigns();}
 @Post('campaigns') campaignCreate(@Body() d:unknown){return this.service.campaignSave(d);}
 @Post('campaigns/audience-preview') audiencePreview(@Body() d:unknown){const v=parse(z.object({listIds:z.array(z.uuid()).max(50).default([]),segmentId:z.uuid().nullable().default(null),tagId:z.uuid().nullable().default(null)}),d);return this.service.campaignAudiencePreview(v.listIds,v.segmentId,v.tagId);}
 @Patch('campaigns/:id') campaignEdit(@Param('id',uuid) id:string,@Body() d:unknown){return this.service.campaignSave(d,id);}
 @Get('campaigns/:id/audience') audience(@Param('id',uuid) id:string){return this.service.campaignAudience(id);}
 @Get('campaigns/:id/messages') campaignMessages(@Param('id',uuid) id:string){return this.service.campaignMessages(id);}
 @Post('campaigns/:id/duplicate') duplicate(@Param('id',uuid) id:string){return this.service.campaignDuplicate(id);}
 @Post('campaigns/:id/action') action(@Param('id',uuid) id:string,@Body() d:unknown){const v=parse(z.object({action:z.enum(['send','schedule','pause','resume','cancel']),scheduledAt:z.iso.datetime().optional()}),d);return this.service.campaignAction(id,v.action,v.scheduledAt);}
 @Delete('campaigns/:id') campaignDelete(@Param('id',uuid) id:string){return this.service.campaignDelete(id);}
 @Get('reports') reports(@Query('days') days:unknown){return this.service.reports(parse(z.coerce.number().int().min(1).max(365).default(30),days));}
 @Get('reports/export') @Header('Content-Type','text/csv; charset=utf-8') @Header('Content-Disposition','attachment; filename="dispatch-report.csv"') reportCsv(@Query('days') days:unknown){return this.service.reportCsv(parse(z.coerce.number().int().min(1).max(365).default(30),days));}
 @Get('suppressions') suppressions(){return this.service.suppressions();}
 @Post('suppressions') async suppress(@Body() d:unknown){const v=parse(z.object({email:z.email(),reason:name.refine(s=>!['bounce','complaint','unsubscribe'].includes(s.toLowerCase()),'Reserved suppression reason')}),d),email=v.email.toLowerCase();await this.service.db.collection('suppressions').updateOne({email},{$setOnInsert:{id:email,email,reason:v.reason,created_at:new Date()}},{upsert:true});return {ok:true};}
 @Post('suppressions/remove') unsuppress(@Body() d:unknown){return this.service.unsuppress(parse(z.object({email:z.email()}),d).email);}
 @Get('settings') settings(){return this.service.settings();}
 @Patch('settings') settingsSave(@Body() d:unknown){return this.service.settingsSave(d);}
 @Get('keys') keys(){return this.service.keys();}
 @Post('keys') keyCreate(@Body() d:unknown){return this.service.keyCreate(parse(z.object({name}),d).name);}
 @Delete('keys/:id') keyRevoke(@Param('id',uuid) id:string){return this.service.keyRevoke(id);}
 @Get('transactional') transactional(){return this.service.transactionals();}
 @Post('transactional/send') transactionalSend(@Body() d:unknown){return this.service.transactional(d,'admin');}
 @Post('test-send') testSend(@Body() d:unknown){return this.service.transactional(d,'admin-test','test');}
 @Post('domains') domains(@Body() d:unknown){const v=parse(z.object({domain:z.string().toLowerCase().regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/).max(253),create:z.boolean().default(false)}),d);return this.service.identities(v.domain,v.create);}
 @Get('automations') automations(){return this.service.automations();}
 @Post('automations') automationCreate(@Body() d:unknown){return this.service.automationSave(d);}
 @Patch('automations/:id') automationEdit(@Param('id',uuid) id:string,@Body() d:unknown){return this.service.automationSave(d,id);}
 @Post('automations/:id/status') automationStatus(@Param('id',uuid) id:string,@Body() d:unknown){return this.service.automationStatus(id,parse(z.object({status:z.enum(['active','paused'])}),d).status);}
 @Post('automations/:id/enroll') automationEnroll(@Param('id',uuid) id:string,@Body() d:unknown){return this.service.automationEnroll(id,parse(z.object({contactId:z.uuid()}),d).contactId);}
 @Get('automations/:id/enrollments') automationEnrollments(@Param('id',uuid) id:string){return this.service.automationEnrollments(id);}
 @Delete('automations/:id') automationDelete(@Param('id',uuid) id:string){return this.service.automationDelete(id);}
 @Get('media') async media(){
  const items=new Map<string,{name:string;url:string;source:'uploaded'|'template';created_at?:string}>();
  const dbFiles=await this.service.db.collection('media_files').find({},{projection:{_id:0,name:1,created_at:1}}).sort({created_at:-1}).toArray();
  for(const f of dbFiles)if(f?.name)items.set(f.name,{name:f.name,url:`${config.PUBLIC_API_URL}/media/images/${f.name}`,source:'uploaded',created_at:f.created_at?new Date(f.created_at).toISOString():undefined});
  for(const dir of [join(process.cwd(),'web','media','images'),join(__dirname,'..','web','media','images')]){
   if(!existsSync(dir))continue;
   try{
    for(const file of readdirSync(dir)){
     if(!/\.(png|jpe?g|gif|webp)$/i.test(file)||items.has(file))continue;
     items.set(file,{name:file,url:`${config.PUBLIC_API_URL}/media/images/${file}`,source:'template'});
    }
   }catch{}
  }
  return [...items.values()];
 }
 @Post('media/upload') async uploadMedia(@Body() d:unknown){const v=parse(z.object({filename:z.string().min(1).max(200),dataUrl:z.string().max(8000000)}),d);const m=v.dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i);if(!m)throw new BadRequestException('Only PNG, JPEG, GIF, and WebP images are supported');const mime=m[1].toLowerCase()==='image/jpg'?'image/jpeg':m[1].toLowerCase(),ext=mime.split('/')[1]==='jpeg'?'jpg':mime.split('/')[1],buf=Buffer.from(m[2],'base64');if(!buf.length||buf.length>5*1024*1024)throw new BadRequestException('Image must be 5 MB or smaller');if(!hasValidImageSignature(mime,buf))throw new BadRequestException('Image file content does not match its declared format');const base=v.filename.replace(/\.[^.]+$/,'').toLowerCase().replace(/[^a-z0-9_-]+/g,'_').replace(/^_+|_+$/g,'').slice(0,60)||'image',name=`${base}_${randomBytes(4).toString('hex')}.${ext}`;for(const dir of [join(process.cwd(),'web','media','images'),join(__dirname,'..','web','media','images')]){try{mkdirSync(dir,{recursive:true});writeFileSync(join(dir,name),buf);}catch{}}await this.service.db.collection('media_files').updateOne({name},{$set:{name,mime,size:buf.length,data:buf,created_at:new Date()}},{upsert:true});return {url:`${config.PUBLIC_API_URL}/media/images/${name}`,name};}
 @Get('forms') forms(){return this.service.forms();}
 @Post('forms') formCreate(@Body() d:unknown){return this.service.formSave(d);}
 @Patch('forms/:id') formEdit(@Param('id',uuid) id:string,@Body() d:unknown){return this.service.formSave(d,id);}
 @Delete('forms/:id') formDelete(@Param('id',uuid) id:string){return this.service.formDelete(id);}
}
