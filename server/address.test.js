import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from './app.js';

test('address endpoints isolate records by authenticated user and validate PIN', async t => {
 const records=[];
 const repository={
  listAddresses:async user=>records.filter(x=>x.user===user).map(({user,...record})=>record),
  createAddress:async(user,address)=>{records.push({...address,user});return address},
  updateAddress:async(user,id,fields)=>{const record=records.find(x=>x.user===user&&x.id===id);if(!record)return null;Object.assign(record,fields);const {user:owner,...result}=record;return result}
 };
 const app=createApp({repository,origins:[],authenticate:async req=>({userId:req.headers.authorization})});
 const server=app.listen(0);t.after(()=>server.close());
 const url='http://127.0.0.1:'+server.address().port+'/api/addresses';
 const input={label:'Home',address:'Main street',city:'Bokaro',region:'Jharkhand',postal:'827012'};
 const write=(user,method,path,data)=>fetch(url+path,{method,headers:{Authorization:user,'Content-Type':'application/json'},body:JSON.stringify(data)});
 const created=await write('user-a','POST','',input);
 assert.equal(created.status,201);
 const address=await created.json();
 assert.deepEqual(await (await fetch(url,{headers:{Authorization:'user-b'}})).json(),[]);
 assert.equal((await write('user-b','PUT','/'+address.id,input)).status,404);
 assert.equal((await write('user-a','POST','',{...input,postal:'123'})).status,400);
 assert.equal((await write('user-a','PUT','/'+address.id,{...input,city:'New city'})).status,200);
});
