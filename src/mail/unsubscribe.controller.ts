import { BadRequestException, Inject, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { config } from '../config';
import { Database } from '../db/database';
import { verifyContact } from './personalization';
import { recipientPage, unsubscribePage } from './recipient-page';
import { randomUUID } from 'node:crypto';
import { cmdaFeedback } from '../integrations/cmda/feedback';

@Controller('unsubscribe')
export class UnsubscribeController {
 constructor(@Inject(Database) private readonly db:Database) {}
 private check(id:string,token:string) {if(typeof token!=='string'||!verifyContact(id,token,config.UNSUBSCRIBE_SECRET)) throw new BadRequestException('Invalid unsubscribe link');}

 private async settingsBrandAndFooter():Promise<{brand:string;footer?:string}>{
  const settings=await this.db.workspaceSettings();
  const parts=[settings.company,settings.postalAddress].filter(v=>typeof v==='string'&&v.trim());
  const brand=[settings.company,settings.name].find(v=>typeof v==='string'&&v.trim()&&v!=='My workspace') as string|undefined??'CMDA Nigeria';
  return {brand,footer:parts.join(', ')||undefined};
 }

 private async page(id:string,message?:string){
  const email=(await this.db.collection('contacts').findOne({id}))?.email;
  if(!email) throw new BadRequestException('Invalid unsubscribe link');
  const {brand,footer}=await this.settingsBrandAndFooter();
  return unsubscribePage(email,message,footer,brand);
 }

 @Get(':id') @Header('Content-Type','text/html; charset=utf-8') @Header('Cache-Control','no-store')
 async confirm(@Param('id',new ParseUUIDPipe()) id:string,@Query('token') token:string){
  this.check(id,token);
  return this.page(id);
 }

 @Post(':id') @Header('Content-Type','text/html; charset=utf-8') @Header('Cache-Control','no-store')
 async unsubscribe(@Param('id',new ParseUUIDPipe()) id:string,@Query('token') token:string){
  this.check(id,token);
  await this.db.transaction(async c=>{
   const contact=await c.collection('contacts').findOneAndUpdate({id},{$set:{status:'unsubscribed'}},{returnDocument:'after'});
   if(contact) await c.collection('suppressions').updateOne({email:contact.email},{$setOnInsert:{id:contact.email,email:contact.email,reason:'unsubscribe',created_at:new Date()}},{upsert:true});
   if(contact)await cmdaFeedback(c,id,'marketing.unsubscribed',`unsubscribe:${id}:${randomUUID()}`);
  });
  const {brand}=await this.settingsBrandAndFooter();
  return recipientPage('You’re unsubscribed.',`Your preference has been saved. You won’t receive future marketing emails from ${brand}. You can close this page.`,undefined,brand);
 }
}
