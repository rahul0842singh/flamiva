import {initialCommerce} from '../src/commerceModel.js';
const names=['products','categories','orders','customers','discounts','activity'];
const clean=({_id,...value})=>value;
export class MongoRepository{
 constructor(client,db){this.client=client;this.db=db}
 async init(){await this.db.collection('productRatings').createIndex({productId:1,userId:1},{unique:true});await this.db.collection("bulkEnquiries").createIndex({id:1},{unique:true});for(const name of names)await this.db.collection(name).createIndex({id:1},{unique:true});await this.db.collection('orders').createIndex({userId:1,createdAt:-1});await this.db.collection('orders').createIndex({userId:1,requestKey:1},{unique:true,sparse:true});await this.db.collection('customers').createIndex({userId:1},{sparse:true});await this.db.collection('meta').updateOne({_id:'store'},{$setOnInsert:{revision:0,version:1,settings:initialCommerce().settings}},{upsert:true})}
 async createBulk(record){await this.db.collection('bulkEnquiries').updateOne({id:record.id},{$setOnInsert:record},{upsert:true})}
 async listBulk(){return (await this.db.collection('bulkEnquiries').find({}).sort({createdAt:-1}).toArray()).map(clean)}
 async deleteBulk(id,revision){const result=await this.db.collection('bulkEnquiries').deleteOne({id,revision});return Boolean(result.deletedCount)}
 async updateBulk(id,revision,changes){const result=await this.db.collection('bulkEnquiries').findOneAndUpdate({id,revision},{$set:changes,$inc:{revision:1}},{returnDocument:'after'});return result?clean(result):null}
 async claimConfirmation(token){
  const now=new Date().toISOString();
  const value=await this.db.collection('orders').findOneAndUpdate({paymentStatus:'paid',paymentMode:{$ne:'test'},paymentReview:{$ne:true},status:{$nin:['cancelled','returned']},'confirmationEmail.attempts':{$lt:5},$or:[{'confirmationEmail.status':{$in:['pending','failed']},'confirmationEmail.nextAttemptAt':{$lte:now}},{'confirmationEmail.status':'sending','confirmationEmail.lockedUntil':{$lte:now}}]},{$set:{'confirmationEmail.status':'sending','confirmationEmail.token':token,'confirmationEmail.lockedUntil':new Date(Date.now()+300000).toISOString()},$inc:{'confirmationEmail.attempts':1}},{sort:{paidAt:1},returnDocument:'after'});
  return value?clean(value):null;
 }
 async finishConfirmation(id,token,fields){
  const set=Object.fromEntries(Object.entries(fields).map(([k,v])=>['confirmationEmail.'+k,v]));
  await this.db.collection('orders').updateOne({id,'confirmationEmail.token':token},{$set:set,$unset:{'confirmationEmail.token':'','confirmationEmail.lockedUntil':''}});
 }
 async retryConfirmation(id){
  const result=await this.db.collection('orders').updateOne({id,paymentStatus:'paid',paymentMode:{$ne:'test'},paymentReview:{$ne:true},status:{$nin:['cancelled','returned']},'confirmationEmail.status':{$ne:'sent'},$or:[{'confirmationEmail.status':{$ne:'sending'}},{'confirmationEmail.lockedUntil':{$lte:new Date().toISOString()}}]},{$set:{confirmationEmail:{status:'pending',attempts:0,nextAttemptAt:new Date().toISOString()}}});return Boolean(result.modifiedCount);
 }
 async health(){await this.db.command({ping:1})}
 async publicRead(){const [meta,products,categories,discounts]=await Promise.all([this.db.collection('meta').findOne({_id:'store'}),this.db.collection('products').find({status:'active'}).sort({createdAt:-1,_id:-1}).toArray(),this.db.collection('categories').find({}).toArray(),this.db.collection('discounts').find({active:true}).toArray()]);return {version:1,revision:meta.revision,settings:meta.settings,products:products.map(clean),categories:categories.map(clean),discounts:discounts.map(clean),orders:[],customers:[],activity:[]}}
 async publicProduct(id){return this.db.collection('products').findOne({id,status:'active'},{projection:{image:1,images:1}})}
 async listAddresses(userId){return (await this.db.collection('deliveryAddresses').find({userId}).sort({createdAt:-1}).toArray()).map(({_id,userId,createdAt,...address})=>address)}
 async createAddress(userId,address){const doc={...address,userId,createdAt:new Date()};await this.db.collection('deliveryAddresses').insertOne(doc);return address}
 async updateAddress(userId,id,address){const result=await this.db.collection('deliveryAddresses').findOneAndUpdate({userId,id},{$set:address},{returnDocument:'after'});if(!result)return null;const {_id,createdAt,userId:owner,...saved}=result;return saved}
 async ownedOrders(userId){return (await this.db.collection('orders').find({userId}).sort({createdAt:-1}).toArray()).map(clean)}
 async read(session){const meta=await this.db.collection('meta').findOne({_id:'store'},{session});const state={version:1,revision:meta.revision,settings:meta.settings};for(const name of names)state[name]=(await this.db.collection(name).find({},{session}).toArray()).map(clean);state.products.sort((a,b)=>(b.createdAt||'').localeCompare(a.createdAt||''));state.orders.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));state.activity.sort((a,b)=>b.at.localeCompare(a.at));return state}
 async transact(fn){const session=this.client.startSession();try{return await session.withTransaction(async()=>{const before=await this.read(session);const next=await fn(structuredClone(before));const updated=await this.db.collection('meta').updateOne({_id:'store',revision:before.revision},{$set:{settings:next.settings},$inc:{revision:1}},{session});if(!updated.matchedCount)throw new Error('Concurrent store change. Try again.');for(const name of names){const old=new Map(before[name].map(v=>[v.id,v]));for(const value of next[name]){if(JSON.stringify(old.get(value.id))!==JSON.stringify(value))await this.db.collection(name).replaceOne({id:value.id},value,{upsert:true,session});old.delete(value.id)}if(old.size)await this.db.collection(name).deleteMany({id:{$in:[...old.keys()]}},{session})}return {...next,revision:before.revision+1}},{readConcern:{level:'snapshot'},writeConcern:{w:'majority'}})}finally{await session.endSession()}}
}


