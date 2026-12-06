import { Body,CanActivate,Controller,ExecutionContext,HttpException,Inject,Injectable,Post,Req,UnauthorizedException,UseGuards } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Database } from '../db/database';
import { ProductService } from './product.service';
@Injectable()
export class TransactionalGuard implements CanActivate {
 constructor(@Inject(Database) private readonly db:Database){}
 async canActivate(context:ExecutionContext){
  const request=context.switchToHttp().getRequest(),key=request.headers['x-api-key'];
  if(typeof key!=='string'||key.length>200)throw new UnauthorizedException();
  const row=await this.db.collection('api_keys').findOneAndUpdate({key_hash:createHash('sha256').update(key).digest('hex'),revoked_at:null},{$set:{last_used_at:new Date()}},{returnDocument:'after'});
  if(!row)throw new UnauthorizedException('Invalid or revoked transactional key');
  if(!await this.db.checkRateLimit(`trans-key:${row.id}`,120,60000))throw new HttpException('Transactional API rate limit exceeded (120 req/min). Try again shortly.',429);
  request.transactionalKeyId=row.id;
  return true;
 }
}
@Controller('api/v1/send') @UseGuards(TransactionalGuard)
export class TransactionalController {
 constructor(@Inject(ProductService) private readonly service:ProductService){}
 @Post() send(@Body() body:unknown,@Req() req:{transactionalKeyId:string}){return this.service.transactional(body,req.transactionalKeyId);}
}
