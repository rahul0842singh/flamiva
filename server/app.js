import {registerRatings} from './ratings.js';
import {randomUUID} from 'node:crypto';
import {publicProductImages,readProductImage} from './productImages.js';
import {validateSupport} from './support.js';
import {validateBulk,bulkStatuses} from '../src/bulkModel.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import {rateLimit} from 'express-rate-limit';
import {applyAdminChanges,placeOrder,publicState,fail} from './domain.js';
export function createApp({repository,authenticate,origins,payments,notifications}){
 const app=express();app.disable('x-powered-by');app.set('trust proxy',1);app.use(helmet());app.use(cors({origin:(origin,done)=>done(null,!origin||origins.includes(origin))}));if(payments)app.post('/api/razorpay/webhook',express.raw({type:'application/json',limit:'256kb'}),async(req,res)=>res.json(await payments.webhook(req.body,req.get('x-razorpay-signature'))));app.use(express.json({limit:'10mb'}));app.use('/api',rateLimit({windowMs:60000,limit:120,standardHeaders:'draft-8',legacyHeaders:false}));
 app.get('/api/health',async(req,res)=>{await (repository.health?repository.health():repository.read());res.json({status:'ok',database:'mongodb',payment:payments?.config().enabled?'razorpay':'not-connected',release:process.env.RENDER_GIT_COMMIT?.slice(0,7)||'local'})});
 app.get('/api/store',async(req,res)=>{const state=publicState(await (repository.publicRead?repository.publicRead():repository.read()));state.products=state.products.map(product=>publicProductImages(product,'https://flamiva.onrender.com'));res.json(state)});
 app.get('/api/product-images/:id/:index/:hash',async(req,res)=>{const product=await repository.publicProduct(req.params.id);const image=readProductImage(product,req.params.index,req.params.hash);if(!image)return res.sendStatus(404);res.set('Cross-Origin-Resource-Policy','cross-origin');res.set('Cache-Control','public, max-age=31536000, immutable');res.type(image.type).send(image.bytes)});
 const session=async(req,res,next)=>{req.identity=await authenticate(req);if(!req.identity?.userId)fail('Sign in to continue.',401);next()};
 const admin=(req,res,next)=>{if(!req.identity.isAdmin)fail('Administrator access required.',403);next()};
 registerRatings(app,repository,session,admin);
 app.post('/api/support',rateLimit({windowMs:3600000,limit:5,legacyHeaders:false,message:{error:'Too many messages. Please try again later.'}}),async(req,res)=>{
  const details=validateSupport(req.body);
  if(!notifications?.config().enabled)fail('Email support is temporarily unavailable.',503);
  await notifications.sendSupport(details);res.json({sent:true});
 });
 app.get('/api/payment-config',(req,res)=>res.json(payments?.config()||{enabled:false}));
 const paymentReady=(req,res,next)=>{if(!payments)fail('Payments are not configured yet.',503);next()};
 const paymentLimit=rateLimit({windowMs:60000,limit:15,legacyHeaders:false});
 app.post('/api/create-order',session,paymentReady,paymentLimit,async(req,res)=>res.json(await payments.create(req.body||{},req.identity)));
 app.post('/api/verify-payment',session,paymentReady,paymentLimit,async(req,res)=>res.json(await payments.verify(req.body||{},req.identity)));
 app.get('/api/payment-status/:id',session,paymentReady,paymentLimit,async(req,res)=>res.json(await payments.status(req.params.id,req.identity)));
 app.get('/api/me',session,(req,res)=>res.json({userId:req.identity.userId,isAdmin:req.identity.isAdmin}));

 app.get('/api/addresses',session,async(req,res)=>res.json(await repository.listAddresses(req.identity.userId)));
 app.post('/api/addresses',session,async(req,res)=>{
  const input=req.body||{};
  const fields=['label','address','city','region','postal'];
  if(fields.some(key=>typeof input[key]!=='string'||input[key].trim().length>180)||!input.address.trim()||!input.city.trim()||!input.region.trim()||! /^[1-9][0-9]{5}$/.test(input.postal.trim()))fail('Enter a complete address and a valid Indian PIN code.');
  const record=Object.fromEntries(fields.map(key=>[key,input[key].trim()]));
  record.id=randomUUID();
  record.country='India';
  const result=await repository.createAddress(req.identity.userId,record);
  res.status(201).json(result);
 });
 app.put('/api/addresses/:id',session,async(req,res)=>{
  const input=req.body||{};
  const fields=['label','address','city','region','postal'];
  if(fields.some(key=>typeof input[key]!=='string'||input[key].trim().length>180)||!input.address.trim()||!input.city.trim()||!input.region.trim()||! /^[1-9][0-9]{5}$/.test(input.postal.trim()))fail('Enter a complete address and a valid Indian PIN code.');
  const record=Object.fromEntries(fields.map(key=>[key,input[key].trim()]));
  record.country='India';
  const result=await repository.updateAddress(req.identity.userId,req.params.id,record);
  if(!result)fail('Address not found.',404);
  res.json(result);
 });
 app.get('/api/orders',session,async(req,res)=>{if(repository.ownedOrders)return res.json(await repository.ownedOrders(req.identity.userId));const d=await repository.read();res.json(d.orders.filter(o=>o.userId===req.identity.userId))});
 app.post('/api/orders',session,rateLimit({windowMs:60000,limit:10,legacyHeaders:false}),async(req,res)=>{const d=await repository.transact(current=>placeOrder(current,req.body,req.identity));res.status(201).json({order:d.orders.find(o=>o.userId===req.identity.userId&&o.requestKey===req.body.requestKey),store:publicState(d)})});
 app.get('/api/admin/state',session,admin,async(req,res)=>res.json({...await repository.read(),services:{confirmationEmail:notifications?.config()||{enabled:false}}}));
 app.post('/api/admin/orders/:id/retry-email',session,admin,async(req,res)=>{
  if(!notifications?.config().enabled)fail('Configure the order confirmation email provider in Render first.',503);
  if(!await repository.retryConfirmation(req.params.id))fail('Email already sent, sending, or order is not eligible.',409);
  void notifications.process().catch(()=>{});res.json({queued:true});
 });
 app.patch('/api/admin/state',session,admin,async(req,res)=>res.json(await repository.transact(d=>applyAdminChanges(d,req.body))));
 app.post('/api/bulk-enquiries',rateLimit({windowMs:3600000,limit:10,legacyHeaders:false}),async(req,res)=>{
  const {details,requestKey}=req.body;
  if(typeof requestKey!=='string'||! /^[0-9a-f-]{36}$/i.test(requestKey))fail('Invalid enquiry reference.');
  const record={id:requestKey,details:validateBulk(details||{}),status:'new',note:'',revision:0,createdAt:new Date().toISOString()};
  await repository.createBulk(record);res.status(201).json({id:record.id});
 });
 app.get('/api/admin/bulk-enquiries',session,admin,async(req,res)=>res.json(await repository.listBulk()));
 app.delete('/api/admin/bulk-enquiries/:id',session,admin,async(req,res)=>{if(!Number.isInteger(req.body.revision))fail('Invalid revision.');if(!await repository.deleteBulk(req.params.id,req.body.revision))fail('Enquiry changed. Refresh and try again.',409);res.json({deleted:true})});
 app.patch('/api/admin/bulk-enquiries/:id',session,admin,async(req,res)=>{
  const {status,note,revision}=req.body;
  if(!bulkStatuses.includes(status)||typeof note!=='string'||note.length>3000||!Number.isInteger(revision)||revision<0)fail('Invalid enquiry update.');
  const result=await repository.updateBulk(req.params.id,revision,{status,note,updatedAt:new Date().toISOString()});
  if(!result)fail('Enquiry changed. Refresh and try again.',409);res.json(result);
 });
 app.use((error,req,res,next)=>{const status=error.status||400;if(status>=500)console.error('API request failed:',error.name);res.status(status).json({error:status>=500?'The service is temporarily unavailable. Please retry.':error.message})});return app;
}



