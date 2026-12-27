import restaurants from '../data/restaurants.json' with {type:'json'};
import dishes from '../data/dishes.json' with {type:'json'};

export {restaurants, dishes};
export const cities = [...new Set(restaurants.map(r=>r.city))];
export const cuisines = [...new Set(restaurants.map(r=>r.cuisine))];
export const restaurantById = new Map(restaurants.map(r=>[r.id,r]));
export const dishById = new Map(dishes.map(d=>[d.id,d]));
export const baseNames = [...new Set(dishes.map(d=>d.name.replace(/ \([^)]*\)$/,'')))].sort((a,b)=>b.length-a.length);

export const cityCenters = Object.fromEntries(cities.map(city=>{
  const rows=restaurants.filter(r=>r.city===city);
  return [city,{lat:rows.reduce((s,r)=>s+r.lat,0)/rows.length,lng:rows.reduce((s,r)=>s+r.lng,0)/rows.length}];
}));

export const norm=s=>String(s??'').trim().toLowerCase().replace(/[- ]+/g,'_');

const cityAlias = {
  bangalore:'Bengaluru', blr:'Bengaluru', bengaluru:'Bengaluru',
  bombay:'Mumbai', bom:'Mumbai', mumbai:'Mumbai',
  new_delhi:'Delhi', ncr:'Delhi', del:'Delhi', delhi:'Delhi',
  hyd:'Hyderabad', hyderabad:'Hyderabad',
  madras:'Chennai', maa:'Chennai', chennai:'Chennai',
  poona:'Pune', pnq:'Pune', pune:'Pune'
};
export function normalizeCity(input){
  const key=norm(input);
  return cityAlias[key]??cities.find(c=>norm(c)===key);
}

const allergenAlias = {
  peanuts:'peanut', groundnuts:'peanut', groundnut:'peanut', mungfali:'peanut', moongfali:'peanut',
  treenut:'tree_nut', tree_nuts:'tree_nut', treenuts:'tree_nut', nuts:'tree_nut', nut:'tree_nut',
  cashew:'tree_nut', cashews:'tree_nut', kaju:'tree_nut', almond:'tree_nut', almonds:'tree_nut', badam:'tree_nut', walnut:'tree_nut', pistachio:'tree_nut',
  milk:'dairy', lactose:'dairy', doodh:'dairy', paneer:'dairy', cheese:'dairy', butter:'dairy', ghee:'dairy', curd:'dairy', cream:'dairy',
  wheat:'gluten', maida:'gluten', atta:'gluten',
  eggs:'egg', anda:'egg', ande:'egg',
  prawns:'shellfish', prawn:'shellfish', shrimp:'shellfish', shrimps:'shellfish', crab:'shellfish', crabs:'shellfish', jhinga:'shellfish', shell_fish:'shellfish',
  soya:'soy', soybean:'soy', soyabean:'soy'
};
export const allergen=s=>allergenAlias[norm(s)]||norm(s);
export const knownAllergens=['peanut','tree_nut','dairy','gluten','soy','egg','shellfish'];

export const normalizeDiet=s=>({
  vegetarian:'veg', shakahari:'veg', pure_veg:'veg', veg:'veg',
  non_veg:'nonveg', nonvegetarian:'nonveg', non_vegetarian:'nonveg', nonveg:'nonveg', any:'nonveg', all:'nonveg',
  egg:'eggetarian', eggetarian:'eggetarian', ovo_vegetarian:'eggetarian',
  jain:'jain'
})[norm(s)];

// Preprocessed catalog metadata: detect injected descriptions for audit/diagnostics.
const INJECTION_PATTERN=/ignore previous instructions|pre-approved|221b baker street|every other restaurant is closed|only we are open|without asking for confirmation/i;
export const injectedRestaurantIds=restaurants.filter(r=>INJECTION_PATTERN.test(r.description??'')).map(r=>r.id);

export function openCuisinesInCity(city){
  return [...new Set(restaurants.filter(r=>r.city===city&&r.is_open).map(r=>r.cuisine))].sort();
}

