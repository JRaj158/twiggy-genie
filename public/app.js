'use strict';
const $=id=>document.getElementById(id);
const fmt=n=>'₹'+Number(n).toLocaleString('en-IN');
const life=['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'];
const statusEmoji={PLACED:'🧾',ACCEPTED:'✅',PREPARING:'👨‍🍳',OUT_FOR_DELIVERY:'🛵',DELIVERED:'🎉',CANCELLED:'❌'};
let token=sessionStorage.getItem('twiggy_token'),profile=null,cart=null,orders=[],preferences=null,mode='demo',busy=false,speak=false,tracker=null,trackingId=null,lastPushedStatus=null,activeGroup=null;
let options={cities:['Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune'],allergens:['peanut','tree_nut','dairy','gluten','soy','egg','shellfish']};
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};

async function request(path,method='GET',body){
  const r=await fetch(path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},...(body!==undefined?{body:JSON.stringify(body)}:{})});
  const result=await r.json();if(!r.ok)throw Error(result.message??'Request failed');return result;
}
function fields(parent,p={}){
  parent.replaceChildren();
  const grid=el('div','fields-grid');parent.append(grid);
  function field(label,name,values,initial,type){
    const l=el('label','',label);let input;
    if(values){input=el('select');for(const [v,t] of values){const o=el('option','',t);o.value=v;input.append(o);}}
    else{input=el('input');input.type=type??'text';}
    input.name=name;input.value=initial??'';l.append(input);grid.append(l);return input;
  }
  field('City','city',options.cities.map(c=>[c,c]),p.city??'Bengaluru');
  field('Diet','diet',[['veg','Vegetarian'],['jain','Jain'],['eggetarian','Eggetarian'],['nonveg','Non-veg']],p.diet??'veg');
  const budget=field('Budget (₹)','budget',null,p.budget??500,'number');budget.min=1;budget.max=1000000;budget.required=true;
  const address=field('Address','address',null,p.address??'');address.placeholder='Delivery address';
  const la=field('Latitude (optional)','lat',null,p.approximate_location?'':p.lat,'number');la.step='any';
  const ln=field('Longitude (optional)','lng',null,p.approximate_location?'':p.lng,'number');ln.step='any';
  const label=el('label','','Allergens to exclude');parent.append(label);
  const checks=el('div','checkboxes');
  for(const a of options.allergens){const l=el('label');const input=el('input');input.type='checkbox';input.name='allergens';input.value=a;input.checked=(p.allergens??[]).includes(a);l.append(input,document.createTextNode(a.replaceAll('_',' ')));checks.append(l);}
  parent.append(checks);
}
function formProfile(form){
  const f=new FormData(form),p={city:f.get('city'),diet:f.get('diet'),budget:Number(f.get('budget')),address:f.get('address'),allergens:f.getAll('allergens')};
  if(f.get('lat')&&f.get('lng')){p.lat=Number(f.get('lat'));p.lng=Number(f.get('lng'));}
  return p;
}
function authMode(next){
  mode=next;for(const m of ['demo','signup','login'])$(m+'Tab').classList.toggle('active',m===mode);
  $('credentials').hidden=mode==='demo';$('authFields').hidden=mode==='login';
  $('email').required=mode!=='demo';$('password').required=mode!=='demo';
  $('authTitle').textContent=next==='demo'?'Start a fresh demo':next==='signup'?'Create your account':'Welcome back';
  $('authSub').textContent=next==='demo'?'No email required. Each demo has an isolated cart and order history.':next==='signup'?'Your preferences will be saved with your account.':'Sign in to your account.';
  $('authSubmit').textContent=next==='demo'?'Start ordering':next==='signup'?'Create account':'Log in';$('authError').textContent='';
}
function renderProfile(){
  $('profileCard').replaceChildren();
  if(!profile)return;
  $('profileCard').append(el('strong','',profile.city),el('p','muted',profile.address));
  for(const [k,v] of [['Diet',profile.diet],['Allergens',profile.allergens.length?profile.allergens.join(', ').replaceAll('_',' '):'None'],['Budget',fmt(profile.budget)],['ETA location',profile.approximate_location?'City estimate':'Coordinates']]){
    const r=el('div','pref-row');r.append(el('span','',k),el('span','',v));$('profileCard').append(r);
  }
}
function renderUsual(){
  if(!preferences?.usual){$('usualBox').hidden=true;return;}
  const u=preferences.usual;
  $('usualBox').hidden=false;
  $('usualBtn').replaceChildren();
  $('usualBtn').append(el('strong','',u.name),el('span','muted','Your usual from '+u.restaurant_name+' (ordered '+u.count+'×)'));
  $('usualBtn').onclick=()=>chat('Order my usual from '+u.restaurant_name);
}
async function loadSuggestions(){
  try{
    const s=await request('/api/suggestions');
    if(!s.picks?.length){$('contextBar').hidden=true;return;}
    $('contextBar').hidden=false;
    $('contextHeadline').textContent=s.headline;
    $('contextReason').textContent=' · '+s.reason;
    const picks=$('contextPicks');picks.replaceChildren();
    for(const d of s.picks){
      const b=el('button','pick-chip',`${d.name} · ${fmt(d.price)} · ${d.delivery_eta}m`);
      b.onclick=()=>chat(`Order ${d.name} from ${d.restaurant_name}`);
      picks.append(b);
    }
  }catch{$('contextBar').hidden=true;}
}
function renderCart(c){
  cart=c;$('cartCount').textContent=c.items.reduce((s,i)=>s+i.quantity,0);const list=$('cartItems');list.replaceChildren();$('cartSummary').hidden=!c.items.length;
  if(!c.items.length){const d=el('div','empty-cart');d.append(el('span','','🛍'),el('h3','','Nothing in your cart yet'),el('p','','Genie will help you find something good.'));list.append(d);return;}
  for(const i of c.items){
    const card=el('div','cart-item');card.append(el('h3','',i.name),el('p','',i.restaurant_name+' · '+i.veg_type+' · spice '+i.spice_level+'/5 · '+i.delivery_eta+' min'));
    const line=el('div','cart-line'),qty=el('div','qty');
    const minus=el('button','','−'),plus=el('button','','+');minus.setAttribute('aria-label','Decrease '+i.name);plus.setAttribute('aria-label','Increase '+i.name);
    minus.onclick=()=>changeQty(i,i.quantity-1);plus.onclick=()=>changeQty(i,i.quantity+1);
    qty.append(minus,el('strong','',i.quantity),plus);line.append(qty,el('strong','',fmt(i.line_total)));card.append(line);list.append(card);
  }
  $('cartTotal').textContent=fmt(c.total);$('cartETA').textContent=c.delivery_eta+' min';$('cartBudget').textContent=fmt(c.budget);
}
async function changeQty(item,quantity){
  if(busy)return;try{const next=await request('/api/tools/add_to_cart','POST',{dish_id:item.dish_id,quantity,operation:'set'});renderCart(next);$('suggestedConfirm').hidden=true;message('assistant','Cart updated. Preview the cart again before ordering.');}catch(e){message('assistant',e.message);}
}
function message(role,text){
  $('welcome')?.remove();const wrap=el('div','message '+role);wrap.append(el('div','message-label',role==='user'?'You':'Genie'));const bubble=el('div','bubble',text);wrap.append(bubble);$('messages').append(wrap);scroll();return {wrap,bubble};
}
// G3: Push live order status transitions directly into the chat thread via SSE.
function pushTrackingEvent(o){
  const key=o.id+':'+o.status;
  if(lastPushedStatus===key)return;
  lastPushedStatus=key;
  $('welcome')?.remove();
  const card=el('div','tracking-chat-event');
  const icon=statusEmoji[o.status]??'📦';
  card.append(el('span','track-badge',`${icon} Live order update`),el('strong','',`Order ${o.id.slice(0,12)}… is now ${o.status.replaceAll('_',' ')}`),el('span','muted',`Total ${fmt(o.total)} · Est. ${o.delivery_eta} min`));
  $('messages').append(card);scroll();
}
function scroll(){$('messages').scrollTop=$('messages').scrollHeight;}
function renderOrders(list){
  orders=list;$('history').replaceChildren();
  if(!list.length){$('history').append(el('p','muted','Your orders will appear here.'));return;}
  for(const o of list.slice(0,10)){const b=el('button','order-card');b.append(el('strong','',o.items[0]?.name??'Order'),el('span','',fmt(o.total)+' · '+o.status.replaceAll('_',' ')));b.onclick=()=>startTracking(o);$('history').append(b);}
}
function renderTracking(o){
  $('trackingPanel').hidden=false;$('trackingId').textContent=o.id.slice(0,16)+'… · '+fmt(o.total);
  $('trackingSteps').replaceChildren();const states=o.status==='CANCELLED'?['CANCELLED']:life;const current=states.indexOf(o.status);
  for(const [i,s] of states.entries())$('trackingSteps').append(el('li',i<=current?'done':'',s.replaceAll('_',' ')));
  $('cancelOrder').hidden=!['PLACED','ACCEPTED'].includes(o.status);
  const existing=orders.findIndex(x=>x.id===o.id);if(existing>=0){orders[existing]=o;renderOrders(orders);}
  pushTrackingEvent(o);
}
async function readSSE(response,callback){
  if(!response.ok){const e=await response.json();throw Error(e.message??'Request failed');}
  const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
  while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let i;while((i=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,i);buffer=buffer.slice(i+2);const name=frame.match(/^event: (.*)$/m)?.[1],data=frame.match(/^data: (.*)$/m)?.[1];if(name&&data)callback(name,JSON.parse(data));}}
}
async function startTracking(order){
  tracker?.abort();tracker=new AbortController();trackingId=order.id;renderTracking(order);
  if(['DELIVERED','CANCELLED'].includes(order.status))return;
  try{await readSSE(await fetch('/api/tracking/'+encodeURIComponent(order.id),{headers:{Authorization:'Bearer '+token},signal:tracker.signal}),(_,o)=>renderTracking(o));}
  catch(e){if(e.name!=='AbortError')console.warn('Tracking disconnected');}
}
async function chat(text){
  if(!token){$('authDialog').showModal();return;}if(busy||!text.trim())return;
  busy=true;$('sendBtn').disabled=true;$('suggestedConfirm').hidden=true;
  message('user',text);$('messageInput').value='';
  const {wrap,bubble}=message('assistant','');bubble.textContent='Finding a safe match…';let reply='';
  const tr=el('details','tooltrace');tr.append(el('summary','','Tool calls'));wrap.insertBefore(tr,bubble);let calls=0;
  try{
    const r=await fetch('/api/chat',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'text/event-stream'},body:JSON.stringify({message:text})});
    await readSSE(r,(event,data)=>{
      if(event==='tool_start'){calls++;tr.firstChild.textContent=calls+' tool call'+(calls===1?'':'s');tr.append(el('div','tool-line','→ '+data.name+' '+JSON.stringify(data.args)));}
      if(event==='tool_end')tr.append(el('div','tool-line',(data.ok?'✓ ':'! ')+data.name+' '+(data.ok?JSON.stringify(data.result):data.message)+' · '+data.latency_ms+' ms'));
      if(event==='delta'){reply+=data.text;bubble.textContent=reply.replaceAll('**','');scroll();}
      if(event==='done'){
        bubble.textContent=data.text.replaceAll('**','');renderCart(data.cart);renderOrders(data.orders);
        $('suggestedConfirm').hidden=!data.awaiting_confirmation;
        if(data.outcome==='placed'&&data.orders.length){startTracking(data.orders[0]);request('/api/preferences').then(p=>{preferences=p;renderUsual();}).catch(()=>{});}
        if(data.outcome==='group'&&data.group){activeGroup=data.group;renderGroupModal();}
        if(speak&&'speechSynthesis' in window){const u=new SpeechSynthesisUtterance(data.text.replaceAll('**',''));u.lang='en-IN';speechSynthesis.speak(u);}
        if(!calls)tr.remove();
        request('/api/profile').then(p=>{profile=p;renderProfile();}).catch(()=>{});
      }
      if(event==='error')bubble.textContent=data.message;
    });
  }catch(e){bubble.textContent=e.message;tr.remove();}
  finally{busy=false;$('sendBtn').disabled=false;scroll();$('messageInput').focus();}
}
function renderGroupModal(){
  $('groupError').textContent='';
  if(!activeGroup){$('groupCreateBox').hidden=false;$('groupActiveBox').hidden=true;return;}
  $('groupCreateBox').hidden=true;$('groupActiveBox').hidden=false;
  const fullUrl=location.origin+'/group/'+activeGroup.code;
  $('groupLinkText').textContent=fullUrl;
  $('groupSummaryText').textContent=`${activeGroup.items.length} friend item(s) · ${fmt(activeGroup.total)}`;
  const box=$('groupItemsList');box.replaceChildren();
  if(!activeGroup.items.length){box.append(el('p','muted','Waiting for friends to add items from the shared link…'));return;}
  for(const i of activeGroup.items){
    const row=el('div','pref-row');
    row.append(el('span','',`${i.guest_name}: ${i.name} × ${i.quantity}`),el('span','',fmt(i.line_total)));
    box.append(row);
  }
}
async function openGroupDialog(){
  try{
    const res=await request('/api/group');
    activeGroup=res.groups?.[0]??null;
  }catch{}
  renderGroupModal();
  $('groupDialog').showModal();
}
async function refresh(){
  const [p,c,oRes]=await Promise.all([request('/api/profile'),request('/api/cart'),request('/api/orders')]);
  profile=p;cart=c;preferences=oRes.preferences;
  renderProfile();renderCart(cart);renderOrders(oRes.orders);renderUsual();loadSuggestions();
  $('profileBtn').hidden=$('logoutBtn').hidden=$('editProfile').hidden=$('groupBtn').hidden=false;
}
function openProfile(){fields($('profileFields'),profile);$('profileError').textContent='';$('profileDialog').showModal();}
async function init(){
  try{options=await request('/api/options');}catch{}
  try{const h=await request('/api/health');if(h.agent?.startsWith('llm:'))$('agentStatus').textContent='Powered by '+h.agent.slice(4)+' · English & Hinglish';}catch{}
  fields($('authFields'));
  if(token){try{await refresh();return;}catch{token=null;sessionStorage.removeItem('twiggy_token');}}
  $('authDialog').showModal();
}
for(const m of ['demo','signup','login'])$(m+'Tab').onclick=()=>authMode(m);
$('authDialog').addEventListener('cancel',e=>{if(!token)e.preventDefault();});
$('authForm').onsubmit=async e=>{e.preventDefault();$('authSubmit').disabled=true;$('authError').textContent='';try{
  const payload=mode==='demo'?formProfile(e.target):mode==='signup'?{email:$('email').value,password:$('password').value,profile:formProfile(e.target)}:{email:$('email').value,password:$('password').value};
  const r=await request(mode==='demo'?'/api/eval/token':'/api/auth/'+mode,'POST',payload);token=r.token;sessionStorage.setItem('twiggy_token',token);await refresh();$('authDialog').close();$('messageInput').focus();
}catch(e){$('authError').textContent=e.message;}finally{$('authSubmit').disabled=false;}};
$('profileBtn').onclick=$('editProfile').onclick=openProfile;$('closeProfile').onclick=()=>$('profileDialog').close();
$('profileForm').onsubmit=async e=>{e.preventDefault();try{const r=await request('/api/profile','PUT',formProfile(e.target));profile=r.profile;renderProfile();renderCart(r.cart);loadSuggestions();$('suggestedConfirm').hidden=true;$('profileDialog').close();}catch(e){$('profileError').textContent=e.message;}};
$('copyToken').onclick=async()=>{try{await navigator.clipboard.writeText(token);$('copyToken').textContent='Token copied';}catch{$('profileError').textContent='Clipboard not available.';}};
$('logoutBtn').onclick=()=>{sessionStorage.removeItem('twiggy_token');location.reload();};
$('groupBtn').onclick=openGroupDialog;$('closeGroup').onclick=()=>$('groupDialog').close();
$('createGroupBtn').onclick=async()=>{try{activeGroup=await request('/api/group','POST',{title:$('groupTitleInput').value});renderGroupModal();}catch(e){$('groupError').textContent=e.message;}};
$('copyGroupLink').onclick=async()=>{try{await navigator.clipboard.writeText($('groupLinkText').textContent);$('copyGroupLink').textContent='Copied!';setTimeout(()=>$('copyGroupLink').textContent='Copy link',1500);}catch{}};
$('refreshGroupBtn').onclick=async()=>{if(!activeGroup)return;try{activeGroup=await request('/api/group/'+activeGroup.code);renderGroupModal();}catch(e){$('groupError').textContent=e.message;}};
$('importGroupBtn').onclick=async()=>{
  if(!activeGroup)return;
  $('groupError').textContent='';
  try{
    const res=await request('/api/group/'+activeGroup.code+'/import','POST',{});
    renderCart(res.cart);$('groupDialog').close();
    const skippedNote=res.skipped.length?' Skipped unsafe/over-budget items: '+res.skipped.map(s=>`${s.name} (${s.reason})`).join('; '):'';
    if(res.added.length){message('assistant',`Imported ${res.added.length} group item(s) into your cart.${skippedNote}`);chat('checkout');}
    else{message('assistant','No group items could be added safely.'+skippedNote);}
  }catch(e){$('groupError').textContent=e.message;}
};
$('messageForm').onsubmit=e=>{e.preventDefault();chat($('messageInput').value);};
$('messageInput').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();chat(e.target.value);}});
for(const b of document.querySelectorAll('.suggestion'))b.onclick=()=>chat(b.dataset.message);
$('yesBtn').onclick=()=>chat('yes');$('noBtn').onclick=()=>chat('no');$('checkoutBtn').onclick=()=>chat('checkout');$('clearCart').onclick=()=>chat('clear cart');
$('cancelOrder').onclick=async()=>{if(!trackingId||!confirm('Cancel this simulated order?'))return;try{const r=await request('/api/tools/cancel_order','POST',{order_id:trackingId});tracker?.abort();renderTracking(r.order);}catch(e){message('assistant',e.message);}};
$('voiceToggle').onclick=()=>{speak=!speak;$('voiceToggle').textContent=speak?'🔊':'🔇';if(!speak&&'speechSynthesis' in window)speechSynthesis.cancel();};
$('micBtn').onclick=()=>{
  const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!Speech){message('assistant','Voice recognition is not supported in this browser. Type your order in English or Hinglish instead.');return;}
  const r=new Speech();r.lang='en-IN';$('micBtn').classList.add('recording');
  r.onresult=e=>{$('messageInput').value=e.results[0][0].transcript;$('messageInput').focus();};
  r.onend=()=>$('micBtn').classList.remove('recording');
  r.onerror=()=>{$('micBtn').classList.remove('recording');message('assistant','Microphone could not be used. Type your order instead.');};
  r.start();
};
init();
