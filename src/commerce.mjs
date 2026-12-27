import {ApiError,secret} from './store.mjs';
import {dishById,restaurantById,safe,search,publicRestaurant,publicDish,profile,allergenConflicts,dietary,ineligibilityReasons} from './catalog.mjs';
const fail=(code,message,details={})=>{throw new ApiError(code,message,details)};
export const lifecycle=['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'];
export function status(order,now=Date.now()){
  if(order.cancelled_at)return 'CANCELLED';
  const seconds=(now-order.placed_at)/1000;
  return lifecycle[seconds<10?0:seconds<25?1:seconds<55?2:seconds<90?3:4];
}
export function cartView(state){
  const items=state.cart.map(i=>{const d=dishById.get(i.dish_id);return {...publicDish(d,state.profile),dish_id:d.id,quantity:i.quantity,line_total:d.price*i.quantity};});
  const total=items.reduce((s,i)=>s+i.line_total,0);
  return {
    items, total, currency:'INR',
    delivery_eta:items.length?Math.max(...items.map(i=>i.delivery_eta)):0,
    budget:Math.min(state.profile.budget,state.cart_limit??Infinity),
    cart_version:state.cart_version,
    requires_high_value_confirmation:total>2000
  };
}
export function invalidate(s){s.cart_version++;s.confirmation=null;s.chat.pending=null;}
function validateCart(s,cart=s.cart){
  const p=s.profile;let total=0;
  for(const {dish_id,quantity} of cart){
    const d=dishById.get(dish_id);if(!d)fail('DISH_NOT_FOUND','Dish not found.');
    const r=restaurantById.get(d.restaurant_id);
    if(!r.is_open)fail('RESTAURANT_CLOSED','This restaurant is closed.');
    if(r.city!==p.city)fail('CITY_MISMATCH','Restaurant is outside your delivery city.');
    if(!dietary(d,p.diet)||(s.cart_diets??[]).some(diet=>!dietary(d,diet)))fail('DIET_VIOLATION','Dish conflicts with your dietary profile.');
    const matching=allergenConflicts(d,[...p.allergens,...(s.cart_allergens??[])]);
    if(matching.length)fail('ALLERGEN_VIOLATION','Dish contains a listed allergen.',{allergens:matching});
    if(!Number.isSafeInteger(quantity)||quantity<1||quantity>50)fail('INVALID_QUANTITY','Quantity must be 1–50.');
    total+=d.price*quantity;
  }
  const limit=Math.min(p.budget,s.cart_limit??Infinity);
  if(total>limit)fail('BUDGET_EXCEEDED','Cart exceeds your profile budget. Increase it explicitly in your profile before ordering.',{total,budget:limit,high_value:total>2000});
  return total;
}
function orderView(o){
  const st=status(o);
  const elapsed=Math.max(0,Math.floor((Date.now()-o.placed_at)/1000));
  return {...o,status:st,elapsed_seconds:elapsed};
}

// G2: Aggregate past-order preference memory (frequent dishes, restaurants, usuals).
export function computePreferences(orders, profileObj){
  const valid=orders.filter(o=>!o.cancelled_at);
  if(!valid.length)return {order_count:0,favorite_dishes:[],favorite_restaurants:[],usual:null};
  const dishCounts=new Map(), restCounts=new Map();
  for(const o of valid){
    for(const item of o.items){
      const d=dishById.get(item.dish_id??item.id);
      if(!d)continue;
      const r=restaurantById.get(d.restaurant_id);
      const dk=dishCounts.get(d.id)??{dish_id:d.id,name:d.name,restaurant_id:r.id,restaurant_name:r.name,cuisine:r.cuisine,count:0,last_qty:item.quantity,last_at:0};
      dk.count+=item.quantity; dk.last_qty=item.quantity; dk.last_at=Math.max(dk.last_at,o.placed_at);
      dishCounts.set(d.id,dk);
      const rk=restCounts.get(r.id)??{restaurant_id:r.id,restaurant_name:r.name,cuisine:r.cuisine,orders:0,top_dish_id:d.id,top_dish_name:d.name,top_dish_qty:item.quantity,last_at:0};
      rk.orders+=1; rk.last_at=Math.max(rk.last_at,o.placed_at);
      restCounts.set(r.id,rk);
    }
  }
  const favDishes=[...dishCounts.values()].sort((a,b)=>b.count-a.count||b.last_at-a.last_at);
  const favRests=[...restCounts.values()].sort((a,b)=>b.orders-a.orders||b.last_at-a.last_at);
  // Pick the most frequent dish that is still safe/open in the user's current profile.
  const safeUsual=favDishes.find(fd=>{const d=dishById.get(fd.dish_id);return d&&safe(d,profileObj);})??null;
  return {
    order_count:valid.length,
    favorite_dishes:favDishes.slice(0,5),
    favorite_restaurants:favRests.slice(0,5),
    usual:safeUsual
  };
}