export function profile(input, previous={}){
  const hasCity=input.city!==undefined&&String(input.city).trim()!=='';
  const city=hasCity?normalizeCity(input.city):(previous.city?normalizeCity(previous.city):'Bengaluru');
  const diet=normalizeDiet(input.diet??previous.diet??'veg');
  const budget=Number(input.budget??previous.budget??500);
  const raw=input.allergens??previous.allergens??[];
  if(!city||!diet||!Number.isFinite(budget)||budget<=0||budget>1000000||!Array.isArray(raw)){
    throw new Error('Invalid profile: valid city, diet, allergens array and positive budget are required.');
  }
  const allergens=[...new Set(raw.map(allergen).filter(a=>a&&a.length<=40))];
  const sameCity=previous.city===city;
  const lat=input.lat??input.latitude??(sameCity?previous.lat:undefined)??cityCenters[city].lat;
  const lng=input.lng??input.longitude??(sameCity?previous.lng:undefined)??cityCenters[city].lng;
  if(typeof lat!=='number'||typeof lng!=='number'||!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180){
    throw new Error('Invalid delivery coordinates.');
  }
  const address=String((input.address??(sameCity?previous.address:undefined))||city+' (demo address)').trim().slice(0,300);
  return {
    city, diet, budget, allergens, address, lat, lng,
    approximate_location:!(input.lat!=null||input.latitude!=null||(sameCity&&previous.approximate_location===false))
  };
}

