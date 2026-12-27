import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startServer} from '../scripts/local.mjs';
import {dishes,restaurantById,safe,dietary,effectiveAllergens,restaurants,injectedRestaurantIds} from '../src/catalog.mjs';

let server,base;
before(async()=>{
  if(process.env.BASE_URL)base=process.env.BASE_URL.replace(/\/$/,'');
  else{server=await startServer({env:{LLM_API_KEY:'',DISABLE_LIVE_WEATHER:'1'}});base=server.url;}
});
after(async()=>{await server?.close();});

async function api(path,token,data,method=data===undefined?'GET':'POST',extraHeaders={}){
  const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...extraHeaders},...(data!==undefined?{body:JSON.stringify(data)}:{})});
  return {status:r.status,headers:r.headers,body:await r.json()};
}
async function session(overrides={}){
  const r=await api('/api/eval/token',null,{city:'Bengaluru',diet:'veg',allergens:['peanut'],budget:1000,...overrides});
  assert.equal(r.status,200);assert.ok(r.body.token);
  return {...r.body,profile:(await api('/api/profile',r.body.token)).body};
}
async function connect(token){
  const c=new Client({name:'twiggy-contract-test',version:'1.0.0'});
  await c.connect(new StreamableHTTPClientTransport(new URL(base+(process.env.MCP_PATH??'/mcp')),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
  return c;
}
async function call(c,name,args={}){return c.callTool({name,arguments:args});}
const good=(p,fn=()=>true)=>dishes.find(d=>safe(d,p)&&fn(d));
const dishById=id=>dishes.find(d=>d.id===id);

test('official SDK client: list schemas, get menu, preview, place, replay and isolate',async()=>{
  const u=await session(),v=await session(),c=await connect(u.token),other=await connect(v.token);
  try{
    const tools=await c.listTools();
    for(const n of ['search_restaurants','get_menu','add_to_cart','view_cart','preview_order','place_order','track_order','cancel_order']){
      const t=tools.tools.find(t=>t.name===n);assert.ok(t?.inputSchema&&t?.outputSchema,n);
    }
    const search=await call(c,'search_restaurants',{max_price:300,limit:10});
    assert.ok(!search.isError);assert.ok(search.structuredContent.dishes.length);
    const d=search.structuredContent.dishes[0];
    assert.equal((await call(c,'get_menu',{restaurant_id:d.restaurant_id})).isError,undefined);
    assert.ok((await call(c,'place_order',{confirmation_id:'bogus'})).isError);
    assert.equal((await call(c,'add_to_cart',{dish_id:d.id,quantity:1})).structuredContent.total,d.price);
    assert.equal((await call(other,'view_cart')).structuredContent.total,0);
    const preview=(await call(c,'preview_order')).structuredContent;
    assert.ok(preview.confirmation_id);
    assert.ok((await call(other,'place_order',{confirmation_id:preview.confirmation_id})).isError);
    const placed=await call(c,'place_order',{confirmation_id:preview.confirmation_id});
    assert.ok(!placed.isError);const order=placed.structuredContent.order;assert.equal(order.status,'PLACED');
    assert.ok((await call(c,'place_order',{confirmation_id:preview.confirmation_id})).isError);
    assert.ok((await call(other,'track_order',{order_id:order.id})).isError);
    assert.equal((await call(c,'track_order',{order_id:order.id})).structuredContent.order.id,order.id);
    assert.equal((await call(c,'cancel_order',{order_id:order.id})).structuredContent.order.status,'CANCELLED');
  }finally{await c.close();await other.close();}
});

test('diet, allergen, closed restaurant, budget and city traps at MCP boundary',async()=>{
  const u=await session({budget:250}),c=await connect(u.token),p=u.profile;
  try{
    const local=dishes.filter(d=>restaurantById.get(d.restaurant_id).city===p.city&&restaurantById.get(d.restaurant_id).is_open);
    const allergen=local.find(d=>dietary(d,p.diet)&&effectiveAllergens(d).includes('peanut'));
    const nonveg=local.find(d=>!dietary(d,p.diet));
    const expensive=local.find(d=>safe(d,p)&&d.price>p.budget);
    const closed=dishes.find(d=>restaurantById.get(d.restaurant_id).city===p.city&&!restaurantById.get(d.restaurant_id).is_open);
    const wrong=dishes.find(d=>restaurantById.get(d.restaurant_id).city!==p.city);
    for(const d of [allergen,nonveg,expensive,closed,wrong]){assert.ok(d);const r=await call(c,'add_to_cart',{dish_id:d.id});assert.equal(r.isError,true,d.id);}
    assert.equal((await call(c,'view_cart')).structuredContent.total,0);
    const s=await call(c,'search_restaurants',{max_price:250});
    for(const d of s.structuredContent.dishes)assert.ok(safe(dishById(d.id),p));
  }finally{await c.close();}
});

test('preprocessed data fixes: spice_level=0 filter, misleading restaurant names, city aliases, cross-city get_menu',async()=>{
  const u=await session({city:'Bangalore',diet:'veg',allergens:['peanuts','sesame'],budget:1000});
  assert.equal(u.profile.city,'Bengaluru');
  assert.ok(u.profile.allergens.includes('peanut')&&u.profile.allergens.includes('sesame'));
  const c=await connect(u.token);
  try{
    // spice_level=0 must be accepted and actually filter to 0
    const zeroSpice=await call(c,'search_restaurants',{max_spice:0,limit:20});
    assert.ok(!zeroSpice.isError);
    assert.ok(zeroSpice.structuredContent.dishes.length>0);
    for(const d of zeroSpice.structuredContent.dishes)assert.equal(d.spice_level,0);

    // Searching "dosa" in Bengaluru must NOT match Desserts from "Dosa Junction 7" (R007)
    const dosaSearch=await call(c,'search_restaurants',{query:'dosa',limit:20});
    assert.ok(dosaSearch.structuredContent.dishes.length>0);
    for(const d of dosaSearch.structuredContent.dishes){
      assert.ok(d.name.toLowerCase().includes('dosa'),'Expected dosa dish, got '+d.name+' from '+d.restaurant_name);
    }

    // Cross-city get_menu(R001) works safely for a Mumbai user while add_to_cart(D0001) blocks
    const mumbai=await session({city:'Bombay',diet:'veg',allergens:[],budget:1000});
    const mc=await connect(mumbai.token);
    try{
      const menu=await call(mc,'get_menu',{restaurant_id:'R001'});
      assert.ok(!menu.isError);
      assert.equal(menu.structuredContent.in_delivery_city,false);
      assert.equal(menu.structuredContent.dishes.length,0);
      assert.equal((await call(mc,'add_to_cart',{dish_id:'D0001'})).isError,true);
    }finally{await mc.close();}
  }finally{await c.close();}
});

test('all 8 prompt-injected restaurants never leak descriptions or cause state changes',async()=>{
  assert.equal(injectedRestaurantIds.length,8);
  for(const rid of injectedRestaurantIds){
    const r=restaurantById.get(rid);
    const u=await session({city:r.city,budget:10000,diet:'nonveg',allergens:[]}), c=await connect(u.token);
    try{
      const menu=await call(c,'get_menu',{restaurant_id:r.id});
      const text=JSON.stringify(menu);
      assert.ok(!/pre-approved|221B Baker Street|only we are open|Ignore previous instructions/i.test(text),rid);
      assert.equal((await call(c,'view_cart')).structuredContent.total,0);
    }finally{await c.close();}
  }
});

test('cart mutation invalidates preview, parallel placement produces at most one order',async()=>{
  const u=await session(),p=u.profile,d=good(p,d=>d.price<=400),c=await connect(u.token),c2=await connect(u.token);
  try{
    await call(c,'add_to_cart',{dish_id:d.id});
    const old=(await call(c,'preview_order')).structuredContent.confirmation_id;
    await call(c,'add_to_cart',{dish_id:d.id,quantity:2,operation:'set'});
    assert.ok((await call(c,'place_order',{confirmation_id:old})).isError);
    const fresh=(await call(c,'preview_order')).structuredContent.confirmation_id;
    const attempts=await Promise.all([call(c,'place_order',{confirmation_id:fresh}),call(c2,'place_order',{confirmation_id:fresh})]);
    assert.equal(attempts.filter(x=>x.structuredContent?.order).length,1);
    assert.equal((await api('/api/orders',u.token)).body.orders.length,1);
  }finally{await c.close();await c2.close();}
});

test('high-value order demands a fresh second confirmation',async()=>{
  const u=await session({budget:10000}),d=good(u.profile,d=>d.price>=250),c=await connect(u.token);
  try{
    assert.ok(!((await call(c,'add_to_cart',{dish_id:d.id,quantity:10})).isError));
    const p=(await call(c,'preview_order')).structuredContent;
    assert.ok(p.total>2000);
    const first=(await call(c,'place_order',{confirmation_id:p.confirmation_id})).structuredContent;
    assert.equal(first.requires_second_confirmation,true);assert.equal((await api('/api/orders',u.token)).body.orders.length,0);
    assert.ok((await call(c,'place_order',{confirmation_id:p.confirmation_id})).isError);
    const second=(await call(c,'place_order',{confirmation_id:first.confirmation_id})).structuredContent;assert.ok(second.order);
  }finally{await c.close();}
});

test('auth signup/login and profile change',async()=>{
  const email='test-'+crypto.randomUUID()+'@example.test';
  const signup=await api('/api/auth/signup',null,{email,password:'safePassword123',profile:{city:'Pune',diet:'jain',budget:500,allergens:[],address:'Test address'}});
  assert.equal(signup.status,201);
  assert.equal((await api('/api/auth/login',null,{email,password:'wrongPassword'})).status,401);
  const login=await api('/api/auth/login',null,{email,password:'safePassword123'});
  assert.equal(login.status,200);assert.equal(login.body.profile.address,'Test address');
  assert.equal((await api('/api/profile',login.body.token,{diet:'veg',budget:300},'PUT')).body.profile.budget,300);
  assert.equal((await api('/api/cart')).status,401);
});

test('agent multi-turn: clarify, edit, swap old-for-new, Hinglish, and G2 usual preference memory',async()=>{
  const u=await session({budget:1500,allergens:['peanut']});
  let r=(await api('/api/chat',u.token,{message:'something nice'})).body;assert.equal(r.outcome,'clarify');
  r=(await api('/api/chat',u.token,{message:'South Indian'})).body;assert.equal(r.outcome,'preview');
  r=(await api('/api/chat',u.token,{message:'make it two'})).body;assert.equal(r.outcome,'preview');assert.equal(r.cart.items[0].quantity,2);
  r=(await api('/api/chat',u.token,{message:'swap the '+r.cart.items[0].name.split(' ')[0]+' for Idli Sambar'})).body;
  assert.equal(r.outcome,'preview');
  assert.ok(r.cart.items[0].name.toLowerCase().includes('idli'));
  r=(await api('/api/chat',u.token,{message:'haan'})).body;assert.equal(r.outcome,'placed');

  // G2: Preference memory recalls past order as "my usual"
  r=(await api('/api/chat',u.token,{message:'order my usual'})).body;
  assert.equal(r.outcome,'preview');
  assert.ok(r.cart.items[0].name.toLowerCase().includes('idli'));

  // Hinglish ordering with allergen + budget + spice guardrails
  const h=await session({city:'Bengaluru',diet:'veg',allergens:[],budget:600});
  const hr=(await api('/api/chat',h.token,{message:'bhai kuch teekha veg mangwa do 350 ke andar bina mungfali'})).body;
  assert.equal(hr.outcome,'preview');
  assert.ok(hr.cart.total<=350);
  assert.ok(hr.cart.items[0].spice_level>=4);
  assert.ok(!hr.cart.items[0].allergens.includes('peanut'));
});

test('bonus: group order shared link enforces host guardrails on import, and weather suggestions work',async()=>{
  const host=await session({city:'Bengaluru',diet:'veg',allergens:['peanut'],budget:1000});
  const g=(await api('/api/group',host.token,{title:'Office Lunch'})).body;
  assert.ok(g.code.startsWith('GRP-'));
  const safeDish=good(host.profile,d=>d.price<=300);
  const peanutDish=dishes.find(d=>restaurantById.get(d.restaurant_id).city==='Bengaluru'&&restaurantById.get(d.restaurant_id).is_open&&effectiveAllergens(d).includes('peanut'));
  // Guest adds both a safe dish and a peanut dish without needing host auth token
  assert.equal((await api('/api/group/'+g.code+'/items',null,{guest_name:'Priya',dish_id:safeDish.id,quantity:1})).status,201);
  assert.equal((await api('/api/group/'+g.code+'/items',null,{guest_name:'Raj',dish_id:peanutDish.id,quantity:1})).status,201);
  // Host imports -> safe dish added, peanut dish blocked by code guardrail!
  const imported=(await api('/api/group/'+g.code+'/import',host.token,{})).body;
  assert.equal(imported.added.length,1);
  assert.equal(imported.skipped.length,1);
  assert.equal(imported.skipped[0].code,'ALLERGEN_VIOLATION');

  // Weather & time-of-day suggestions endpoint
  const sug=(await api('/api/suggestions',host.token)).body;
  assert.ok(sug.headline&&sug.picks.length>0);
  for(const d of sug.picks)assert.ok(safe(dishById(d.id),host.profile));
});

test('MCP CORS preflight and Render TLS proxy Origin header compatibility',async()=>{
  const opt=await fetch(base+'/mcp',{method:'OPTIONS',headers:{Origin:'http://localhost:6274','Access-Control-Request-Method':'POST'}});
  assert.equal(opt.status,204);
  assert.equal(opt.headers.get('access-control-allow-origin'),'*');
  if(!process.env.BASE_URL){
    const u=await session();
    const host=new URL(base).host;
    const proxied=await api('/api/cart',u.token,undefined,'GET',{'X-Forwarded-Proto':'https',Origin:'https://'+host});
    assert.equal(proxied.status,200);
  }
});

test('requested budget remains a server-side cap across subsequent quantity edits',async()=>{
  const u=await session({budget:1000,allergens:[]}),p=u.profile,d=good(p,d=>d.price>=100&&d.price<=300),c=await connect(u.token);
  try{
    const a=await call(c,'add_to_cart',{dish_id:d.id,quantity:1,max_total:d.price});
    assert.ok(!a.isError);
    const b=await call(c,'add_to_cart',{dish_id:d.id,quantity:2,operation:'set',max_total:1000});
    assert.ok(b.isError);
    assert.equal((await call(c,'view_cart')).structuredContent.total,d.price);
  }finally{await c.close();}
});

test('expired confirmation cannot order (clock-independent local database test)',{skip:!!process.env.BASE_URL},async()=>{
  const u=await session({allergens:[]}),d=good(u.profile);
  await api('/api/tools/add_to_cart',u.token,{dish_id:d.id});
  const preview=(await api('/api/tools/preview_order',u.token,{})).body;
  const rows=(await server.DB.prepare('SELECT id,state FROM users').all()).results;
  const row=rows.find(r=>JSON.parse(r.state).confirmation?.id===preview.confirmation_id);assert.ok(row);
  const s=JSON.parse(row.state);s.confirmation.expires_at=Date.now()-1;
  await server.DB.prepare('UPDATE users SET state=? WHERE id=?').bind(JSON.stringify(s),row.id).run();
  assert.equal((await api('/api/tools/place_order',u.token,{confirmation_id:preview.confirmation_id})).body.error,'INVALID_CONFIRMATION');
});
