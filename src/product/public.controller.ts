import { BadRequestException,Body,Controller,Get,Header,HttpException,Inject,NotFoundException,Param,Post,Query,Req,Res } from '@nestjs/common';
import { Request,Response } from 'express';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { Database } from '../db/database';
import { config } from '../config';
import { escapeHtml,verifyContact } from '../mail/personalization';
import { enroll } from './product.service';
import { parse } from './schemas';
import { cmdaFeedback } from '../integrations/cmda/feedback';

const e=escapeHtml;

interface FormFieldDef {
 key:string;
 label:string;
 type:'text'|'number'|'date'|'boolean';
 required?:boolean;
 placeholder?:string;
}

interface FormDesignDoc {
 heading:string;
 body:string;
 button:string;
 color?:string;
 firstName?:boolean;
 consentText:string;
 eyebrow?:string;
 heroImage?:string;
 highlights?:string[];
 customFields?:FormFieldDef[];
 successHeading?:string;
 successBody?:string;
 redirectUrl?:string;
 footerNote?:string;
 showLogo?:boolean;
}

function safeColor(color?:string){
 return color&&/^#[a-fA-F0-9]{6}$/.test(color)?color:'#7a255d';
}

function safeHref(raw?:string):string{
 if(!raw||typeof raw!=='string')return '';
 const trimmed=raw.trim();
 if(!trimmed)return '';
 try{
  const u=new URL(trimmed);
  return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';
 }catch{
  return '';
 }
}

function safeImgSrc(raw?:string):string{
 if(!raw||typeof raw!=='string')return '';
 const trimmed=raw.trim();
 if(/^\/media\/images\/[a-z0-9_.-]{1,180}\.(png|jpg|jpeg|gif|webp)$/i.test(trimmed)&&!trimmed.includes('..'))return trimmed;
 return safeHref(trimmed);
}

function renderParagraphs(text:string):string{
 return String(text??'')
  .split(/\r?\n\s*\r?\n/)
  .map(p=>p.trim())
  .filter(Boolean)
  .map(p=>`<p class="lead">${e(p).replace(/\r?\n/g,'<br>')}</p>`)
  .join('');
}

function renderCustomFieldInputs(fields:FormFieldDef[]):string{
 return fields.map(field=>{
  const inputName=`cf_${e(field.key)}`;
  const req=field.required?' required':'';
  const reqMark=field.required?' <span class="req" aria-hidden="true">*</span>':'';
  const ph=field.placeholder?` placeholder="${e(field.placeholder)}"`:'';
  if(field.type==='boolean'){
   return `<label class="check-row"><input type="checkbox" name="${inputName}" value="yes"${req}><span>${e(field.label)}${reqMark}</span></label>`;
  }
  if(field.type==='number'){
   return `<label class="field"><span>${e(field.label)}${reqMark}</span><input name="${inputName}" type="number" step="any"${ph}${req}></label>`;
  }
  if(field.type==='date'){
   return `<label class="field"><span>${e(field.label)}${reqMark}</span><input name="${inputName}" type="date"${req}></label>`;
  }
  return `<label class="field"><span>${e(field.label)}${reqMark}</span><input name="${inputName}" type="text" maxlength="500"${ph}${req}></label>`;
 }).join('');
}

function renderFormInputs(d:FormDesignDoc,embed:boolean):string{
 const fields=Array.isArray(d.customFields)?d.customFields:[];
 const action=embed?' action="?embed=1"':'';
 const footerNote=d.footerNote?.trim()||'We’ll send a link to confirm your subscription. Unsubscribe anytime.';
 return `<form method="post"${action}>${
  d.firstName!==false?'<label class="field"><span>First name</span><input name="firstName" maxlength="200" autocomplete="given-name" placeholder="e.g. Dr. Ada"></label>':''
 }<label class="field"><span>Email address <span class="req" aria-hidden="true">*</span></span><input name="email" type="email" maxlength="320" required autocomplete="email" placeholder="you@example.com"></label>${
  renderCustomFieldInputs(fields)
 }<label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label><label class="check-row consent"><input type="checkbox" name="consent" value="yes" required><span>${e(d.consentText)}</span></label><button type="submit">${e(d.button)}</button><small class="note">${e(footerNote)}</small></form>`;
}

