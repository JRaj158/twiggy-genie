import {cityCenters,search} from './catalog.mjs';

const weatherCache=new Map();
const CACHE_TTL_MS=15*60*1000;

function wmoToCondition(code, tempC){
  if([51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,99].includes(code))return {label:'Rainy',mood:'rainy',emoji:'🌧️'};
  if(tempC>=31)return {label:'Warm & Sunny',mood:'hot',emoji:'☀️'};
  if(tempC<=20)return {label:'Cool & Crisp',mood:'cool',emoji:'❄️'};
  if([1,2,3,45,48].includes(code))return {label:'Partly Cloudy',mood:'pleasant',emoji:'⛅'};
  return {label:'Clear & Pleasant',mood:'pleasant',emoji:'🌤️'};
}

// Honest seasonal fallback when offline or Open-Meteo is unreachable.
const seasonalFallback={
  Bengaluru:{temp_c:22,label:'Cool & Pleasant',mood:'cool',emoji:'🌤️'},
  Mumbai:{temp_c:28,label:'Warm & Coastal',mood:'pleasant',emoji:'🌤️'},
  Delhi:{temp_c:16,label:'Cool Winter',mood:'cool',emoji:'❄️'},
  Hyderabad:{temp_c:24,label:'Mild & Pleasant',mood:'pleasant',emoji:'🌤️'},
  Chennai:{temp_c:27,label:'Warm & Breezy',mood:'pleasant',emoji:'⛅'},
  Pune:{temp_c:21,label:'Cool & Crisp',mood:'cool',emoji:'🌤️'}
};

export async function getCityWeather(city, {live=true}={}){
  const cached=weatherCache.get(city);
  if(cached&&Date.now()-cached.fetchedAt<CACHE_TTL_MS)return cached.data;
  const fallback={city,...(seasonalFallback[city]??{temp_c:24,label:'Pleasant',mood:'pleasant',emoji:'🌤️'}),source:'seasonal-fallback'};
  if(!live)return fallback;
  const coords=cityCenters[city];
  if(!coords)return fallback;
  try{
    const url=`https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lng}&current=temperature_2m,weather_code`;
    const res=await fetch(url,{signal:AbortSignal.timeout(1500)});
    if(!res.ok)return fallback;
    const body=await res.json();
    const temp_c=Math.round(body.current?.temperature_2m??fallback.temp_c);
    const code=body.current?.weather_code??0;
    const cond=wmoToCondition(code,temp_c);
    const data={city,temp_c,...cond,source:'open-meteo'};
    weatherCache.set(city,{data,fetchedAt:Date.now()});
    return data;
  }catch{
    return fallback;
  }
}

export function getMealPeriod(now=new Date()){
  const istMs=now.getTime()+330*60*1000;
  const ist=new Date(istMs);
  const hour=ist.getUTCHours(), min=ist.getUTCMinutes();
  const timeStr=String(hour).padStart(2,'0')+':'+String(min).padStart(2,'0')+' IST';
  if(hour>=6&&hour<11)return {slot:'breakfast',label:'Morning Breakfast',time:timeStr,cuisines:['South Indian','Healthy','North Indian'],max_spice:2};
  if(hour>=11&&hour<15)return {slot:'lunch',label:'Midday Lunch',time:timeStr,cuisines:['Biryani','North Indian','South Indian','Healthy','Seafood'],max_spice:null};
  if(hour>=15&&hour<19)return {slot:'snacks',label:'Evening Snacks',time:timeStr,cuisines:['Street Food','South Indian','Desserts','Chinese'],max_spice:null};
  if(hour>=19&&hour<23)return {slot:'dinner',label:'Dinner Time',time:timeStr,cuisines:['North Indian','Biryani','South Indian','Chinese','Seafood'],max_spice:null};
  return {slot:'late_night',label:'Late-Night Cravings',time:timeStr,cuisines:['Biryani','Chinese','Street Food','Desserts'],max_spice:null};
}

export async function contextualSuggestions(profileObj, {liveWeather=true,now=new Date(),filters={}}={}){
  const meal=getMealPeriod(now);
  const weather=await getCityWeather(profileObj.city,{live:liveWeather});
  const maxPrice=Math.min(profileObj.budget,filters.max_price??Infinity);
  const base=search(profileObj,{
    limit:60,
    max_price:maxPrice,
    ...(filters.cuisine?{cuisine:filters.cuisine}:{}),
    ...(filters.diet?{diet:filters.diet}:{}),
    ...(filters.allergens?.length?{allergens:filters.allergens}:{}),
    ...(filters.max_eta!=null?{max_eta:filters.max_eta}:{}),
    ...(filters.min_spice!=null?{min_spice:filters.min_spice}:{}),
    ...(filters.max_spice!=null?{max_spice:filters.max_spice}:{})
  });
  const candidates=base.dishes;

  const scored=candidates.map(d=>{
    let score=d.rating*10-d.delivery_eta*0.15;
    if(meal.cuisines.includes(d.cuisine))score+=12;
    if(meal.slot==='breakfast'&&d.spice_level<=2)score+=6;
    if((weather.mood==='rainy'||weather.mood==='cool')&&d.spice_level>=3)score+=8;
    if(weather.mood==='hot'&&(d.cuisine==='Healthy'||d.cuisine==='Desserts'||d.spice_level<=1))score+=8;
    return {dish:d,score};
  }).sort((a,b)=>b.score-a.score);

  const seen=new Set(), picks=[];
  for(const {dish} of scored){
    const baseName=dish.name.replace(/ \([^)]*\)$/,'');
    if(seen.has(baseName))continue;
    seen.add(baseName);
    picks.push(dish);
    if(picks.length>=3)break;
  }

  const headline=`${weather.emoji} ${weather.temp_c}°C (${weather.label}) in ${profileObj.city} · ${meal.label}`;
  const reason=weather.mood==='rainy'?'Warm, comforting picks for rainy weather'
    :weather.mood==='cool'?'Hot, flavourful comfort picks for cool weather'
    :weather.mood==='hot'?'Light, refreshing picks to beat the heat'
    :`Top-rated safe picks for ${meal.label.toLowerCase()}`;

  return {meal,weather,headline,reason,picks};
}
