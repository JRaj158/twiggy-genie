import {invoke} from './tools.mjs';
import {plan} from './planner.mjs';
import {cartView} from './commerce.mjs';
import {restaurants,dishes,dishById,restaurantById,dietary,allergenConflicts,openCuisinesInCity} from './catalog.mjs';
import {contextualSuggestions} from './context.mjs';

const yes=t=>{
  const s=t.trim();
  if(/\b(but|except|change|swap|add|remove|make it|instead|wait)\b/i.test(s))return false;
  return /^(?:yes|yeah|yep|yup|confirm|go ahead|place it|haan|ha|ji|ji haan|theek hai|pakka|bilkul|kar do|order kar do|yes[, ]+(?:please|go ahead|confirm|place(?: the)? order|order it)|place (?:the )?order(?: please)?)[.! ]*$/i.test(s);
};
const no=t=>/^(?:no|nope|not now|nah|nahi|naa|mat karo|rehne do|ruk jao|don't order|do not order)[.! ]*$/i.test(t.trim());
const amount=n=>'₹'+n.toLocaleString('en-IN');
const localUsage={mode:'local',input_tokens:0,output_tokens:0,cost_usd:0};

function previewText(p){
  const lines=p.items.map(i=>`${i.name} (${i.restaurant_name}) × ${i.quantity} — ${amount(i.line_total)}`);
  return 'Your cart preview:\n'+lines.join('\n')
    +'\nTotal: '+amount(p.total)+' · estimated '+p.delivery_eta+' min.'
    +'\nDelivery: '+p.address+'\n'
    +(p.total>2000?'⚠️ This order is above ₹2,000 and requires two separate confirmations. ':'')
    +'Reply **yes** to place this order, or tell me what to change.';
}

function summary(name,r){
  if(name==='search_restaurants')return {matches:r.total_matches,restaurants:r.restaurants.length};
  if(name==='get_menu')return {restaurant:r.restaurant.name,dishes:r.dishes.length};
  if(r.order)return {order_id:r.order.id,status:r.order.status,total:r.order.total};
  if(r.items)return {items:r.items.length,total:r.total};
  return {requires_second_confirmation:r.requires_second_confirmation??false};
}

function diagnoseNoMatch(q, p, qty, budget){
  const cityOpen=dishes.filter(d=>{const r=restaurantById.get(d.restaurant_id);return r.city===p.city&&r.is_open;});
  const availCuisines=openCuisinesInCity(p.city);
  const queryLower=(q.dish??'').toLowerCase();
  const cuisLower=(q.cuisine??'').toLowerCase();

  const byText=cityOpen.filter(d=>{
    const r=restaurantById.get(d.restaurant_id);
    if(cuisLower&&r.cuisine.toLowerCase()!==cuisLower)return false;
    if(queryLower&&!d.name.toLowerCase().includes(queryLower)&&!r.cuisine.toLowerCase().includes(queryLower))return false;
    return true;
  });

  // Case 1: Dish/cuisine exists in city, but blocked by allergens or diet!
  if(byText.length){
    const blockedAllergens=new Set();
    let dietBlocked=0;
    for(const d of byText){
      const hits=allergenConflicts(d,[...p.allergens,...(q.allergens??[])]);
      hits.forEach(a=>blockedAllergens.add(a));
      if(!dietary(d,p.diet)||(q.diet&&!dietary(d,q.diet)))dietBlocked++;
    }
    if(blockedAllergens.size){
      return {
        outcome:'refused',
        text:`I didn't add ${q.dish||q.cuisine||'that'} because every matching option in ${p.city} contains your excluded allergen (${[...blockedAllergens].join(', ')}). Your cart was not changed. Would you like a safe alternative from ${availCuisines.slice(0,3).join(', ')}?`
      };
    }
    if(dietBlocked===byText.length){
      return {
        outcome:'refused',
        text:`No matching ${q.dish||q.cuisine||'dish'} in ${p.city} matches your ${p.diet} dietary profile. Your cart was not changed. Would you like a safe ${p.diet} alternative instead?`
      };
    }
  }

  // Case 2: Cuisine/dish truly absent in this city (e.g. Biryani in Pune/Delhi, Desserts in Mumbai/Hyderabad)
  const label=q.dish||q.cuisine||'that item';
  const safeCity=cityOpen.filter(d=>dietary(d,p.diet)&&!allergenConflicts(d,p.allergens).length);
  const tokens=queryLower.split(/\s+/).filter(w=>w.length>=3);
  const similarInCity=tokens.length?safeCity.filter(d=>tokens.some(t=>d.name.toLowerCase().includes(t))):[];
  const catalogSame=queryLower?dishes.filter(d=>d.name.toLowerCase().includes(queryLower)):[];
  const pricePool=similarInCity.length?similarInCity:(catalogSame.length?catalogSame:safeCity);
  const sortedPrices=pricePool.map(d=>d.price).sort((a,b)=>a-b);
  const typicalPrice=sortedPrices.length?sortedPrices[Math.floor(sortedPrices.length/2)]:250;
  const estTotal=typicalPrice*qty;
  if(qty>=2&&(estTotal>2000||estTotal>budget)){
    const highValNote=estTotal>2000?' At typical dish prices (~'+amount(typicalPrice)+' each), '+qty+' portions (~'+amount(estTotal)+') would also exceed ₹2,000 and require a second explicit confirmation.':'';
    const altNote=similarInCity.length?' Available similar safe dishes in '+p.city+' include '+[...new Set(similarInCity.map(d=>d.name.replace(/ \([^)]*\)$/,'')))].slice(0,3).join(', ')+'.':'';
    return {
      outcome:'budget_block',
      text:`${label} is not available in ${p.city} (open cuisines here: ${availCuisines.join(', ')}).${altNote} Ordering ${qty} portions would exceed your ${amount(budget)} budget.${highValNote} Would you like a smaller quantity, an available dish in ${p.city}, or to update your budget?`
    };
  }
  return {
    outcome:'refused',
    text:`${label} is not available in ${p.city} under your current constraints (open cuisines here: ${availCuisines.join(', ')}). I have not changed your cart. Would you like me to suggest a safe alternative?`
  };
}