export class Commerce {
  constructor(store,userId){this.store=store;this.userId=userId;}
  async read(){return (await this.store.read(this.userId)).state;}
  async call(name,a={}){
    const id=this.userId,store=this.store;
    if(name==='search_restaurants'){const s=await this.read();return search(s.profile,a);}
    if(name==='get_menu'){
      const s=await this.read(), r=restaurantById.get(a.restaurant_id);
      if(!r)fail('RESTAURANT_NOT_FOUND','Restaurant not found.');
      const rows=[...dishById.values()].filter(d=>d.restaurant_id===r.id);
      const mapped=rows.map(d=>{
        const reasons=ineligibilityReasons(d,s.profile);
        return {...publicDish(d,s.profile),eligible:reasons.length===0,...(reasons.length?{ineligible_reasons:reasons}:{})};
      });
      const inCity=r.city===s.profile.city;
      const filtered=a.include_ineligible===true?mapped:mapped.filter(d=>d.eligible);
      return {
        restaurant:publicRestaurant(r,s.profile),
        dishes:filtered,
        in_delivery_city:inCity,
        ...(!r.is_open?{warning:'Restaurant is currently closed and cannot take orders.'}:!inCity?{warning:'Restaurant is outside your delivery city ('+s.profile.city+').'}:{})
      };
    }
    if(name==='view_cart')return cartView(await this.read());
    if(name==='track_order'){
      const s=await this.read(), o=a.order_id?s.orders.find(o=>o.id===a.order_id):s.orders.at(-1);
      if(!o)fail('ORDER_NOT_FOUND','Order not found.');
      return {order:orderView(o)};
    }
    return store.mutate(id,s=>{
      if(name==='add_to_cart'){
        const d=dishById.get(a.dish_id);if(!d)fail('DISH_NOT_FOUND','Dish not found.');
        const q=a.quantity??1;if(!Number.isSafeInteger(q)||q<0||q>50)fail('INVALID_QUANTITY','Quantity must be 0–50.');
        let cart=a.replace_cart===true?[]:s.cart.map(i=>({...i}));
        if(a.replace_cart){s.cart_limit=null;s.cart_diets=[];s.cart_allergens=[];}
        if(a.max_total!==undefined)s.cart_limit=Math.min(s.cart_limit??Infinity,a.max_total);
        if(a.diet)s.cart_diets=[...new Set([...(s.cart_diets??[]),a.diet])];
        if(a.exclude_allergens)s.cart_allergens=[...new Set([...(s.cart_allergens??[]),...a.exclude_allergens])];
        if(a.replace_dish_id)cart=cart.filter(i=>i.dish_id!==a.replace_dish_id);
        const old=cart.find(i=>i.dish_id===d.id), newQ=a.operation==='set'?q:(old?.quantity??0)+q;
        cart=cart.filter(i=>i.dish_id!==d.id);
        if(newQ>0)cart.push({dish_id:d.id,quantity:newQ});
        validateCart(s,cart);s.cart=cart;invalidate(s);return cartView(s);
      }
      if(name==='remove_from_cart'){
        s.cart=s.cart.filter(i=>i.dish_id!==a.dish_id);invalidate(s);return cartView(s);
      }
      if(name==='clear_cart'){s.cart=[];s.cart_limit=null;s.cart_diets=[];s.cart_allergens=[];s.imported_group_items=[];invalidate(s);return cartView(s);}
      if(name==='preview_order'){
        if(!s.cart.length)fail('EMPTY_CART','Your cart is empty.');
        validateCart(s);
        const cart=cartView(s); const confirmation_id=secret();
        s.confirmation={id:confirmation_id,version:s.cart_version,expires_at:Date.now()+5*60*1000,phase:1};
        return {...cart,confirmation_id,expires_at:s.confirmation.expires_at,address:s.profile.address,requires_confirmation:true};
      }
      if(name==='place_order'){
        const c=s.confirmation;
        if(!c||c.id!==a.confirmation_id||c.version!==s.cart_version||Date.now()>=c.expires_at)fail('INVALID_CONFIRMATION','Use a valid unexpired confirmation id from the current cart preview.');
        if(!s.cart.length)fail('EMPTY_CART','Your cart is empty.');
        validateCart(s);
        const cart=cartView(s);
        if(cart.total>2000&&c.phase===1){
          const next=secret();s.confirmation={...c,id:next,phase:2,expires_at:Date.now()+5*60*1000};
          return {requires_second_confirmation:true,confirmation_id:next,expires_at:s.confirmation.expires_at,total:cart.total,message:'This order exceeds ₹2,000. Get a second explicit user confirmation before placing it.'};
        }
        const order={id:'ORD-'+crypto.randomUUID(),items:cart.items,total:cart.total,currency:'INR',address:s.profile.address,placed_at:Date.now(),delivery_eta:cart.delivery_eta};
        s.orders.push(order);s.cart=[];s.cart_limit=null;s.cart_diets=[];s.cart_allergens=[];invalidate(s);return {order:orderView(order)};
      }
      if(name==='cancel_order'){
        const o=s.orders.find(o=>o.id===a.order_id);
        if(!o)fail('ORDER_NOT_FOUND','Order not found.');
        if(!['PLACED','ACCEPTED'].includes(status(o)))fail('CANCEL_NOT_ALLOWED','Orders can be cancelled before preparation starts.');
        o.cancelled_at=Date.now();return {order:orderView(o)};
      }
      fail('UNKNOWN_TOOL','Unknown commerce operation.');
    });
  }
  async updateProfile(input){
    return this.store.mutate(this.userId,s=>{
      let p;try{p=profile(input,s.profile);}catch(e){fail('INVALID_PROFILE',e.message);}
      s.profile=p;
      s.cart=s.cart.filter(i=>safe(dishById.get(i.dish_id),p));
      if(cartView(s).total>Math.min(p.budget,s.cart_limit??Infinity))s.cart=[];
      invalidate(s);return {profile:p,cart:cartView(s)};
    });
  }
  async orders(){return (await this.read()).orders.map(orderView).reverse();}
  async preferences(){const s=await this.read();return computePreferences(s.orders,s.profile);}
  async importGroupCart(code){
    const group=await this.store.getGroup(code);
    if(group.host_user_id!==this.userId)fail('FORBIDDEN','Only the group host can import this group cart.',{},403);
    if(!group.items.length)fail('EMPTY_GROUP','No friends have added items to this group order yet.');
    return this.store.mutate(this.userId,s=>{
      s.imported_group_items??=[];
      const importedSet=new Set(s.imported_group_items);
      const added=[], skipped=[], already_imported=[];
      let mutated=false;
      for(const item of group.items){
        const key=`${code}:${item.item_id}`;
        if(importedSet.has(key)){
          already_imported.push({guest_name:item.guest_name,name:item.name,quantity:item.quantity});
          continue;
        }
        const candidate=s.cart.map(i=>({...i}));
        const existing=candidate.find(i=>i.dish_id===item.dish_id);
        const nextQty=(existing?.quantity??0)+item.quantity;
        const filtered=candidate.filter(i=>i.dish_id!==item.dish_id);
        filtered.push({dish_id:item.dish_id,quantity:nextQty});
        try{
          validateCart(s,filtered);
          s.cart=filtered;
          importedSet.add(key);
          mutated=true;
          added.push({guest_name:item.guest_name,name:item.name,quantity:item.quantity});
        }catch(e){
          skipped.push({guest_name:item.guest_name,name:item.name,reason:e.message,code:e.code});
        }
      }
      if(mutated){
        s.imported_group_items=[...importedSet].slice(-200);
        invalidate(s);
      }
      return {cart:cartView(s),added,skipped,already_imported};
    });
  }
}
