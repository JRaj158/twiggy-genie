import {Store,ApiError} from './store.mjs';
import {Commerce} from './commerce.mjs';
import {mcp,invoke} from './tools.mjs';
import {respond} from './agent.mjs';
import {cities,cuisines,knownAllergens,restaurants,dishes,search,cityCenters} from './catalog.mjs';
import {contextualSuggestions} from './context.mjs';
import HTML from '../public/index.html';
import GROUP_HTML from '../public/group.html';
import CSS from '../public/style.css';
import JS from '../public/app.js';

const CORS_HEADERS={
  'Access-Control-Allow-Origin':'*',
  'Access-Control-Allow-Methods':'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Expose-Headers':'Mcp-Session-Id'
};

function withCors(res){
  const next=new Response(res.body,{status:res.status,statusText:res.statusText,headers:new Headers(res.headers)});
  for(const [k,v] of Object.entries(CORS_HEADERS))next.headers.set(k,v);
  return next;
}

const json=(body,status=200,cors=false)=>{
  const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...(cors?CORS_HEADERS:{})};
  return new Response(JSON.stringify(body),{status,headers});
};

async function body(req){
  const text=await req.text();if(text.length>65000)throw new ApiError('BODY_TOO_LARGE','Request too large.',{},413);
  try{const v=JSON.parse(text||'{}');if(!v||typeof v!=='object'||Array.isArray(v))throw Error();return v;}catch{throw new ApiError('BAD_JSON','Expected a JSON object.');}
}

const page=(data,mime)=>new Response(data,{headers:{
  'Content-Type':mime,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'self'; connect-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
}});

