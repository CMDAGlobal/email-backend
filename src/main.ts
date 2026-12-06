import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import helmet from 'helmet';
import { json,urlencoded,static as serveStatic,type Request,type Response,type NextFunction } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseErrorsFilter } from './product/database-errors.filter';
import { rejectInjectionMiddleware } from './api/security';
import { config } from './config';
import { AppModule } from './app.module';
async function bootstrap() {
 if(config.RUN_MIGRATIONS_ON_BOOT){const {migrate}=await import('./db/migrate');await migrate();console.log('Migrations complete');}
 const app=await NestFactory.create(AppModule,{bodyParser:false});
 app.getHttpAdapter().getInstance().set('trust proxy',1);
 app.use(helmet({crossOriginResourcePolicy:{policy:'cross-origin'}}));
 app.use((req:Request,res:Response,next:NextFunction)=>{
  if(/^\/public\/forms\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/i.test(req.path)){
   res.removeHeader('X-Frame-Options');
   res.setHeader('Content-Security-Policy',`default-src 'self'; base-uri 'self'; form-action 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; font-src 'self' https: data:; script-src 'none'; object-src 'none'; frame-ancestors ${config.EMBED_FRAME_ANCESTORS}`);
  }
  next();
 });
 app.use(json({limit:'8mb'}));app.use(urlencoded({extended:false,limit:'20kb'}));
 app.use(rejectInjectionMiddleware);
 app.use((req:Request,res:Response,next:NextFunction)=>{if(req.path.startsWith('/api/'))res.setHeader('Cache-Control','no-store');next();});
 // Serve the built React app from web/ when present so the SPA shares this origin
 // (session cookie is SameSite=strict and cannot work cross-domain).
 const webDirCandidates=[join(process.cwd(),'web'),join(__dirname,'web'),join(__dirname,'..','web'),join(__dirname,'..','..','web')];
 const webDir=webDirCandidates.find(c=>existsSync(join(c,'index.html')));
 if(webDir&&existsSync(join(webDir,'index.html'))){
  const instance=app.getHttpAdapter().getInstance();
  instance.use(serveStatic(webDir));
  instance.use((req:Request,res:Response,next:NextFunction)=>{
   if(req.method==='GET'&&!/^\/(api|docs|docs-json|docs-yaml|health|track|public|unsubscribe|media)(\/|$)/.test(req.path))res.sendFile(join(webDir,'index.html'));
   else next();
  });
 }
 app.useGlobalFilters(new DatabaseErrorsFilter());
 app.enableCors({origin:config.FRONTEND_ORIGIN,credentials:true,allowedHeaders:['Content-Type','X-API-Key','X-Dispatch-CSRF'],methods:['GET','POST','PATCH','DELETE']});
 app.enableShutdownHooks();
 if(config.NODE_ENV!=='production'){
  const document=SwaggerModule.createDocument(app,new DocumentBuilder().setTitle('Dispatch API').setVersion('0.1.0').addApiKey({type:'apiKey',in:'header',name:'X-API-Key'},'api-key').build());
  SwaggerModule.setup('docs',app,document);
 }
 await app.listen(config.PORT,'0.0.0.0');
 if(config.WORKER_ENABLED){await import('./worker');console.log('In-process worker started');}
}
bootstrap().catch(error=>{console.error(error);process.exitCode=1;});