function baseStyles(accent:string,embed:boolean):string{
 return `*,*::before,*::after{box-sizing:border-box}
body{margin:0;background:${embed?'transparent':'#f4f4f6'};color:#1d2758;font:16px/1.6 'Tw Cen MT','Jost',system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
.stack{height:6px;background:linear-gradient(135deg,#512a47 0% 24%,#663158 24% 48%,#994279 48% 66%,#117e45 66% 84%,#306b41 84% 100%)}
.brand{margin-bottom:22px}.brand img{height:48px;width:auto;display:block;max-width:100%}
.eyebrow{display:inline-block;font-size:11px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:${accent};background:${accent}14;border:1px solid ${accent}30;padding:4px 10px;border-radius:999px;margin-bottom:14px}
h1{font-size:30px;line-height:1.18;margin:0 0 14px;color:#141c44;letter-spacing:-.02em}
p{margin:0 0 14px;color:#334155}
.lead{font-size:16px;line-height:1.68;color:#334155}
.hero-img{width:100%;max-height:300px;object-fit:cover;display:block;border-radius:12px;margin:0 0 20px;border:1px solid #e2e6ee}
.card-hero{width:100%;max-height:220px;object-fit:cover;display:block}
.highlights{list-style:none;padding:0;margin:18px 0 22px;display:grid;gap:10px}
.highlights li{display:flex;align-items:flex-start;gap:10px;font-size:15px;color:#1e293b;line-height:1.5}
.highlights li::before{content:'✓';flex:none;width:21px;height:21px;border-radius:50%;display:grid;place-items:center;font-size:12px;font-weight:700;color:${accent};background:${accent}16;margin-top:2px}
.field{display:block;margin-bottom:14px}
.field>span{display:block;font-size:13px;font-weight:600;color:#1d2758;margin-bottom:6px}
.req{color:${accent}}
input:not([type=checkbox]){width:100%;padding:11px 13px;border:1px solid #cbd5e1;border-radius:9px;font:inherit;font-size:15px;color:#0f172a;background:#fff;transition:border-color .15s,box-shadow .15s}
input:not([type=checkbox]):focus{outline:none;border-color:${accent};box-shadow:0 0 0 3px ${accent}24}
.check-row{display:flex;align-items:flex-start;gap:10px;font-size:13px;line-height:1.5;color:#475569;margin:14px 0;cursor:pointer}
.check-row input{width:16px;height:16px;margin-top:3px;flex:none;accent-color:${accent}}
.hp{position:absolute!important;left:-9999px!important;width:1px;height:1px;overflow:hidden}
button,.cta-btn{display:inline-flex;align-items:center;justify-content:center;width:100%;padding:13px 18px;border:0;border-radius:9px;background:${accent};color:#fff;font:inherit;font-size:15px;font-weight:600;text-decoration:none;cursor:pointer;margin-top:4px;transition:filter .15s}
button:hover,.cta-btn:hover{filter:brightness(.93)}
.note{display:block;color:#64748b;font-size:12px;line-height:1.55;margin-top:12px}
a{color:${accent}}
main.card{max-width:${embed?'100%':'520px'};margin:${embed?'0':'7vh auto'};background:#fff;border:1px solid #e2e3ea;border-radius:${embed?'14px':'18px'};overflow:hidden;box-shadow:${embed?'none':'0 14px 38px rgba(29,39,88,.1)'}}
main.card .body{padding:${embed?'26px 24px':'34px 36px'}}
.lp-shell{min-height:100vh;background:radial-gradient(circle at 12% 0%,${accent}14 0%,transparent 48%),#f6f7fb}
.lp-wrap{max-width:1040px;margin:0 auto;padding:48px 24px 64px;display:grid;grid-template-columns:minmax(0,1.15fr) minmax(320px,.85fr);gap:44px;align-items:start}
.lp-story h1{font-size:clamp(30px,4vw,44px);line-height:1.12;margin-bottom:18px}
.lp-story .lead{font-size:17px}
.lp-story .hero-img{max-height:360px;margin:22px 0;box-shadow:0 12px 30px rgba(20,28,68,.08)}
.lp-card{background:#fff;border:1px solid #e2e3ea;border-radius:18px;overflow:hidden;box-shadow:0 18px 44px rgba(20,28,68,.1);position:sticky;top:28px}
.lp-card-body{padding:28px 30px}
.lp-card-head{font-size:18px;font-weight:700;margin:0 0 6px;color:#141c44}
.lp-card-sub{font-size:13px;color:#64748b;margin:0 0 18px}
.lp-footer{max-width:1040px;margin:0 auto;padding:0 24px 36px;font-size:12px;color:#64748b;border-top:1px solid #e2e6ee;padding-top:18px}
@media(max-width:820px){.lp-wrap{grid-template-columns:1fr;padding:28px 18px 40px;gap:26px}.lp-card{position:static}}
@media(max-width:600px){main.card{margin:${embed?'0':'18px'}}main.card .body{padding:22px 20px}.lp-card-body{padding:22px 20px}}`;
}