function streamChat(commerce,message,env){
  const enc=new TextEncoder();
  const stream=new ReadableStream({async start(controller){
    const send=(event,data)=>controller.enqueue(enc.encode('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'));
    try{
      const result=await respond(commerce,message,env,send);
      for(const chunk of result.text.match(/.{1,70}(?:\s|$)|.{1,70}/gs)??[])send('delta',{text:chunk});
      send('done',result);
    }catch{send('error',{message:'Request failed safely; no order will be retried automatically.'});}
    finally{controller.close();}
  }});
  return new Response(stream,{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'}});
}

function trackStream(commerce,orderId,signal){
  const enc=new TextEncoder();let timer,finished=false;
  const stream=new ReadableStream({start(c){
    const send=async()=>{
      if(finished)return;
      try{
        const r=await invoke(commerce,'track_order',{order_id:orderId});
        c.enqueue(enc.encode('event: tracking\ndata: '+JSON.stringify(r.order)+'\n\n'));
        if(['DELIVERED','CANCELLED'].includes(r.order.status)){finished=true;c.close();}
        else timer=setTimeout(send,3000);
      }catch{finished=true;c.close();}
    };
    signal.addEventListener('abort',()=>{finished=true;clearTimeout(timer);try{c.close()}catch{}},{once:true});
    send();
  },cancel(){finished=true;clearTimeout(timer);}});
  return new Response(stream,{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'}});
}

export default {async fetch(req,env){
  const url=new URL(req.url), path=url.pathname.replace(/\/$/,'')||'/', method=req.method;
  const isPublicCors=path==='/mcp'||path==='/api/eval/token'||path==='/api/health'||path==='/api/options'||path.startsWith('/api/group');
  try{
    if(method==='OPTIONS'&&isPublicCors)return new Response(null,{status:204,headers:CORS_HEADERS});
    if(method==='GET'&&path==='/')return page(HTML,'text/html; charset=utf-8');
    if(method==='GET'&&path.startsWith('/group/'))return page(GROUP_HTML,'text/html; charset=utf-8');
    if(method==='GET'&&path==='/style.css')return page(CSS,'text/css; charset=utf-8');
    if(method==='GET'&&path==='/app.js')return page(JS,'text/javascript; charset=utf-8');
    if(path==='/api/health')return json({
      ok:true, restaurants:restaurants.length, dishes:dishes.length, mcp:'/mcp',
      storage:env.STORAGE_BACKEND||'d1',
      agent:env.LLM_API_KEY?`llm:${env.LLM_MODEL||'llama-3.3-70b-versatile'}`:'local-planner'
    },200,true);
    if(path==='/api/options')return json({cities,cuisines,allergens:knownAllergens},200,true);
    if(!env.DB)throw new ApiError('STORAGE_UNAVAILABLE','Storage unavailable.',{},503);

    const store=new Store(env.DB);

    // Public competition eval token endpoint & auth endpoints
    if(method==='POST'&&path==='/api/eval/token'){const {token}=await store.create(await body(req),true);return json({token},200,true);}
    if(method==='POST'&&path==='/api/auth/signup')return json(await store.create(await body(req)),201);
    if(method==='POST'&&path==='/api/auth/login')return json(await store.login(await body(req)));

    // Public shared-link Group Order guest endpoints (never expose host token or private profile data)
    const groupMatch=path.match(/^\/api\/group\/(GRP-[A-Z0-9]+)(?:\/(items|catalog|import)(?:\/([a-z0-9-]+))?)?$/i);
    if(groupMatch&&groupMatch[2]!=='import'){
      const code=groupMatch[1].toUpperCase(), sub=groupMatch[2], itemId=groupMatch[3];
      if(!sub&&method==='GET'){
        const g=await store.getGroup(code);
        const {host_user_id,...pub}=g;
        return json(pub,200,true);
      }
      if(sub==='catalog'&&method==='GET'){
        const g=await store.getGroup(code);
        const q=url.searchParams.get('query')??undefined;
        const cuisine=url.searchParams.get('cuisine')??undefined;
        // Neutral public city catalog — never discloses host's private dietary/allergen profile.
        const neutralProfile={city:g.city,diet:'nonveg',allergens:[],budget:10000,lat:cityCenters[g.city].lat,lng:cityCenters[g.city].lng};
        const openCatalog=search(neutralProfile,{query:q,cuisine,limit:40});
        return json({city:g.city,dishes:openCatalog.dishes},200,true);
      }
      if(sub==='items'&&method==='POST'){
        const g=await store.addGroupItem(code,await body(req));
        const {host_user_id,...pub}=g;
        return json(pub,201,true);
      }
      if(sub==='items'&&itemId&&method==='DELETE'){
        const g=await store.removeGroupItem(code,itemId);
        const {host_user_id,...pub}=g;
        return json(pub,200,true);
      }
    }

    // Standard authenticated MCP endpoint (Streamable HTTP + CORS for MCP Inspector/Claude/Cursor)
    if(path==='/mcp'){
      const userId=await store.authenticate(req), commerce=new Commerce(store,userId);
      return withCors(await mcp(req,commerce));
    }

    // Same-origin protection for browser API calls (respects proxy X-Forwarded-Proto via local.mjs)
    const origin=req.headers.get('Origin');
    if(origin&&origin!==url.origin)throw new ApiError('ORIGIN_DENIED','Cross-origin request denied.',{},403);

    const userId=await store.authenticate(req), commerce=new Commerce(store,userId);
    if(path==='/api/profile'&&method==='GET')return json((await commerce.read()).profile);
    if(path==='/api/profile'&&method==='PUT')return json(await commerce.updateProfile(await body(req)));
    if(path==='/api/orders'&&method==='GET')return json({orders:await commerce.orders(),preferences:await commerce.preferences()});
    if(path==='/api/preferences'&&method==='GET')return json(await commerce.preferences());
    if(path==='/api/suggestions'&&method==='GET'){
      const s=await commerce.read();
      return json(await contextualSuggestions(s.profile,{liveWeather:env.DISABLE_LIVE_WEATHER!=='1'}));
    }
    if(path==='/api/group'&&method==='POST'){
      const input=await body(req);
      const g=await store.createGroup(userId,input.title);
      const {host_user_id,...pub}=g;
      return json(pub,201);
    }
    if(path==='/api/group'&&method==='GET'){
      const list=(await store.listHostGroups(userId)).map(({host_user_id,...pub})=>pub);
      return json({groups:list});
    }
    if(groupMatch&&groupMatch[2]==='import'&&method==='POST'){
      return json(await commerce.importGroupCart(groupMatch[1].toUpperCase()));
    }
    if(path==='/api/cart'&&method==='GET')return json(await invoke(commerce,'view_cart'));
    if(path==='/api/restaurants'&&method==='GET'){
      const args=Object.fromEntries(url.searchParams);
      for(const k of ['max_price','min_rating','limit','max_eta','min_spice','max_spice'])if(k in args)args[k]=Number(args[k]);
      return json(await invoke(commerce,'search_restaurants',args));
    }
    if(path.startsWith('/api/menu/')&&method==='GET')return json(await invoke(commerce,'get_menu',{restaurant_id:path.split('/').at(-1)}));
    if(path.startsWith('/api/tools/')&&method==='POST')return json(await invoke(commerce,path.split('/').at(-1),await body(req)));
    if(path==='/api/chat'&&method==='POST'){
      const input=await body(req);if(typeof input.message!=='string'||!input.message.trim()||input.message.length>2000)throw new ApiError('INVALID_MESSAGE','Enter a message of 1–2000 characters.');
      if(req.headers.get('Accept')?.includes('text/event-stream'))return streamChat(commerce,input.message,env);
      return json(await respond(commerce,input.message,env));
    }
    if(path.startsWith('/api/tracking/')&&method==='GET'){
      const id=path.split('/').at(-1);await invoke(commerce,'track_order',{order_id:id});
      return trackStream(commerce,id,req.signal);
    }
    throw new ApiError('NOT_FOUND','Endpoint not found.',{},404);
  }catch(e){
    if(e instanceof ApiError){
      const res=json({error:e.code,message:e.message,...e.details},e.status,isPublicCors);
      if(e.status===401)res.headers.set('WWW-Authenticate','Bearer');
      return res;
    }
    console.error('Request failed',String(e?.message??e).slice(0,300));
    return json({error:'INTERNAL_ERROR',message:'Request failed safely.'},500,isPublicCors);
  }
}};