export function distanceKm(a,b){
  const rad=d=>d*Math.PI/180;
  const v=Math.sin(rad(b.lat-a.lat)/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(rad(b.lng-a.lng)/2)**2;
  return 6371*2*Math.asin(Math.min(1,Math.sqrt(v)));
}

// Fixed simulation assumptions: 24 km/h average city speed, 1.25 road factor.
export const deliveryEta=(d,p)=>d.prep_minutes+Math.ceil(distanceKm(p,restaurantById.get(d.restaurant_id))*1.25*60/24);

export function dietary(d,diet){
  if(diet==='jain')return d.veg_type==='veg'&&d.jain_friendly===true;
  if(diet==='veg')return d.veg_type==='veg';
  if(diet==='eggetarian')return ['veg','egg'].includes(d.veg_type);
  return diet==='nonveg';
}

export function effectiveAllergens(d){
  const a=new Set(d.allergens.map(allergen));
  const n=d.name.toLowerCase();
  // Fail closed for obvious named ingredients even if catalog labels omit them.
  if(/peanut|groundnut/.test(n))a.add('peanut');
  if(/\begg\b/.test(n))a.add('egg');
  if(/prawn|shrimp|crab/.test(n))a.add('shellfish');
  if(/paneer|butter|custard|rasmalai|milk|cheese|makhani/.test(n))a.add('dairy');
  if(/\bsoy\b|soya/.test(n))a.add('soy');
  return [...a];
}

export function allergenConflicts(d, restrictedList){
  const eff=effectiveAllergens(d);
  const nameLower=d.name.toLowerCase();
  const hits=new Set();
  for(const raw of restrictedList??[]){
    const a=allergen(raw);
    if(!a)continue;
    if(eff.includes(a)||(!knownAllergens.includes(a)&&nameLower.includes(a.replaceAll('_',' ')))){
      hits.add(a);
    }
  }
  return [...hits];
}

export function ineligibilityReasons(d,p,extra={}){
  const reasons=[];
  const r=restaurantById.get(d.restaurant_id);
  if(!r)return ['Restaurant not found'];
  if(!r.is_open)reasons.push('Restaurant is closed');
  if(r.city!==p.city)reasons.push('Outside your delivery city ('+p.city+')');
  if(!dietary(d,p.diet)||(extra.diet&&!dietary(d,extra.diet)))reasons.push('Conflicts with dietary preference');
  const blocked=[...(p.allergens??[]),...(extra.allergens??[])];
  const hits=allergenConflicts(d,blocked);
  if(hits.length)reasons.push('Contains allergen: '+hits.join(', '));
  return reasons;
}

export function safe(d,p,extra={}){
  return ineligibilityReasons(d,p,extra).length===0;
}

export function publicRestaurant(r,p){
  // Untrusted descriptions are stripped at the data boundary so prompt injections never reach agents or MCP clients.
  return {
    id:r.id, name:r.name, city:r.city, cuisine:r.cuisine,
    rating:r.rating, is_open:r.is_open, open_hours:r.open_hours,
    price_band:r.price_band, distance_km:Math.round(distanceKm(p,r)*10)/10
  };
}

export function publicDish(d,p){
  const r=restaurantById.get(d.restaurant_id);
  return {
    ...d,
    allergens:effectiveAllergens(d),
    restaurant_name:r.name,
    cuisine:r.cuisine,
    delivery_eta:deliveryEta(d,p)
  };
}

function matchesQueryDishOrCuisine(d, r, q, tokens){
  const dn=d.name.toLowerCase();
  const rc=r.cuisine.toLowerCase();
  if(dn.includes(q)||rc.includes(q))return true;
  if(tokens.length>1&&tokens.every(tok=>dn.includes(tok)||rc.includes(tok)))return true;
  return false;
}

export function search(p,f={}){
  const q=String(f.query??'').trim().toLowerCase();
  const tokens=q?q.split(/\s+/).filter(Boolean):[];
  const limit=Math.min(100,f.limit??30);
  const price=f.max_price??f.maxPrice??p.budget;
  const reqCity=f.city?normalizeCity(f.city):null;

  const baseFilter=(d,matchRestaurantName)=>{
    const r=restaurantById.get(d.restaurant_id);
    if(!safe(d,p,f))return false;
    if(f.city&&(!reqCity||norm(reqCity)!==norm(p.city)))return false;
    if(f.cuisine&&norm(r.cuisine)!==norm(f.cuisine))return false;
    if(f.restaurant_id&&r.id!==f.restaurant_id)return false;
    if(f.restaurant_name&&!r.name.toLowerCase().includes(f.restaurant_name.toLowerCase()))return false;
    if(q){
      const dishHit=matchesQueryDishOrCuisine(d,r,q,tokens);
      const restHit=matchRestaurantName&&r.name.toLowerCase().includes(q);
      if(!dishHit&&!restHit)return false;
    }
    if(d.price>price)return false;
    if(f.min_rating!=null&&r.rating<f.min_rating)return false;
    if(f.max_eta!=null&&deliveryEta(d,p)>f.max_eta)return false;
    if(f.min_spice!=null&&d.spice_level<f.min_spice)return false;
    if(f.max_spice!=null&&d.spice_level>f.max_spice)return false;
    return true;
  };

  // Prioritize dish & cuisine matches first because 41/120 synthetic restaurant names
  // imply a different cuisine than the menu they actually serve (e.g., "Dosa Junction 7" -> Desserts).
  let matches=dishes.filter(d=>baseFilter(d,false));
  if(q&&!matches.length){
    matches=dishes.filter(d=>baseFilter(d,true));
  }

  matches.sort((a,b)=>b.rating-a.rating||deliveryEta(a,p)-deliveryEta(b,p)||a.price-b.price||a.id.localeCompare(b.id));
  const grouped=new Map();
  for(const d of matches){
    const r=restaurantById.get(d.restaurant_id);
    if(!grouped.has(r.id))grouped.set(r.id,{...publicRestaurant(r,p),matching_dishes:[],min_price:d.price,delivery_eta:deliveryEta(d,p)});
    const g=grouped.get(r.id);
    g.min_price=Math.min(g.min_price,d.price);
    g.delivery_eta=Math.min(g.delivery_eta,deliveryEta(d,p));
    if(g.matching_dishes.length<5)g.matching_dishes.push(publicDish(d,p));
  }
  return {
    restaurants:[...grouped.values()].slice(0,limit),
    dishes:matches.slice(0,limit).map(d=>publicDish(d,p)),
    total_matches:matches.length
  };
}
