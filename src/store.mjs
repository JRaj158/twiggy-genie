import {profile,dishById,restaurantById,publicDish} from './catalog.mjs';
export class ApiError extends Error {
  constructor(code,message,details={},status=400){super(message);this.code=code;this.details=details;this.status=status;}
}
const encoder=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
export const secret=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
const shortCode=()=>'GRP-'+hex(crypto.getRandomValues(new Uint8Array(4))).toUpperCase();
const digest=async s=>hex(await crypto.subtle.digest('SHA-256',encoder.encode(s)));
async function passwordHash(password,salt){
  const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:encoder.encode(salt),iterations:100000},key,256));
}
function equal(a,b){if(a.length!==b.length)return false;let x=0;for(let i=0;i<a.length;i++)x|=a.charCodeAt(i)^b.charCodeAt(i);return x===0;}
const initial=p=>({profile:p,cart:[],cart_version:0,confirmation:null,orders:[],chat:{pending:null,context:null},created:Date.now()});

export class Store {
  constructor(db){this.db=db;}
  async issue(id){
    const token=secret();
    await this.db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(await digest(token),id,Date.now()+1000*60*60*24*30).run();
    return token;
  }
  async create(input, evalUser=false){
    let p;try{p=profile(input.profile??input);}catch(e){throw new ApiError('INVALID_PROFILE',e.message);}
    const id=crypto.randomUUID(); let email=null, hash=null;
    if(!evalUser){
      email=String(input.email??'').trim().toLowerCase(); const pass=String(input.password??'');
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||pass.length<8||pass.length>128)throw new ApiError('INVALID_CREDENTIALS','Enter a valid email and password of 8–128 characters.');
      const salt=secret(); hash=salt+':'+await passwordHash(pass,salt);
    }
    try{await this.db.prepare('INSERT INTO users(id,email,password_hash,state,revision,created_at) VALUES(?,?,?,?,0,?)').bind(id,email,hash,JSON.stringify(initial(p)),Date.now()).run();}
    catch(e){if(!evalUser&&String(e).includes('UNIQUE'))throw new ApiError('EMAIL_EXISTS','Account already exists.',{},409);throw e;}
    return {token:await this.issue(id),profile:p,user_id:id};
  }
  async login(input){
    const email=String(input.email??'').trim().toLowerCase(), pass=String(input.password??'');
    if(pass.length>128)throw new ApiError('BAD_LOGIN','Invalid email or password.',{},401);
    const row=await this.db.prepare('SELECT id,password_hash,state FROM users WHERE email=?').bind(email).first();
    const [salt,expected]=(row?.password_hash??('0'.repeat(64)+':'+'0'.repeat(64))).split(':');
    if(!equal(await passwordHash(pass,salt),expected)||!row)throw new ApiError('BAD_LOGIN','Invalid email or password.',{},401);
    return {token:await this.issue(row.id),profile:JSON.parse(row.state).profile,user_id:row.id};
  }
  async authenticate(request){
    const h=request.headers.get('Authorization')??'';
    if(!/^Bearer [a-f0-9]{64}$/i.test(h))throw new ApiError('UNAUTHENTICATED','A valid bearer token is required.',{},401);
    const row=await this.db.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?').bind(await digest(h.slice(7)),Date.now()).first();
    if(!row)throw new ApiError('UNAUTHENTICATED','Invalid or expired bearer token.',{},401);
    return row.user_id;
  }
  async read(id){
    const row=await this.db.prepare('SELECT state,revision FROM users WHERE id=?').bind(id).first();
    if(!row)throw new ApiError('NOT_FOUND','User not found.',{},404);
    return {state:JSON.parse(row.state),revision:row.revision};
  }
  // A single atomic compare-and-swap protects confirmation consumption and cart changes.
  async mutate(id,fn){
    for(let attempt=0;attempt<6;attempt++){
      const {state,revision}=await this.read(id);const result=await fn(state);
      const changed=await this.db.prepare('UPDATE users SET state=?,revision=revision+1 WHERE id=? AND revision=?').bind(JSON.stringify(state),id,revision).run();
      if(changed.meta.changes===1)return result;
    }
    throw new ApiError('CONFLICT','Concurrent cart change. Retry.',{},409);
  }

  // Group order shared cart storage (Bonus feature).
  async createGroup(hostUserId, title='Group Order'){
    const {state}=await this.read(hostUserId);
    const code=shortCode();
    const now=Date.now();
    const cleanTitle=String(title||'Group Order').trim().slice(0,80)||'Group Order';
    await this.db.prepare('INSERT INTO group_carts(code,host_user_id,title,city,items,created_at,expires_at) VALUES(?,?,?,?,?,?,?)')
      .bind(code,hostUserId,cleanTitle,state.profile.city,'[]',now,now+1000*60*60*6).run();
    return this.getGroup(code);
  }
  async getGroup(code){
    const row=await this.db.prepare('SELECT code,host_user_id,title,city,items,created_at,expires_at FROM group_carts WHERE code=?').bind(code).first();
    if(!row||Date.now()>=row.expires_at)throw new ApiError('GROUP_NOT_FOUND','Group order link not found or expired.',{},404);
    const {state}=await this.read(row.host_user_id);
    const rawItems=JSON.parse(row.items);
    const items=rawItems.map(entry=>{
      const d=dishById.get(entry.dish_id);
      if(!d)return null;
      return {...publicDish(d,state.profile),item_id:entry.item_id,guest_name:entry.guest_name,dish_id:d.id,quantity:entry.quantity,line_total:d.price*entry.quantity};
    }).filter(Boolean);
    return {
      code:row.code, title:row.title, city:row.city,
      items, total:items.reduce((s,i)=>s+i.line_total,0),
      expires_at:row.expires_at, host_user_id:row.host_user_id
    };
  }
  async addGroupItem(code, {guest_name, dish_id, quantity=1}){
    const group=await this.getGroup(code);
    const d=dishById.get(dish_id);
    if(!d)throw new ApiError('DISH_NOT_FOUND','Dish not found.');
    const r=restaurantById.get(d.restaurant_id);
    if(!r.is_open)throw new ApiError('RESTAURANT_CLOSED','This restaurant is closed.');
    if(r.city!==group.city)throw new ApiError('CITY_MISMATCH','Dish must be from '+group.city+'.');
    const q=Number(quantity);
    if(!Number.isSafeInteger(q)||q<1||q>20)throw new ApiError('INVALID_QUANTITY','Quantity must be 1–20.');
    const name=String(guest_name||'Friend').trim().slice(0,40)||'Friend';
    const row=await this.db.prepare('SELECT items FROM group_carts WHERE code=?').bind(code).first();
    const items=JSON.parse(row.items);
    if(items.length>=40)throw new ApiError('GROUP_FULL','Group cart item limit reached.');
    items.push({item_id:crypto.randomUUID().slice(0,8),guest_name:name,dish_id:d.id,quantity:q});
    await this.db.prepare('UPDATE group_carts SET items=? WHERE code=?').bind(JSON.stringify(items),code).run();
    return this.getGroup(code);
  }
  async removeGroupItem(code, itemId){
    await this.getGroup(code);
    const row=await this.db.prepare('SELECT items FROM group_carts WHERE code=?').bind(code).first();
    const items=JSON.parse(row.items).filter(i=>i.item_id!==itemId);
    await this.db.prepare('UPDATE group_carts SET items=? WHERE code=?').bind(JSON.stringify(items),code).run();
    return this.getGroup(code);
  }
  async listHostGroups(hostUserId){
    const rows=(await this.db.prepare('SELECT code FROM group_carts WHERE host_user_id=? AND expires_at>? ORDER BY created_at DESC LIMIT 5').bind(hostUserId,Date.now()).all()).results;
    const out=[];
    for(const r of rows){try{out.push(await this.getGroup(r.code));}catch{}}
    return out;
  }
}