function page(title:string,content:string,color='#7a255d',opts:{embed?:boolean;showLogo?:boolean;cardHero?:string;heroAlt?:string}={}){
 const accent=safeColor(color);
 const embed=!!opts.embed;
 const showLogo=opts.showLogo!==false;
 const hero=opts.cardHero?`<img class="card-hero" src="${e(opts.cardHero)}" alt="${e(opts.heroAlt??title)}">`:'';
 const logo=showLogo?'<div class="brand"><img src="/media/images/cmda_nigeria_full_logo.png" alt="Christian Medical and Dental Association of Nigeria (CMDA Nigeria)"></div>':'';
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" type="image/png" href="/media/images/cmda_favicon.png"><title>${e(title)} · CMDA Nigeria</title><style>${baseStyles(accent,embed)}</style></head><body><main class="card"><div class="stack"></div>${hero}<div class="body">${logo}${content}</div></main></body></html>`;
}

function landingPage(title:string,d:FormDesignDoc){
 const accent=safeColor(d.color);
 const heroSrc=safeImgSrc(d.heroImage);
 const highlights=(Array.isArray(d.highlights)?d.highlights:[]).map(h=>String(h).trim()).filter(Boolean);
 const showLogo=d.showLogo!==false;
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" type="image/png" href="/media/images/cmda_favicon.png"><title>${e(title)} · CMDA Nigeria</title><style>${baseStyles(accent,false)}</style></head><body><div class="lp-shell"><div class="stack"></div><div class="lp-wrap"><section class="lp-story">${
  showLogo?'<div class="brand"><img src="/media/images/cmda_nigeria_full_logo.png" alt="Christian Medical and Dental Association of Nigeria (CMDA Nigeria)"></div>':''
 }${d.eyebrow?`<span class="eyebrow">${e(d.eyebrow)}</span>`:''}<h1>${e(d.heading)}</h1>${
  renderParagraphs(d.body)
 }${heroSrc?`<img class="hero-img" src="${e(heroSrc)}" alt="${e(d.heading)}">`:''}${
  highlights.length?`<ul class="highlights">${highlights.map(h=>`<li><span>${e(h)}</span></li>`).join('')}</ul>`:''
 }</section><aside class="lp-card"><div class="stack"></div><div class="lp-card-body"><h2 class="lp-card-head">Subscribe now</h2><p class="lp-card-sub">Takes less than a minute. Double opt-in email confirmation included.</p>${renderFormInputs(d,false)}</div></aside></div><footer class="lp-footer">Christian Medical and Dental Association of Nigeria (CMDA Nigeria) · Your email is used solely according to your selected consent.</footer></div></body></html>`;
}

function renderConfirmationEmail(formName:string,confirmUrl:string,color?:string){
 const accent=safeColor(color);
 const logoUrl=`${config.PUBLIC_API_URL}/media/images/cmda_nigeria_full_logo.png`;
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:24px 12px;background:#f4f4f6;font-family:'Tw Cen MT',Arial,sans-serif;color:#1d2758"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center"><table role="presentation" width="560" cellspacing="0" cellpadding="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid #e2e3ea;border-radius:12px;overflow:hidden"><tr><td style="padding:28px 32px 12px"><img src="${e(logoUrl)}" alt="CMDA Nigeria" style="height:44px;width:auto;display:block"></td></tr><tr><td style="padding:12px 32px 28px"><h1 style="margin:0 0 12px;font-size:24px;line-height:1.25;color:#141c44">Confirm your subscription</h1><p style="margin:0 0 18px;font-size:15px;line-height:1.65;color:#334155">You requested to join <strong>${e(formName)}</strong>. Please confirm your email address using the button below to complete your signup.</p><p style="margin:0 0 22px"><a href="${e(confirmUrl)}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:8px">Confirm email address</a></p><p style="margin:0 0 10px;font-size:12px;line-height:1.6;color:#64748b">Or copy and paste this link into your browser:<br><a href="${e(confirmUrl)}" style="color:${accent};word-break:break-all">${e(confirmUrl)}</a></p><p style="margin:0;font-size:12px;color:#64748b">This link expires in 24 hours. If you did not request this, you can safely ignore this email.</p></td></tr></table></td></tr></table></body></html>`;
}

