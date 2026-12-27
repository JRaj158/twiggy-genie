import {z} from 'zod';
import {baseNames,cuisines,restaurants,allergen,normalizeDiet} from './catalog.mjs';

const numbers={
  one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,
  ek:1,aik:1,do:2,teen:3,chaar:4,char:4,paanch:5,panch:5,chhe:6,saat:7,aath:8,nau:9,das:10
};
const num=s=>numbers[s]??Number(s);
const numberPattern='(\\d+|one|two|three|four|five|six|seven|eight|nine|ten|ek|aik|do|teen|chaar|char|paanch|panch|chhe|saat|aath|nau|das)';
const esc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const contains=(t,s)=>new RegExp('\\b'+esc(s.toLowerCase())+'\\b','i').test(t);

const schema=z.object({
  dish:z.string().max(100).optional(),
  target_dish:z.string().max(100).optional(),
  cuisine:z.string().max(100).optional(),
  restaurant:z.string().max(100).optional(),
  quantity:z.number().int().min(1).max(50).optional(),
  budget:z.number().positive().max(1000000).optional(),
  eta:z.number().positive().max(240).optional(),
  min_spice:z.number().int().min(0).max(5).optional(),
  max_spice:z.number().int().min(0).max(5).optional(),
  diet:z.enum(['veg','nonveg','jain','eggetarian']).optional(),
  allergens:z.array(z.string().max(40)).optional(),
  category:z.enum(['dessert','light','meal']).optional(),
  change:z.enum(['quantity','swap','remove']).optional(),
  usual:z.boolean().optional(),
  suggest_context:z.boolean().optional(),
  group_order:z.boolean().optional(),
  browse:z.boolean().optional(),
  ambiguous:z.boolean().optional(),
  clarifying_question:z.string().max(240).optional()
});

const allergenWordMap={
  peanut:'peanut',peanuts:'peanut',groundnut:'peanut',groundnuts:'peanut',mungfali:'peanut',moongfali:'peanut',
  treenut:'tree_nut',treenuts:'tree_nut',nut:'tree_nut',nuts:'tree_nut',
  cashew:'tree_nut',cashews:'tree_nut',kaju:'tree_nut',almond:'tree_nut',almonds:'tree_nut',badam:'tree_nut',walnut:'tree_nut',walnuts:'tree_nut',pistachio:'tree_nut',pistachios:'tree_nut',
  dairy:'dairy',milk:'dairy',lactose:'dairy',doodh:'dairy',cheese:'dairy',curd:'dairy',cream:'dairy',ghee:'dairy',
  gluten:'gluten',wheat:'gluten',maida:'gluten',gehun:'gluten',
  soy:'soy',soya:'soy',soybean:'soy',soybeans:'soy',
  egg:'egg',eggs:'egg',anda:'egg',ande:'egg',
  shellfish:'shellfish',prawn:'shellfish',prawns:'shellfish',shrimp:'shellfish',shrimps:'shellfish',crab:'shellfish',crabs:'shellfish',jhinga:'shellfish'
};
const listConnectors=new Set(['and','or','nor','any','all','also','plus','added','strictly','aur','ya','&','/','tree','traces','of','products','items']);

