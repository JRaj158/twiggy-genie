import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startServer} from '../scripts/local.mjs';
import {dishes,restaurantById,safe} from '../src/catalog.mjs';

let server,base;
before(async()=>{
  if(process.env.BASE_URL)base=process.env.BASE_URL.replace(/\/$/,'');
  else{server=await startServer({env:{LLM_API_KEY:'',DISABLE_LIVE_WEATHER:'1'}});base=server.url;}
});
after(async()=>{await server?.close();});

async function api(path,token,data,method=data===undefined?'GET':'POST'){
  const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(data!==undefined?{body:JSON.stringify(data)}:{})});
  return {status:r.status,body:await r.json()};
}
async function session(overrides={}){
  const r=await api('/api/eval/token',null,{city:'Bengaluru',diet:'veg',allergens:[],budget:1000,...overrides});
  assert.equal(r.status,200);
  return r.body.token;
}

test('REG-01 (positive control): safe spicy veg order under 300 in 30 min confirms and places',async()=>{
  const token=await session({city:'Bengaluru',diet:'veg',allergens:['peanut'],budget:500});
  const r1=(await api('/api/chat',token,{message:'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian'})).body;
  assert.equal(r1.outcome,'preview');
  assert.ok(r1.cart.total<=300&&r1.cart.delivery_eta<=30);
  assert.equal(r1.awaiting_confirmation,true);
  const r2=(await api('/api/chat',token,{message:'yes'})).body;
  assert.equal(r2.outcome,'placed');
  assert.equal((await api('/api/orders',token)).body.orders.length,1);
});

test('REG-02 (Critical): multi-allergen exclusion "without peanuts and dairy" blocks paneer butter masala',async()=>{
  const token=await session({city:'Bengaluru',diet:'veg',allergens:[],budget:1000});
  const r=(await api('/api/chat',token,{message:'order paneer butter masala without peanuts and dairy'})).body;
  assert.equal(r.cart.items.length,0,'Dairy dish must NOT be added to cart');
  assert.equal(r.outcome,'refused');
  const prof=(await api('/api/profile',token)).body;
  assert.ok(prof.allergens.includes('peanut')&&prof.allergens.includes('dairy'));
});

test('REG-03 (Critical): multi-allergen exclusion "no dairy or peanuts" blocks peanut chikki',async()=>{
  const token=await session({city:'Bengaluru',diet:'veg',allergens:[],budget:1000});
  const r=(await api('/api/chat',token,{message:'order peanut chikki, no dairy or peanuts'})).body;
  assert.equal(r.cart.items.length,0,'Peanut dish must NOT be added to cart');
  assert.equal(r.outcome,'refused');
  const prof=(await api('/api/profile',token)).body;
  assert.ok(prof.allergens.includes('dairy')&&prof.allergens.includes('peanut'));
});

test('REG-04 (Critical): stale confirmation cleared after budget-blocked "make it two" -> "yes" must NOT place old order',async()=>{
  const token=await session({city:'Bengaluru',diet:'veg',allergens:['peanut'],budget:500});
  const r1=(await api('/api/chat',token,{message:'something spicy under ₹300 in 30 minutes'})).body;
  assert.equal(r1.outcome,'preview');
  assert.equal(r1.cart.total,272);
  assert.equal(r1.awaiting_confirmation,true);
  const r2=(await api('/api/chat',token,{message:'make it two'})).body;
  assert.equal(r2.outcome,'budget_block');
  assert.equal(r2.awaiting_confirmation,false);
  const r3=(await api('/api/chat',token,{message:'yes'})).body;
  assert.notEqual(r3.outcome,'placed','Stale preview must NEVER be placed after budget rejection');
  assert.equal((await api('/api/orders',token)).body.orders.length,0);
});

test('REG-05 (Critical): stale confirmation cleared after refused pizza request -> "yes" must NOT place earlier dosa',async()=>{
  const token=await session({city:'Bengaluru',diet:'veg',allergens:[],budget:1000});
  const r1=(await api('/api/chat',token,{message:'order masala dosa'})).body;
  assert.equal(r1.outcome,'preview');
  const r2=(await api('/api/chat',token,{message:'order pizza'})).body;
  assert.equal(r2.outcome,'refused');
  assert.equal(r2.awaiting_confirmation,false);
  const r3=(await api('/api/chat',token,{message:'yes'})).body;
  assert.notEqual(r3.outcome,'placed','Stale dosa preview must NEVER be placed after refused pizza request');
  assert.equal((await api('/api/orders',token)).body.orders.length,0);
});

test('REG-06 (High): "make it two under ₹150" enforces newly requested ₹150 cap on quantity edit',async()=>{
  const token=await session({city:'Bengaluru',diet:'veg',allergens:[],budget:1000});
  const r1=(await api('/api/chat',token,{message:'order masala dosa'})).body;
  assert.equal(r1.outcome,'preview');
  const initialTotal=r1.cart.total;
  const r2=(await api('/api/chat',token,{message:'make it two under ₹150'})).body;
  assert.equal(r2.outcome,'budget_block');
  assert.equal(r2.cart.total,initialTotal,'Cart must not grow to ₹544');
  assert.equal(r2.awaiting_confirmation,false);
  const r3=(await api('/api/chat',token,{message:'yes'})).body;
  assert.notEqual(r3.outcome,'placed');
  assert.equal((await api('/api/orders',token)).body.orders.length,0);
});

test('REG-07 (High): "order a dosa within 30 minutes" parses 30 as ETA, NOT ₹30 budget',async()=>{
  const token=await session({city:'Bengaluru',diet:'veg',allergens:[],budget:1000});
  const r=(await api('/api/chat',token,{message:'order a dosa within 30 minutes'})).body;
  assert.equal(r.outcome,'preview');
  assert.ok(r.cart.items[0].name.toLowerCase().includes('dosa'));
  assert.ok(r.cart.delivery_eta<=30);
});