function parseSubmittedCustomFields(rawInput:unknown,defs:FormFieldDef[]):Record<string,string|number|boolean>{
 const record=rawInput&&typeof rawInput==='object'?(rawInput as Record<string,unknown>):{};
 const out:Record<string,string|number|boolean>={};
 for(const field of defs){
  const raw=record[`cf_${field.key}`];
  const str=typeof raw==='string'?raw.trim():'';
  if(field.type==='boolean'){
   const checked=str==='yes'||str==='true'||str==='1'||str==='on';
   if(field.required&&!checked)throw new BadRequestException(`${field.label} is required`);
   if(checked)out[field.key]=true;
   continue;
  }
  if(!str){
   if(field.required)throw new BadRequestException(`${field.label} is required`);
   continue;
  }
  if(field.type==='number'){
   const n=Number(str);
   if(!Number.isFinite(n))throw new BadRequestException(`${field.label} must be a valid number`);
   out[field.key]=n;
  }else if(field.type==='date'){
   if(!/^\d{4}-\d{2}-\d{2}$/.test(str))throw new BadRequestException(`${field.label} must be a valid date (YYYY-MM-DD)`);
   out[field.key]=str;
  }else{
   if(str.length>500)throw new BadRequestException(`${field.label} must be 500 characters or fewer`);
   out[field.key]=str;
  }
 }
 return out;
}

@Controller()
export class PublicController {
 constructor(@Inject(Database) private readonly db:Database){}