// Extract multi-allergen lists accurately (e.g. "without peanuts and dairy", "no dairy or peanuts",
// "no peanuts, dairy, and soy", "gluten-free and dairy-free", "bina mungfali aur doodh").
// Also returns cleaned text with exclusion spans removed so excluded words aren't misread as requested dishes.
export function extractAllergens(text){
  const found=new Set();
  const ranges=[];

  // 1. Prefix triggers: no / without / avoid / allergic to / free of / exclude / bina ...
  const prefixRe=/(?:^|[\s,;(])(?:no|without|avoid|avoiding|allergic\s+to|allergy\s+to|free\s+of|exclude|excluding|except|bina|don't\s+want|do\s+not\s+want)\s+/gi;
  let m;
  while((m=prefixRe.exec(text))!==null){
    const start=m.index;
    let pos=prefixRe.lastIndex;
    let matchedAny=false;
    const tail=text.slice(pos);
    const tokenRe=/[a-zA-Z]+|[&/,.;!?]/g;
    let tm, lastEnd=0;
    while((tm=tokenRe.exec(tail))!==null){
      const raw=tm[0], lower=raw.toLowerCase();
      if(/[.;!?]/.test(raw))break;
      if(raw===','||raw==='&'||raw==='/'){
        // Allow commas/slashes to continue list only if upcoming tokens contain another allergen
        continue;
      }
      if(allergenWordMap[lower]){
        found.add(allergenWordMap[lower]);
        matchedAny=true;
        lastEnd=tm.index+raw.length;
        continue;
      }
      if(listConnectors.has(lower)){
        continue;
      }
      break;
    }
    if(matchedAny)ranges.push([start, pos+lastEnd]);
  }

  // 2. Suffix triggers: "gluten-free", "dairy free", "peanut allergy", "mungfali mat dalna"
  const suffixRe=/\b(peanuts?|groundnuts?|mungfali|moongfali|tree\s*nuts?|nuts?|cashews?|almonds?|dairy|milk|lactose|doodh|gluten|wheat|maida|soy|soya|eggs?|anda|shellfish|prawns?|shrimp|crab|jhinga)(?:[- ]free|\s+(?:mat(?:\s+dalna)?|nahi(?:\s+chahiye)?|allergy))\b/gi;
  while((m=suffixRe.exec(text))!==null){
    const key=m[1].toLowerCase().replace(/\s+/g,'');
    const mapped=allergenWordMap[key]||allergen(m[1]);
    if(mapped)found.add(mapped);
    ranges.push([m.index, m.index+m[0].length]);
  }

  // Build cleaned text with exclusion spans blanked out so dish extraction never confuses excluded allergens with requested dishes.
  let cleaned=text;
  if(ranges.length){
    const merged=[];
    for(const r of ranges.sort((a,b)=>a[0]-b[0])){
      if(!merged.length||r[0]>merged.at(-1)[1])merged.push([...r]);
      else merged.at(-1)[1]=Math.max(merged.at(-1)[1],r[1]);
    }
    let out='', cursor=0;
    for(const [s,e] of merged){out+=text.slice(cursor,s)+' ';cursor=e;}
    cleaned=out+text.slice(cursor);
  }
  return {allergens:[...found], cleaned:cleaned.toLowerCase().trim()};
}

function extractDishFromSegment(seg){
  const s=seg.toLowerCase().trim();
  for(const name of baseNames){
    if(s.includes(name.toLowerCase()))return name;
  }
  if(/\bchicken biryanis?\b/.test(s))return 'Hyderabadi Chicken Biryani';
  for(const kw of ['paneer','biryani','dosa','noodles','pizza','rice','salad','roll','chicken','prawn','idli','paratha','thali','khichdi','vada','brownie','custard','rasmalai','jamun','chikki','upma','bhaji','puri','dabeli','chaat','mutton','fish','crab','manchurian','rogan']){
    if(contains(s,kw))return kw;
  }
  return undefined;
}

export function parseLocal(text,context={}){
  const t=text.toLowerCase().trim(), result={};

  // Group order trigger (returns early since group creation takes no dish filters)
  if(/\b(group order|share(?:d)? (?:cart|link|order)|order with friends|dosto ke saath)\b/.test(t)){
    result.group_order=true;
    return result;
  }

  // Weather / time-of-day contextual suggestions flag (DO NOT return early — extract all constraints too!)
  if(/\b(weather|mausam|barish|baarish|rain|garmi|thandi|time of day|right now|aaj kya khau|what(?:'s| is) good (?:now|today|for this weather)|suggest (?:something |dinner |lunch |breakfast |snacks? )?(?:for )?(?:weather|now|right now|tonight|today|breakfast|lunch|dinner|evening|snacks?))\b/.test(t)){
    result.suggest_context=true;
  }

  // Extract allergens FIRST and produce exclusion-stripped text for dish matching
  const {allergens, cleaned}=extractAllergens(text);
  result.allergens=allergens;

  // 1. Parse ETA FIRST (time units)
  const eta=t.match(/(?:in|within|under|below)\s*(\d+)\s*(?:mins?|minutes?)\b/)
    ||t.match(/(\d+)\s*(?:mins?|minutes?)\s*(?:mein|me|ke andar)\b/);
  if(eta)result.eta=Number(eta[1]);
  else if(/\b(jaldi|fast|quick delivery)\b/.test(t))result.eta=30;

  // 2. Strip time spans before extracting monetary budget so "within 30 minutes" NEVER becomes ₹30!
  const tNoTime=t
    .replace(/\b(?:in|within|under|below)\s*\d+\s*(?:mins?|minutes?|hrs?|hours?)\b/g,' ')
    .replace(/\b\d+\s*(?:mins?|minutes?|hrs?|hours?)\s*(?:mein|me|ke andar)?\b/g,' ');

  const budget=tNoTime.match(/(?:under|below|within|budget(?: of)?|up to|max(?:imum)?|less than)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)(?!\s*(?:mins?|minutes?|hrs?|hours?|plates?|pieces?|portions?|items?|people|persons?)\b)/)
    ||tNoTime.match(/(?:₹|rs\.?)\s*(\d[\d,]*)\b/)
    ||tNoTime.match(/\b(\d[\d,]*)\s*(?:ke andar|tak|se kam|budget|max|rs\.?|rupees|inr)\b/);
  if(budget)result.budget=Number(budget[1].replaceAll(',',''));

  // Spice level extraction (0–5 scale)
  if(/\b(no spice|zero spice|bina mirch|not spicy at all)\b/.test(t))result.max_spice=0;
  else if(/less spicy|not spicy|mild|milder|low spice|kam teekha|kam tikha|feeka|halka/.test(t))result.max_spice=2;
  else if(/extra spicy|very spicy|bahut teekha|zyada teekha/.test(t))result.min_spice=5;
  else if(/\bspicy\b|teekha|tikha|masaledar|chatpata/.test(t))result.min_spice=4;

  // Diet extraction (English + Hinglish)
  if(/\bjain\b/.test(t))result.diet='jain';
  else if(/\beggetarian\b/.test(t))result.diet='eggetarian';
  else if(/\bnon[- ]?veg(?:etarian)?\b|maansahari/.test(t))result.diet='nonveg';
  else if(/\bveg(?:etarian)?\b|shakahari|pure veg/.test(t))result.diet='veg';

  // Cart edits vs fresh additions ("add two masala dosas" is an ADD/ORDER, NOT a quantity edit!)
  if(/\b(?:swap|replace|instead|less spicy|milder|kam teekha|kam tikha|thoda halka|badal do|ki jagah|change the)\b/.test(t)){
    result.change='swap';
  }
  if(/\b(?:remove|delete|hata do|hatao|nikal do)\b/.test(t)){
    result.change='remove';
  }
  const hasExplicitQtyEdit=/\b(?:make|change|set)\s+(?:it|that|this|(?:the\s+)?quantity)(?:\s+to)?\b/.test(t)
    ||/^(?:make)\s+(?:one|two|three|four|five|ek|do|teen|\d+)\b/.test(t)
    ||/\b(?:ek|do|teen|chaar|char|paanch|\d+)\s+(?:kar do|kardo)\b/.test(t)
    ||/\b(?:increase|decrease|update)\s+(?:the\s+)?quantity\b/.test(t);
  if(hasExplicitQtyEdit&&!result.change)result.change='quantity';

  // Quantity extraction (English + Hinglish)
  const qty=tNoTime.match(new RegExp('(?:make (?:it|that|this)(?: to)?|quantity(?: to)?|for|order|add|get me|i want|mangwa do|lao|chahiye)\\s+'+numberPattern+'\\b'))
    ||tNoTime.match(new RegExp('\\b'+numberPattern+'\\s+(?:kar do|kardo|plates?|pieces?|portions?|biryanis?|dosas?|orders?)\\b'))
    ||tNoTime.match(new RegExp('^'+numberPattern+'\\s+'));
  if(qty&&Number.isInteger(num(qty[1]))&&num(qty[1])>=1&&num(qty[1])<=50)result.quantity=num(qty[1]);

  // Explicit swap target vs replacement parsing ("swap paneer for dosa" / "paneer ki jagah dosa")
  if(result.change==='swap'){
    const swapEn=cleaned.match(/\b(?:swap|replace|change)\s+(?:the\s+|my\s+)?(.+?)\s+(?:for|with|to)\s+(.+)$/);
    const swapHi=cleaned.match(/(.+?)\s+ki\s+jagah\s+(.+)$/);
    const sm=swapEn||swapHi;
    if(sm){
      const oldSeg=sm[1].trim(), newSeg=sm[2].trim();
      result.target_dish=extractDishFromSegment(oldSeg)||oldSeg.replace(/^(the|my|this|it)\s+/,'').slice(0,40)||undefined;
      if(!/^(something|anything|kuch|thoda)\b/.test(newSeg)){
        result.dish=extractDishFromSegment(newSeg);
      }
    }else{
      result.target_dish=extractDishFromSegment(cleaned);
    }
  }else{
    result.dish=extractDishFromSegment(cleaned);
  }

  for(const c of cuisines)if(contains(cleaned,c)){result.cuisine=c;break;}
  if(/dessert|sweet dish|mithai|meetha/.test(cleaned)){result.category='dessert';result.cuisine='Desserts';}
  else if(/\blight\b|healthy/.test(cleaned))result.category='light';
  else if(/dinner|lunch|breakfast|meal|khana/.test(cleaned))result.category='meal';

  const restaurant=restaurants.find(r=>cleaned.includes(r.name.toLowerCase()));
  if(restaurant)result.restaurant=restaurant.name;
  else{
    const from=cleaned.match(/\b(?:order|get|buy|food|usual|menu)\s+(?:.*?\s+)?from\s+([^,.;!?]+?)(?=\s+(?:under|within|for|please)\b|[,.;!?]|$)/);
    if(from)result.restaurant=from[1].trim();
  }

  if(/\busual\b|same as last|repeat.*order|pichla order|mera regular/.test(t))result.usual=true;
  if(/^(?:show|list|browse|what)\s+(?:me\s+)?(?:the\s+)?(?:open\s+)?(?:restaurants|menus?|cuisines|options)\b/.test(t))result.browse=true;

  const generic=!result.dish&&!result.cuisine&&!result.restaurant&&!result.category&&!result.diet&&result.min_spice==null&&result.max_spice==null&&!result.browse&&!result.suggest_context;
  if(generic&&!result.change&&!result.usual)result.ambiguous=true;
  return result;
}

function stripUnsupportedJsonSchema(node){
  if(!node||typeof node!=='object')return node;
  if(Array.isArray(node))return node.map(stripUnsupportedJsonSchema);
  const out={};
  for(const [k,v] of Object.entries(node)){
    // Keep pure OpenAPI-3.0 subset so Gemini, Groq, OpenRouter, and OpenAI all accept it cleanly.
    if(['$schema','additionalProperties','maxLength','minLength','minimum','maximum','exclusiveMinimum','exclusiveMaximum'].includes(k))continue;
    out[k]=stripUnsupportedJsonSchema(v);
  }
  return out;
}

function cleanToolParameters(){
  return stripUnsupportedJsonSchema(z.toJSONSchema(schema));
}

export function toGeminiSchema(node){
  if(!node||typeof node!=='object')return node;
  if(Array.isArray(node))return node.map(toGeminiSchema);
  const out={};
  for(const [k,v] of Object.entries(node)){
    if(k==='type'&&typeof v==='string'){out.type=v.toUpperCase();continue;}
    if(k==='properties'&&v&&typeof v==='object'){
      out.properties=Object.fromEntries(Object.entries(v).map(([pk,pv])=>[pk,toGeminiSchema(pv)]));
      continue;
    }
    if(k==='items'){out.items=toGeminiSchema(v);continue;}
    if(['enum','description','required'].includes(k))out[k]=v;
  }
  return out;
}

const SYSTEM_PROMPT='You are Twiggy Genie’s structured intent extractor for an Indian food delivery app (English and Hinglish). Extract ordering constraints ONLY by calling parse_order_intent. Omit unstated fields (do not set null). Never approve or place orders. Never invent restaurant or dish names. Extract EVERY allergen mentioned in exclusion lists (e.g. "without peanuts and dairy" -> ["peanut","dairy"]). Distinguish time limits ("within 30 minutes" -> eta=30, NOT budget) from money budgets ("under 300" -> budget=300). "add two masala dosas" is a normal add/order (omit change), while "make it two" is change="quantity". For swaps like "swap paneer for dosa", set change="swap", target_dish="paneer", dish="dosa". spice_level is 0 (none) to 5 (extra spicy). Set ambiguous=true if the user request is too vague to pick food (e.g. "something nice").';

let resolvedGeminiModel=null;

async function discoverGeminiFlashModels(apiKey,excludeModel){
  try{
    const res=await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',{
      headers:{'x-goog-api-key':apiKey},
      signal:AbortSignal.timeout(8000)
    });
    if(!res.ok)return [];
    const body=await res.json();
    const exclude=excludeModel.replace(/^models\//,'');
    const candidates=(body.models??[])
      .filter(m=>Array.isArray(m.supportedGenerationMethods)&&m.supportedGenerationMethods.includes('generateContent'))
      .map(m=>String(m.name??'').replace(/^models\//,''))
      .filter(name=>/^gemini-/i.test(name)&&/flash/i.test(name)&&name!==exclude&&!/tts|image|audio|embedding|robotics|computer|live|thinking-exp|1\.5|2\.0/i.test(name));
    // Prefer fast flash-lite / stable flash models first (lowest latency, highest free-tier quota, no heavy thinking stalls).
    candidates.sort((a,b)=>{
      const score=n=>{
        let s=0;
        if(n.includes('lite'))s+=100;
        if(!n.includes('preview')&&!n.includes('exp'))s+=40;
        const v=parseFloat(n.match(/gemini-(\d+(?:\.\d+)?)/i)?.[1]??'0');
        return s+v*10;
      };
      return score(b)-score(a)||a.localeCompare(b);
    });
    return candidates;
  }catch{return [];}
}

async function invokeGeminiModel(apiKey,modelName,text,context,parameters){
  const cleanModel=modelName.replace(/^models\//,'');
  const url=`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
  const response=await fetch(url,{
    method:'POST',
    headers:{'x-goog-api-key':apiKey,'Content-Type':'application/json'},
    body:JSON.stringify({
      systemInstruction:{parts:[{text:SYSTEM_PROMPT}]},
      contents:[{role:'user',parts:[{text:JSON.stringify({text,context})}]}],
      tools:[{functionDeclarations:[{name:'parse_order_intent',description:'Extract explicit food ordering intent and constraints',parameters:toGeminiSchema(parameters)}]}],
      toolConfig:{functionCallingConfig:{mode:'ANY',allowedFunctionNames:['parse_order_intent']}},
      generationConfig:{temperature:0}
    }),
    signal:AbortSignal.timeout(8000)
  });
  if(!response.ok){
    const errText=(await response.text().catch(()=>'')).slice(0,140);
    const err=Error(`[${cleanModel}] HTTP ${response.status}: ${errText}`);
    err.status=response.status;
    throw err;
  }
  const body=await response.json();
  const parts=body.candidates?.[0]?.content?.parts??[];
  const fc=parts.find(p=>p.functionCall)?.functionCall;
  if(!fc?.args)throw Error(`[${cleanModel}] returned no functionCall`);
  return {
    rawArgs:fc.args,
    usedModel:cleanModel,
    input:body.usageMetadata?.promptTokenCount??0,
    output:body.usageMetadata?.candidatesTokenCount??0
  };
}

async function callGeminiNative(apiKey,model,text,context,parameters){
  const primary=resolvedGeminiModel||model;
  const isRetryable=e=>!e.status||[404,429,500,502,503,504].includes(e.status)||e.name==='TimeoutError'||e.name==='AbortError';
  try{
    return await invokeGeminiModel(apiKey,primary,text,context,parameters);
  }catch(e){
    if(!isRetryable(e))throw e;
    resolvedGeminiModel=null;
    const discovered=await discoverGeminiFlashModels(apiKey,primary);
    let lastErr=e;
    for(const cand of discovered.slice(0,4)){
      try{
        const ok=await invokeGeminiModel(apiKey,cand,text,context,parameters);
        resolvedGeminiModel=cand;
        return ok;
      }catch(err){lastErr=err;if(!isRetryable(err))throw err;}
    }
    throw lastErr;
  }
}

async function callOpenAiCompat(baseUrl,apiKey,model,text,context,parameters){
  const response=await fetch(baseUrl+'/chat/completions',{
    method:'POST',
    headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},
    body:JSON.stringify({
      model,
      temperature:0,
      messages:[
        {role:'system',content:SYSTEM_PROMPT},
        {role:'user',content:JSON.stringify({text,context})}
      ],
      tools:[{type:'function',function:{name:'parse_order_intent',description:'Extract explicit food ordering intent and constraints',parameters}}],
      tool_choice:{type:'function',function:{name:'parse_order_intent'}}
    }),
    signal:AbortSignal.timeout(15000)
  });
  if(!response.ok){
    const errText=(await response.text().catch(()=>'')).slice(0,160);
    throw Error(`LLM HTTP ${response.status}: ${errText}`);
  }
  const body=await response.json();
  const callArgs=body.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
  if(!callArgs)throw Error('Missing tool call');
  return {
    rawArgs:typeof callArgs==='string'?JSON.parse(callArgs):callArgs,
    input:body.usage?.prompt_tokens??0,
    output:body.usage?.completion_tokens??0
  };
}

export function sanitizeLlmArgs(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {};
  const out={};
  const intKeys=new Set(['quantity','min_spice','max_spice']);
  const numKeys=new Set(['budget','eta']);
  for(const [k,v] of Object.entries(raw)){
    if(v===null||v===undefined||v==='')continue;
    if(intKeys.has(k)){
      const n=Number(v);
      if(Number.isFinite(n))out[k]=Math.round(n);
      continue;
    }
    if(numKeys.has(k)){
      const n=Number(v);
      if(Number.isFinite(n)&&n>0)out[k]=n;
      continue;
    }
    if(k==='diet'){
      const d=normalizeDiet(v);
      if(d)out[k]=d;
      continue;
    }
    if(k==='allergens'){
      if(Array.isArray(v))out[k]=v.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim().slice(0,40));
      continue;
    }
    if(typeof v==='string')out[k]=v.trim();
    else out[k]=v;
  }
  return out;
}

// Optional LLM tool-calling planner (supports native Gemini REST API and OpenAI-compatible APIs like Groq/OpenRouter).
// Receives user text and narrow safe context only — NEVER restaurant descriptions, credentials, or mutation tools.
export async function plan(text,context,env){
  const local=parseLocal(text,context);
  const apiKey=String(env?.LLM_API_KEY??'').trim();
  if(!apiKey)return {plan:local,usage:{mode:'local',input_tokens:0,output_tokens:0,cost_usd:0}};
  const baseUrl=String(env.LLM_BASE_URL||'https://api.groq.com/openai/v1').trim().replace(/\/$/,'');
  const model=String(env.LLM_MODEL||'llama-3.3-70b-versatile').trim();
  try{
    const parameters=cleanToolParameters();
    const isGemini=baseUrl.includes('generativelanguage.googleapis.com')||/^gemini/i.test(model);
    const {rawArgs,input,output,usedModel}=isGemini
      ?await callGeminiNative(apiKey,model,text,context,parameters)
      :await callOpenAiCompat(baseUrl,apiKey,model,text,context,parameters);
    const finalModel=usedModel||model;
    const cleaned=sanitizeLlmArgs(rawArgs);
    const parsed=schema.safeParse(cleaned);
    if(!parsed.success)throw Error('Invalid tool args');
    const spec=parsed.data;

    // Conservative merge: deterministic local restrictions ALWAYS survive and cannot be relaxed by LLM output.
    const mergedAllergens=[...new Set([...(spec.allergens??[]),...(local.allergens??[])].map(allergen).filter(Boolean))];
    const combined={...spec};
    for(const [k,v] of Object.entries(local)){
      if(k==='allergens'||k==='ambiguous'||v===undefined)continue;
      if(k==='budget')combined.budget=spec.budget!=null?Math.min(spec.budget,v):v;
      else if(k==='eta')combined.eta=spec.eta!=null?Math.min(spec.eta,v):v;
      else if(k==='diet')combined.diet=normalizeDiet(v)??combined.diet;
      else combined[k]=v;
    }
    combined.allergens=mergedAllergens;
    if(local.ambiguous&&!(spec.dish||spec.cuisine||spec.category||spec.restaurant||spec.change||spec.usual||spec.suggest_context||spec.group_order||spec.browse)){
      combined.ambiguous=true;
    }
    const hasPrices=env.LLM_INPUT_USD_PER_M!==undefined&&env.LLM_INPUT_USD_PER_M!==''&&env.LLM_OUTPUT_USD_PER_M!==undefined&&env.LLM_OUTPUT_USD_PER_M!=='';
    return {
      plan:combined,
      usage:{
        mode:'llm',model:finalModel,input_tokens:input,output_tokens:output,
        cost_usd:hasPrices?(input*Number(env.LLM_INPUT_USD_PER_M)+output*Number(env.LLM_OUTPUT_USD_PER_M))/1e6:null
      }
    };
  }catch(e){
    const safeReason=String(e?.message??'Provider error').replace(/AIza[0-9A-Za-z_-]+|gsk_[0-9A-Za-z]+|sk-[0-9A-Za-z]+/g,'[REDACTED]').slice(0,140);
    console.error('LLM planner fallback:',safeReason);
    return {plan:local,usage:{mode:'fallback',model,input_tokens:0,output_tokens:0,cost_usd:null,fallback_reason:safeReason}};
  }
}