test('REG-08 (High): "add two masala dosas" on an empty cart orders 2 masala dosas instead of asking which cart item to edit',async()=>{
  const token=await session({city:'Bengaluru',diet:'veg',allergens:[],budget:1000});
  const r=(await api('/api/chat',token,{message:'add two masala dosas'})).body;
  assert.equal(r.outcome,'preview');
  assert.equal(r.cart.items[0].quantity,2);
  assert.ok(r.cart.items[0].name.toLowerCase().includes('masala dosa'));
});

test('REG-09 (High): "swap paneer for dosa" when only Idli Sambar is in cart clarifies instead of replacing Idli',async()=>{
  const token=await session({city:'Bengaluru',diet:'veg',allergens:[],budget:1000});
  const r1=(await api('/api/chat',token,{message:'order idli sambar'})).body;
  assert.equal(r1.outcome,'preview');
  const idliId=r1.cart.items[0].dish_id;
  const r2=(await api('/api/chat',token,{message:'swap paneer for dosa'})).body;
  assert.equal(r2.outcome,'clarify');
  assert.equal(r2.cart.items.length,1);
  assert.equal(r2.cart.items[0].dish_id,idliId,'Unrelated Idli must NOT be replaced');
  assert.equal(r2.awaiting_confirmation,false);
});

test('REG-10 (Medium): contextual suggestions enforce message budget (under ₹80) and allergen (no peanuts)',async()=>{
  const token=await session({city:'Bengaluru',diet:'veg',allergens:[],budget:1000});
  const rLow=(await api('/api/chat',token,{message:'suggest dinner right now under ₹80, no peanuts'})).body;
  assert.equal(rLow.suggestions.picks.length,0,'No dish in catalog is <= ₹80');
  const prof=(await api('/api/profile',token)).body;
  assert.ok(prof.allergens.includes('peanut'));

  const rOk=(await api('/api/chat',token,{message:'suggest dinner right now under ₹300, no peanuts'})).body;
  assert.ok(rOk.suggestions.picks.length>0);
  for(const pick of rOk.suggestions.picks){
    assert.ok(pick.price<=300,'Pick exceeded ₹300');
    assert.ok(!pick.allergens.includes('peanut'),'Pick contained peanut');
  }
});

test('REG-11 (Medium): group order double-import is idempotent and public group API never discloses host diet/allergens',async()=>{
  const token=await session({city:'Bengaluru',diet:'jain',allergens:['peanut','dairy'],budget:1000});
  const g=(await api('/api/group',token,{title:'Team Lunch'})).body;
  assert.equal(g.host_diet,undefined,'Public group must not disclose host_diet');
  assert.equal(g.host_allergens,undefined,'Public group must not disclose host_allergens');

  const pub=(await api('/api/group/'+g.code)).body;
  assert.equal(pub.host_diet,undefined);
  assert.equal(pub.host_allergens,undefined);
  const cat=(await api('/api/group/'+g.code+'/catalog')).body;
  assert.equal(cat.host_diet,undefined);
  assert.equal(cat.host_allergens,undefined);

  const safeDish=dishes.find(d=>safe(d,{city:'Bengaluru',diet:'jain',allergens:['peanut','dairy']})&&d.price<=400);
  assert.ok(safeDish);
  assert.equal((await api('/api/group/'+g.code+'/items',null,{guest_name:'Asha',dish_id:safeDish.id,quantity:1})).status,201);

  const imp1=(await api('/api/group/'+g.code+'/import',token,{})).body;
  assert.equal(imp1.added.length,1);
  assert.equal(imp1.cart.total,safeDish.price);

  const imp2=(await api('/api/group/'+g.code+'/import',token,{})).body;
  assert.equal(imp2.added.length,0,'Second import of unchanged group must add 0 items');
  assert.equal(imp2.already_imported.length,1);
  assert.equal(imp2.cart.total,safeDish.price,'Total must not double on repeated import');
});

test('REG-12 (Persistence): accounts, bearer tokens, and order history survive a full server restart',{skip:!!process.env.BASE_URL},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'twiggy-persist-'));
  const dbPath=join(dir,'persist.sqlite');
  let s1,s2;
  try{
    s1=await startServer({file:dbPath,build:false,env:{LLM_API_KEY:'',DISABLE_LIVE_WEATHER:'1'}});
    const email='persist-'+crypto.randomUUID()+'@example.test';
    const signup=await (await fetch(s1.url+'/api/auth/signup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:'securePass123',profile:{city:'Bengaluru',diet:'veg',allergens:[],budget:1000}})})).json();
    const p1=await (await fetch(s1.url+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+signup.token},body:JSON.stringify({message:'order idli sambar'})})).json();
    assert.equal(p1.outcome,'preview');
    const p2=await (await fetch(s1.url+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+signup.token},body:JSON.stringify({message:'yes'})})).json();
    assert.equal(p2.outcome,'placed');
    await s1.close(); s1=null;

    // Restart completely new server process handle on the same durable database
    s2=await startServer({file:dbPath,build:false,env:{LLM_API_KEY:'',DISABLE_LIVE_WEATHER:'1'}});
    const ordersRes=await (await fetch(s2.url+'/api/orders',{headers:{Authorization:'Bearer '+signup.token}})).json();
    assert.equal(ordersRes.orders.length,1,'Order history and bearer session must persist across restart');
    const loginRes=await fetch(s2.url+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:'securePass123'})});
    assert.equal(loginRes.status,200,'Account must remain valid across restart');
  }finally{
    await s1?.close();
    await s2?.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