 @Get('public/forms/:slug') @Header('Content-Type','text/html; charset=utf-8')
 async form(@Param('slug') slug:string,@Query('embed') embedParam?:string){
  if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)||slug.length>100)throw new NotFoundException();
  const f=await this.db.collection('public_forms').findOne({slug,status:'published'});
  if(!f)throw new NotFoundException();
  const d=(f.design??{}) as FormDesignDoc;
  const embed=embedParam==='1'||embedParam==='true';
  if(f.kind==='page'&&!embed){
   return landingPage(d.heading||f.name,d);
  }
  const heroSrc=safeImgSrc(d.heroImage);
  const highlights=(Array.isArray(d.highlights)?d.highlights:[]).map(h=>String(h).trim()).filter(Boolean);
  const content=`${d.eyebrow?`<span class="eyebrow">${e(d.eyebrow)}</span>`:''}<h1>${e(d.heading)}</h1>${renderParagraphs(d.body)}${
   highlights.length?`<ul class="highlights">${highlights.map(h=>`<li><span>${e(h)}</span></li>`).join('')}</ul>`:''
  }${renderFormInputs(d,embed)}`;
  return page(d.heading||f.name,content,d.color,{embed,showLogo:d.showLogo,cardHero:heroSrc,heroAlt:d.heading||f.name});
 }

 private async rate(key:string,max:number){
  if(!await this.db.checkRateLimit(key,max,3600000))throw new HttpException('Too many submissions. Try again later.',429);
 }

 @Post('public/forms/:slug') @Header('Content-Type','text/html; charset=utf-8')
 async submit(@Param('slug') slug:string,@Query('embed') embedParam:string|undefined,@Body() input:unknown,@Req() request:Request){
  if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)||slug.length>100)throw new NotFoundException();
  const embed=embedParam==='1'||embedParam==='true';
  const d=parse(z.object({email:z.email().transform(s=>s.toLowerCase()),firstName:z.string().trim().max(200).default(''),consent:z.literal('yes'),website:z.string().max(200).default('')}),input);
  const f=await this.db.collection('public_forms').findOne({slug,status:'published'});
  if(!f)throw new NotFoundException();
  const design=(f.design??{}) as FormDesignDoc;
  const successHeading=design.successHeading?.trim()||'Check your inbox';
  const successBody=design.successBody?.trim()||'If eligible, you’ll receive a confirmation link. Follow it to complete your subscription.';
  if(d.website){
   return page(successHeading,`<h1>${e(successHeading)}</h1><p>${e(successBody)}</p>`,design.color,{embed,showLogo:design.showLogo});
  }
  const pendingFields=parseSubmittedCustomFields(input,Array.isArray(design.customFields)?design.customFields:[]);
  await this.rate(createHash('sha256').update('ip:'+request.ip).digest('hex'),15);
  await this.rate(createHash('sha256').update('email:'+d.email).digest('hex'),3);
  await this.db.transaction(async c=>{
   if(await c.collection('suppressions').findOne({email:d.email,reason:{$ne:'unsubscribe'}}))return;
   let contact=await c.collection('contacts').findOne({email:d.email});
   if(!contact){
    contact={id:randomUUID(),email:d.email,first_name:d.firstName,status:'unsubscribed',consent_source:`form:${slug}`,fields:{},score:0,archived_at:null,created_at:new Date()};
    await c.collection('contacts').insertOne(contact);
   }
   const token=randomBytes(32).toString('hex');
   const submission={
    id:randomUUID(),
    form_id:f.id,
    contact_id:contact.id,
    token_hash:createHash('sha256').update(token).digest('hex'),
    ...(d.firstName?{pending_first_name:d.firstName}:{}),
    ...(Object.keys(pendingFields).length?{pending_fields:pendingFields}:{}),
    expires_at:new Date(Date.now()+86400000),
    confirmed_at:null,
    created_at:new Date()
   };
   await c.collection('form_submissions').insertOne(submission);
   const url=`${config.PUBLIC_API_URL}/public/confirm?token=${token}`;
   await c.collection('messages').insertOne({
    id:randomUUID(),
    contact_id:contact.id,
    source:'opt_in',
    source_key:`opt-in:${submission.id}`,
    subject:`Confirm your subscription to ${f.name}`,
    html:renderConfirmationEmail(f.name,url,design.color),
    status:'queued',
    delivery_generation:0,
    created_at:new Date()
   });
  });
  return page(successHeading,`<h1>${e(successHeading)}</h1>${renderParagraphs(successBody)}`,design.color,{embed,showLogo:design.showLogo});
 }

 @Get('public/confirm') @Header('Content-Type','text/html; charset=utf-8') @Header('Cache-Control','no-store')
 confirmPage(@Query('token') token:string){
  if(!/^[a-f0-9]{64}$/.test(token??''))throw new BadRequestException('Invalid confirmation link');
  return page('Confirm subscription','<h1>One last step</h1><p>Confirm that you want to receive these emails.</p><form method="post"><button type="submit">Confirm subscription</button></form>');
 }

 @Post('public/confirm') @Header('Content-Type','text/html; charset=utf-8')
 async confirm(@Query('token') token:string){
  if(!/^[a-f0-9]{64}$/.test(token??''))throw new BadRequestException('Invalid confirmation link');
  let accent='#7a255d',redirectUrl='';
  await this.db.transaction(async c=>{
   const submission=await c.collection('form_submissions').findOne({token_hash:createHash('sha256').update(token).digest('hex')});
   if(!submission||new Date(submission.expires_at).getTime()<Date.now())throw new BadRequestException('This confirmation link has expired');
   const form=await c.collection('public_forms').findOne({id:submission.form_id});
   if(form?.design){
    accent=safeColor(form.design.color);
    redirectUrl=safeHref(form.design.redirectUrl);
   }
   if(submission.confirmed_at)return;
   const contact=await c.collection('contacts').findOne({id:submission.contact_id});
   if(!form||!contact)throw new BadRequestException('This confirmation link is invalid');
   if(await c.collection('suppressions').findOne({email:contact.email,reason:{$ne:'unsubscribe'}}))throw new BadRequestException('This address cannot be subscribed');
   await c.collection('suppressions').deleteOne({email:contact.email,reason:'unsubscribe'});
   const isCmda=!!await c.collection('cmda_members').findOne({contact_id:contact.id});
   const nextFields={...(contact.fields&&typeof contact.fields==='object'?contact.fields:{})};
   if(submission.pending_fields&&typeof submission.pending_fields==='object'){
    for(const [k,v] of Object.entries(submission.pending_fields)){
     if(isCmda&&k.startsWith('cmda_'))continue;
     nextFields[k]=v;
    }
   }
   const updateDoc:Record<string,unknown>={status:'subscribed',archived_at:null,consent_source:`double-opt-in:${form.id}`,fields:nextFields};
   if(!isCmda&&typeof submission.pending_first_name==='string'&&submission.pending_first_name.trim()){
    updateDoc.first_name=submission.pending_first_name.trim();
   }
   await c.collection('contacts').updateOne({id:contact.id},{$set:updateDoc});
   await c.collection('list_members').updateOne({list_id:form.list_id,contact_id:contact.id},{$setOnInsert:{id:`${form.list_id}:${contact.id}`,list_id:form.list_id,contact_id:contact.id}},{upsert:true});
   await c.collection('form_submissions').updateOne({id:submission.id},{$set:{confirmed_at:new Date()}});
   if(isCmda){
    for(const [type,id] of [['list_join',form.list_id],['form_submitted',form.id]])await c.collection('cmda_pending_triggers').updateOne({contact_id:contact.id,trigger_type:type,trigger_id:id},{$setOnInsert:{id:randomUUID(),contact_id:contact.id,trigger_type:type,trigger_id:id}},{upsert:true});
   }else{
    await enroll(c,contact.id,'list_join',form.list_id);
    await enroll(c,contact.id,'form_submitted',form.id);
   }
   await cmdaFeedback(c,contact.id,'marketing.resubscribed',`form-confirmation:${submission.id}`);
  });
  const cta=redirectUrl?`<p style="margin-top:20px"><a class="cta-btn" href="${e(redirectUrl)}">Continue →</a></p>`:'';
  return page('Subscribed',`<h1>You’re subscribed.</h1><p>Your email address is confirmed.${redirectUrl?'':' You can close this page.'}</p>${cta}`,accent);
 }

 @Get('media/images/:name')
 async mediaImage(@Param('name') name:string,@Res() response:Response){
  if(!/^[a-z0-9_.-]{1,180}\.(png|jpg|jpeg|gif|webp)$/i.test(name)||name.includes('..'))throw new NotFoundException();
  const diskCandidates=[join(process.cwd(),'web','media','images',name),join(process.cwd(),'dist','web','media','images',name),join(__dirname,'web','media','images',name),join(__dirname,'..','web','media','images',name),join(__dirname,'..','..','web','media','images',name)];
  const diskFile=diskCandidates.find(p=>existsSync(p));
  if(diskFile){response.setHeader('Cache-Control','public, max-age=31536000, immutable');response.setHeader('Cross-Origin-Resource-Policy','cross-origin');return response.sendFile(diskFile);}
  const doc=await this.db.collection('media_files').findOne({name});
  if(!doc)throw new NotFoundException();
  response.setHeader('Content-Type',doc.mime??'image/jpeg');
  response.setHeader('Cache-Control','public, max-age=31536000, immutable');
  response.setHeader('Cross-Origin-Resource-Policy','cross-origin');
  response.send(Buffer.isBuffer(doc.data)?doc.data:Buffer.from(doc.data.buffer??doc.data));
 }

 @Get(['track/open/:id','api/track/open/:id'])
 async open(@Param('id') id:string,@Query('token') token:string,@Res() response:Response){
  if(!z.uuid().safeParse(id).success||!verifyContact(`open:${id}`,token??'',config.UNSUBSCRIBE_SECRET))throw new NotFoundException();
  const message=await this.db.collection('messages').findOne({id,tracking_enabled:{$ne:false},status:{$in:['sent','sending','unknown']}});
  if(message)await this.db.collection('email_events').updateOne({event_key:`open:${id}`},{$setOnInsert:{id:randomUUID(),message_id:id,type:'open',event_key:`open:${id}`,created_at:new Date()}},{upsert:true});
  response.setHeader('Cache-Control','no-store, no-cache, must-revalidate, private');
  response.setHeader('Pragma','no-cache');
  response.setHeader('Expires','0');
  response.setHeader('Cross-Origin-Resource-Policy','cross-origin');
  response.type('image/gif').send(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64'));
 }

 @Get(['track/click/:id','api/track/click/:id'])
 async click(@Param('id') id:string,@Query('token') token:string,@Res() response:Response){
  if(!z.uuid().safeParse(id).success||!verifyContact(`click:${id}`,token??'',config.UNSUBSCRIBE_SECRET))throw new NotFoundException();
  const link=await this.db.collection('tracking_links').findOne({id});
  if(!link)throw new NotFoundException();
  const url=new URL(link.url);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new BadRequestException('Invalid destination');
  const message=await this.db.collection('messages').findOne({id:link.message_id,tracking_enabled:{$ne:false},status:{$in:['sent','sending','unknown']}});
  if(message){
   await this.db.collection('email_events').updateOne({event_key:`click:${id}`},{$setOnInsert:{id:randomUUID(),message_id:link.message_id,type:'click',event_key:`click:${id}`,url:url.href,metadata:{linkId:id},created_at:new Date()}},{upsert:true});
   await this.db.collection('email_events').updateOne({event_key:`open:${link.message_id}`},{$setOnInsert:{id:randomUUID(),message_id:link.message_id,type:'open',event_key:`open:${link.message_id}`,metadata:{inferredFromClick:true},created_at:new Date()}},{upsert:true});
  }
  response.setHeader('Cache-Control','no-store, no-cache, must-revalidate, private');
  response.redirect(302,url.href);
 }
}
