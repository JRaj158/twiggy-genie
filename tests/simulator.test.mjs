import {test} from 'node:test';
import assert from 'node:assert/strict';
import {status,lifecycle} from '../src/commerce.mjs';
import {distanceKm,deliveryEta,profile,dishes,restaurantById} from '../src/catalog.mjs';
import {sanitizeLlmArgs,toGeminiSchema} from '../src/planner.mjs';
test('order simulator traverses every state in order',()=>{
 const o={placed_at:1000};
 assert.deepEqual([0,10,25,55,90].map(t=>status(o,1000+t*1000)),lifecycle);
 assert.equal(status({...o,cancelled_at:1001},2000),'CANCELLED');
});
test('delivery ETA is prep plus distance-based travel',()=>{
 const d=dishes[0],r=restaurantById.get(d.restaurant_id);
 const p=profile({city:r.city,diet:'veg',budget:500,allergens:[],lat:r.lat,lng:r.lng});
 assert.equal(distanceKm(p,r),0);assert.equal(deliveryEta(d,p),d.prep_minutes);
 const farther={...p,lat:p.lat+.02};
 assert.ok(deliveryEta(d,farther)>d.prep_minutes);
});
test('Groq/Gemini LLM tool-call sanitizer strips nulls and converts schema types',()=>{
 const cleaned=sanitizeLlmArgs({dish:'Masala Dosa',cuisine:null,quantity:'2',budget:'350',min_spice:'0',diet:'vegetarian',allergens:['peanuts',''],restaurant:''});
 assert.deepEqual(cleaned,{dish:'Masala Dosa',quantity:2,budget:350,min_spice:0,diet:'veg',allergens:['peanuts']});
 const gs=toGeminiSchema({type:'object',properties:{dish:{type:'string'},allergens:{type:'array',items:{type:'string'}}}});
 assert.equal(gs.type,'OBJECT');
 assert.equal(gs.properties.allergens.type,'ARRAY');
 assert.equal(gs.properties.allergens.items.type,'STRING');
});