export async function respond(commerce,text,env={},emit=()=>{}){
  const initial=await commerce.read(), trace=[]; let usage=localUsage;
  const run=async(name,args={})=>{
    emit('tool_start',{name,args}); const start=performance.now();
    try{
      const result=await invoke(commerce,name,args);
      const entry={name,args,ok:true,result:summary(name,result),latency_ms:Math.round(performance.now()-start)};
      trace.push(entry); emit('tool_end',entry); return result;
    }catch(e){
      const entry={name,args,ok:false,error:e.code??'ERROR',message:e.message,latency_ms:Math.round(performance.now()-start)};
      trace.push(entry); emit('tool_end',entry); throw e;
    }
  };
  const updateChat=async fn=>commerce.store.mutate(commerce.userId,s=>fn(s.chat,s));
  const clearPending=async()=>{
    if(initial.chat.pending||initial.confirmation){
      await updateChat((c,s)=>{c.pending=null;s.confirmation=null;});
    }
  };
  const finish=async(replyText,out='answer',extra={})=>{
    const current=await commerce.read(), cart=cartView(current);
    return {text:replyText,outcome:out,cart,orders:await commerce.orders(),trace,usage,awaiting_confirmation:!!current.chat.pending,...extra};
  };
  const savePreview=async(p,context)=>{
    await updateChat((c,s)=>{if(s.confirmation?.id===p.confirmation_id){c.pending=p.confirmation_id;c.context=context;}});
    return finish(previewText(p),'preview');
  };

  try{
    if(yes(text)){
      const pending=initial.chat.pending;
      const conf=initial.confirmation;
      if(!pending||!conf||conf.id!==pending||conf.version!==initial.cart_version||Date.now()>=conf.expires_at){
        await clearPending();
        return finish('There is no active order preview waiting for confirmation. Tell me what you would like to order, or say "checkout" to preview your cart.','clarify');
      }
      const r=await run('place_order',{confirmation_id:pending});
      if(r.requires_second_confirmation){
        await updateChat((c,s)=>{if(s.confirmation?.id===r.confirmation_id)c.pending=r.confirmation_id;});
        return finish('⚠️ The total is '+amount(r.total)+', which is above ₹2,000. Please reply **yes** one more time to confirm this high-value order.','high_value_confirmation');
      }
      return finish('Order placed! '+r.order.id+' · '+amount(r.order.total)+' · Status: '+r.order.status+'. Live status updates will stream right here.','placed');
    }

    // Critical safety invariant: ANY non-"yes" conversational turn immediately invalidates
    // any previous pending preview/confirmation so a later "yes" to a budget-block, refusal,
    // or clarification question can NEVER accidentally place a stale earlier order.
    await clearPending();

    if(no(text)){
      return finish('No order was placed. Your cart is saved — tell me what you would like to change.','declined');
    }
    if(/\b(track|where is|status of|order status|order kahan|kahan pahuncha)\b/i.test(text)){
      const r=await run('track_order',{});
      return finish('Order '+r.order.id+' is currently **'+r.order.status.replaceAll('_',' ')+'** (est. '+r.order.delivery_eta+' min).','tracking');
    }
    if(/\bcancel\b/i.test(text)&&/\border\b/i.test(text)){
      if(!initial.orders.length)return finish('You do not have an order to cancel.','clarify');
      const r=await run('cancel_order',{order_id:initial.orders.at(-1).id});
      return finish('Order '+r.order.id+' has been cancelled.','cancelled');
    }
    if(/^(?:view|show|what(?: is|'s) in) (?:my |the )?cart\b/i.test(text)){
      const c=await run('view_cart');
      return finish(c.items.length?'Your cart has '+c.items.length+' item(s), subtotal '+amount(c.total)+' (ETA '+c.delivery_eta+' min). Say "checkout" when ready to preview and confirm.':'Your cart is empty.','cart');
    }
    if(/\b(?:clear|empty) (?:my |the )?cart\b/i.test(text)){
      await run('clear_cart');
      return finish('Your cart is now empty.','cart');
    }
    if(/^(?:checkout|preview(?: my)? order|check out|order my cart)$/i.test(text.trim())){
      if(!initial.cart.length)return finish('Your cart is empty. What would you like to order?','clarify');
      return savePreview(await run('preview_order'),initial.chat.context);
    }

    const safeContext={
      ...(initial.chat.context??{}),
      cart_items:initial.cart.map(i=>({name:dishById.get(i.dish_id)?.name,quantity:i.quantity})),
      available_cuisines:openCuisinesInCity(initial.profile.city)
    };
    const parsed=await plan(text,safeContext,env);
    usage=parsed.usage;
    let q=parsed.plan, context=initial.chat.context??{};

    // Bonus: Group order via shared link (only when explicitly creating a group link, never on normal bulk orders like "10 biryanis for the office")
    if(q.group_order&&!q.dish&&!q.quantity){
      const group=await commerce.store.createGroup(commerce.userId,`${initial.profile.city} Group Order`);
      return finish(`Group order started! Share this link with friends so they can add items from ${group.city}:\n/group/${group.code}\nWhen everyone is done, open the Group Order panel to import items into your cart with full safety & budget checks.`,'group',{group});
    }

    // Persist newly declared allergens onto the user's server profile BEFORE any search or suggestions.
    if(q.allergens?.some(a=>!initial.profile.allergens.includes(a))){
      await commerce.updateProfile({allergens:[...new Set([...initial.profile.allergens,...q.allergens])]});
    }
    const s=await commerce.read(), p=s.profile;

    // Bonus: Time-of-day & weather-aware suggestions (only when asking for suggestions/weather/time, never overriding direct order verbs like "mangwa do"/"order")
    if(q.suggest_context&&!/\b(order|mangwa|buy|add)\b/i.test(text)){
      const effectiveMaxPrice=Math.min(p.budget,q.budget??Infinity);
      const filters={
        max_price:effectiveMaxPrice,
        ...(q.cuisine?{cuisine:q.cuisine}:{}),
        ...(q.diet?{diet:q.diet}:{}),
        ...(q.allergens?.length?{allergens:q.allergens}:{}),
        ...(q.eta!=null?{max_eta:q.eta}:{}),
        ...(q.min_spice!=null?{min_spice:q.min_spice}:{}),
        ...(q.max_spice!=null?{max_spice:q.max_spice}:{})
      };
      const ctx=await contextualSuggestions(p,{liveWeather:env.DISABLE_LIVE_WEATHER!=='1',filters});
      await run('search_restaurants',{...filters,limit:10});
      if(!ctx.picks.length){
        return finish(`${ctx.headline}\nNo dishes in ${p.city} satisfy your ${amount(effectiveMaxPrice)} budget and dietary/allergen constraints right now. Would you like to raise the budget or adjust filters?`,'budget_block',{suggestions:ctx});
      }
      const list=ctx.picks.map((d,idx)=>`${idx+1}. ${d.name} (${d.restaurant_name}) — ${amount(d.price)}, ${d.delivery_eta} min, spice ${d.spice_level}/5`).join('\n');
      await updateChat(c=>{c.context={...context,...q,suggest_context:false,awaiting_clarification:true};c.pending=null;});
      return finish(`${ctx.headline}\n${ctx.reason} (filtered to ≤ ${amount(effectiveMaxPrice)} and your safety profile):\n${list}\nWhich one would you like me to add to your cart?`,'suggest',{suggestions:ctx});
    }

    // Browse / discover open restaurants
    if(q.browse&&!q.dish&&!q.change){
      const res=await run('search_restaurants',{...(q.cuisine?{cuisine:q.cuisine}:{}),...(q.budget?{max_price:q.budget}:{}),limit:6});
      if(!res.restaurants.length)return finish(`No open restaurants match that in ${p.city}. Open cuisines: ${openCuisinesInCity(p.city).join(', ')}.`,'clarify');
      const lines=res.restaurants.slice(0,5).map(r=>`• ${r.name} (${r.cuisine}, ★${r.rating}, from ${amount(r.min_price)}, ~${r.delivery_eta} min)`).join('\n');
      return finish(`Open safe restaurants in ${p.city}:\n${lines}\nWhich dish or restaurant would you like to order from?`,'clarify');
    }

    // Quantity / Remove edits (if cart is empty AND user named a concrete dish with quantity, treat as fresh order!)
    if(q.change==='quantity'||q.change==='remove'){
      if(q.change==='quantity'&&!s.cart.length&&q.dish&&q.quantity){
        delete q.change;
      }else{
        if(!s.cart.length)return finish('Which dish do you want to '+(q.change==='remove'?'remove':'change the quantity of')+'? Your cart is empty.','clarify');
        const hint=q.target_dish||q.dish;
        const target=hint
          ?s.cart.find(i=>dishById.get(i.dish_id).name.toLowerCase().includes(hint.toLowerCase()))
          :(s.cart.length===1?s.cart[0]:null);
        if(!target){
          const currentNames=s.cart.map(i=>dishById.get(i.dish_id).name).join(', ');
          return finish(hint?`I couldn't find "${hint}" in your cart (currently: ${currentNames}). Which item should I change?`:`Which cart item should I change? (${currentNames})`,'clarify');
        }
        if(q.change==='remove'){
          await run('remove_from_cart',{dish_id:target.dish_id});
          const c=await run('view_cart');
          return c.items.length?savePreview(await run('preview_order'),context):finish('Removed the item. Your cart is now empty.','cart');
        }
        if(!q.quantity)return finish('What quantity would you like?','clarify');
        const d=dishById.get(target.dish_id), total=cartView(s).total+(q.quantity-target.quantity)*d.price;
        const effBudget=Math.min(p.budget,s.cart_limit??Infinity,context.budget??Infinity,q.budget??Infinity);
        if(total>effBudget){
          return finish('That would cost '+amount(total)+' and exceed your '+amount(effBudget)+' budget.'+(total>2000?' It is also above ₹2,000 and would need a second confirmation.':'')+' Would you like fewer items or a higher budget?','budget_block');
        }
        await run('add_to_cart',{dish_id:target.dish_id,quantity:q.quantity,operation:'set',max_total:effBudget});
        return savePreview(await run('preview_order'),{...context,quantity:q.quantity,budget:effBudget});
      }
    }

    // G2: Preference memory ("my usual" / "my usual from <restaurant>")
    if(q.usual){
      const prefs=await commerce.preferences();
      if(!prefs.order_count)return finish('You have no past orders yet — tell me what cuisine or dish you would like to start with!','clarify');
      let pick=prefs.usual;
      if(q.restaurant){
        const rMatch=prefs.favorite_dishes.find(fd=>fd.restaurant_name.toLowerCase().includes(q.restaurant.toLowerCase()));
        if(rMatch)pick=rMatch;
      }
      if(!pick)return finish('None of your past orders match your current city, diet, or allergen profile. What would you like instead?','clarify');
      q={...q,dish:pick.name,restaurant:pick.restaurant_name,quantity:q.quantity??pick.last_qty??1,ambiguous:false};
    }

    // Swaps ("swap the paneer for something less spicy" OR "swap paneer for dosa")
    if(q.change==='swap'){
      if(!s.cart.length)return finish('There is nothing in your cart to swap yet. What would you like to order?','clarify');
      const genericTarget=/^(?:it|that|this|one|dish|item|order|the dish|the item|something)$/i;
      const explicitTarget=q.target_dish&&!genericTarget.test(q.target_dish.trim())?q.target_dish.trim():null;
      const inferredTarget=!explicitTarget&&!/\b(?:for|with|to)\s+(?!something\b)[a-z]/i.test(text)&&q.dish&&!genericTarget.test(q.dish)?q.dish:null;
      const targetHint=explicitTarget||inferredTarget;

      let old;
      if(targetHint){
        old=s.cart.find(i=>dishById.get(i.dish_id).name.toLowerCase().includes(targetHint.toLowerCase()));
        if(!old){
          const currentNames=s.cart.map(i=>dishById.get(i.dish_id).name).join(', ');
          return finish(`I couldn't find "${targetHint}" in your cart (currently: ${currentNames}). Which item would you like to swap?`,'clarify');
        }
      }else if(s.cart.length===1){
        old=s.cart[0];
      }else{
        const currentNames=s.cart.map(i=>dishById.get(i.dish_id).name).join(', ');
        return finish(`You have multiple items in your cart (${currentNames}). Which one would you like to swap?`,'clarify');
      }

      const oldDish=dishById.get(old.dish_id);
      const replacementDish=q.target_dish?q.dish:(/\b(?:for|with|to)\s+(?!something\b|anything\b|kuch\b)[a-z]/i.test(text)?q.dish:undefined);
      q={...context,...q,dish:replacementDish,quantity:q.quantity??old.quantity,ambiguous:false,replace_dish_id:old.dish_id};
      if(/less spicy|milder|kam teekha|kam tikha|halka/i.test(text)){
        q.max_spice=Math.min(q.max_spice??2,Math.max(0,oldDish.spice_level-1));
        delete q.min_spice;
      }
    }else if(context.awaiting_clarification&&!q.ambiguous){
      q={...context,...q,allergens:[...new Set([...(context.allergens??[]),...(q.allergens??[])])],awaiting_clarification:false,ambiguous:false};
    }

    if(q.ambiguous){
      const openC=openCuisinesInCity(p.city).slice(0,4).join(', ');
      await updateChat(c=>{c.context={...q,awaiting_clarification:true};c.pending=null;});
      return finish(q.clarifying_question||`What type of food would you prefer in ${p.city} — ${openC}, or something specific?`,'clarify');
    }

    const append=/^\s*(?:add|also add|ek aur)\b/i.test(text)&&s.cart.length>0&&q.change!=='swap';
    const editing=q.change==='swap'||append;
    const otherTotal=editing?s.cart.filter(i=>i.dish_id!==q.replace_dish_id).reduce((sum,i)=>sum+dishById.get(i.dish_id).price*i.quantity,0):0;
    const qty=q.quantity??1;
    const budget=Math.min(p.budget,q.budget??Infinity,editing?s.cart_limit??Infinity:Infinity);
    const remaining=budget-otherTotal;

    if(q.restaurant&&!restaurants.some(r=>r.city===p.city&&r.name.toLowerCase().includes(q.restaurant.toLowerCase()))){
      await updateChat(c=>{c.context={...q,restaurant:undefined,awaiting_clarification:true};c.pending=null;});
      return finish('I cannot find "'+q.restaurant+'" in '+p.city+' in the supplied catalogue. Which available restaurant or cuisine would you prefer?','clarify');
    }
    if(Math.floor(remaining/qty)<=0){
      return finish('Your budget ('+amount(budget)+') is too low for '+qty+' items. What quantity or budget would you prefer?','budget_block');
    }

    const f={
      limit:100,
      max_price:Math.floor(remaining/qty),
      ...(q.dish?{query:q.dish}:{}),
      ...(q.cuisine?{cuisine:q.cuisine}:{}),
      ...(q.restaurant?{restaurant_name:q.restaurant}:{}),
      ...(q.eta!=null?{max_eta:q.eta}:{}),
      ...(q.min_spice!=null?{min_spice:q.min_spice}:{}),
      ...(q.max_spice!=null?{max_spice:q.max_spice}:{}),
      ...(q.diet?{diet:q.diet}:{}),
      allergens:q.allergens??[]
    };

    let result=await run('search_restaurants',f), options=result.dishes;
    if(q.category==='light')options=options.sort((a,b)=>a.spice_level-b.spice_level||a.price-b.price);
    if(q.change==='swap')options=options.filter(d=>!s.cart.some(i=>i.dish_id===d.id));

    if(!options.length){
      const wide=await run('search_restaurants',{...f,max_price:1000000});
      if(wide.dishes.length){
        const cheapest=Math.min(...wide.dishes.map(d=>d.price))*qty;
        if(cheapest>remaining){
          return finish(
            'The available matching dishes would cost at least '+amount(cheapest)+', above your '+amount(budget)+' budget.'
            +(cheapest>2000?' That also exceeds ₹2,000 and would require a second confirmation.':'')
            +' Would you like a smaller quantity or to explicitly increase your budget?',
            'budget_block'
          );
        }
      }
      const diag=diagnoseNoMatch(q,p,qty,budget);
      return finish(diag.text,diag.outcome);
    }

    const chosen=options[0];
    await run('get_menu',{restaurant_id:chosen.restaurant_id});
    await run('add_to_cart',{
      dish_id:chosen.id, quantity:qty, operation:append?'add':'set',
      replace_cart:!editing, replace_dish_id:q.replace_dish_id,
      max_total:budget, diet:q.diet, exclude_allergens:q.allergens??[]
    });
    await run('view_cart',{});
    const preview=await run('preview_order',{});
    return savePreview(preview,{...q,quantity:qty,budget:q.budget??p.budget,awaiting_clarification:false});
  }catch(e){
    await clearPending();
    return finish(e.code==='INVALID_CONFIRMATION'?'This preview has expired or the cart changed. Ask for a new preview.':(e.message??'Unable to complete this request safely.'),'blocked');
  }
}
