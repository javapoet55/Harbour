import {z} from 'zod';
export const categories=['Produce','Dairy & Eggs','Meat & Seafood','Bakery','Pantry','Frozen','Drinks','Household','Other'] as const;
// imageRef and logoRef name a photo the server already has: the item or list it was read from, when a client
// loaded its lists without photos. Sent in place of imageData and storeLogoData.
export const itemInput=z.object({id:z.string().uuid(),name:z.string().trim().min(1).max(120),category:z.enum(categories).default('Other'),quantity:z.string().trim().max(40).default('1'),size:z.string().trim().max(80).default(''),notes:z.string().trim().max(300).default(''),imageData:z.string().max(90000).regex(/^\/9j\/[A-Za-z0-9+/]*={0,2}$/).nullable().optional(),imageRef:z.string().max(100).nullish().transform(v=>v??undefined),checked:z.boolean().default(false),barcode:z.string().regex(/^\d{8,14}$/).nullish().transform(v=>v??undefined),brand:z.string().trim().max(120).nullish().transform(v=>v??undefined),favorite:z.boolean().nullish().transform(v=>v??undefined),favoriteAlternatives:z.array(z.string().max(400)).max(100).nullish().transform(v=>v??undefined)});
export const listInput=z.object({storeLogoData:z.string().max(90000).regex(/^(?:|\/9j\/[A-Za-z0-9+/]*={0,2})$/).nullable().optional().transform(v=>v === "" ? null : v),logoRef:z.string().max(100).nullish().transform(v=>v??undefined),storePlaceId:z.string().trim().max(256).nullish(),storeWebsite:z.string().trim().max(2048).url().refine(v=>/^https?:\/\//i.test(v)).nullish(),storeName:z.string().trim().max(100).nullish(),storeAddress:z.string().trim().max(250).nullish(),storeZip:z.string().trim().regex(/^(?:\d{5}(?:-\d{4})?)?$/, "Enter a US ZIP code").nullish(),title:z.string().trim().min(1).max(100),date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{const d=new Date(s+'T12:00:00Z');return !isNaN(+d)&&d.toISOString().slice(0,10)===s},'Choose a valid date'),timeZone:z.string().refine(s=>{try{new Intl.DateTimeFormat('en',{timeZone:s});return true}catch{return false}},'Invalid time zone'),weekly:z.boolean(),items:z.array(itemInput).max(300).refine(a=>new Set(a.map(i=>i.id)).size===a.length,'Duplicate item IDs')});
export function nextShoppingDate(day:string,today:string) {
 const d=new Date(day+'T12:00:00Z');
 do{d.setUTCDate(d.getUTCDate()+7)}while(d.toISOString().slice(0,10)<=today);
 return d.toISOString().slice(0,10);
}
// ---------------------------------------------------------------------------------------------
// Which aisle an item belongs to
//
// The kind of thing a product is usually comes last in its name: orange JUICE is a drink, banana BREAD is
// bakery, chicken BROTH is pantry, potato CHIPS are a snack. So the name is read from its last word back to
// its first, and the first word that says what the product is decides. A few names where that goes wrong
// ("peanut butter", "ice cream", "green beans") are settled first, as whole phrases.

type Category=typeof categories[number];
const PHRASES:[RegExp,Category][]=[
 [/\bfrozen\b|\bice cream\b|^ice( cubes?)?$/,'Frozen'],
 [/\btea bags?\b|\bdr\.? pepper\b|\broot beer\b|\b(club|cream) soda\b/,'Drinks'],
 [/\b(plastic|saran|cling|bubble) wrap\b|\b(shea|cocoa|body) butter\b|\bbaby (powder|wipes|shampoo|lotion|oil)\b|\bbody wash\b/,'Household'],
 [/\b(peanut|almond|cashew|sunflower|nut|apple|cookie) butter\b|\bbaking (soda|powder)\b|\brice cakes?\b|\bmac (&|and|n) cheese\b/,'Pantry'],
 [/\b(black|white|ground|cayenne|lemon) pepper\b|\bpepper flakes\b|\bpeppercorns?\b/,'Pantry'],
 [/\bhot dogs?$|\b(crab|fish) cakes?\b|\b(lunch|deli) meat\b/,'Meat & Seafood'],
 [/\bhalf (&|and|n) half\b|\bsour cream\b|\bwhipped cream\b/,'Dairy & Eggs'],
 [/\b(green|string|snap) beans?\b|\bsnap peas?\b|\bbean sprouts?\b|\bsweet potato(es)?\b/,'Produce'],
];
const KEYWORDS:[Category,string][]=[
 ['Household','soap detergent tissue towel shampoo conditioner toilet paper napkin foil bag sponge bleach cleaner wipe diaper toothpaste toothbrush floss deodorant razor lotion sunscreen battery bulb candle softener mouthwash laundry sanitizer wash litter'],
 ['Frozen','popsicle sorbet gelato pizza fries waffle'],
 ['Drinks','juice soda water coffee tea beer wine lemonade kombucha cola coke pepsi sprite seltzer cider smoothie drink shake gatorade espresso vodka whiskey rum tequila'],
 ['Bakery','bread bagel bun tortilla croissant muffin cake cupcake donut doughnut pie pastry roll baguette pita naan sourdough biscuit brownie wrap dough'],
 ['Meat & Seafood','chicken beef pork salmon fish shrimp turkey bacon ham hamburger sausage steak lamb cod tilapia tuna crab lobster rib brisket meatball pepperoni salami prosciutto wing thigh breast drumstick veal duck scallop mussel clam meat'],
 ['Dairy & Eggs','milk egg cheese yogurt yoghurt butter cream buttermilk creamer kefir ghee margarine cheddar mozzarella parmesan feta ricotta paneer'],
 ['Produce','banana apple tomato spinach lettuce onion potato carrot avocado lemon lime orange broccoli pepper cucumber grape grapefruit garlic ginger cilantro parsley basil mint kale celery mushroom zucchini squash eggplant cabbage cauliflower corn pea watermelon melon cantaloupe mango pineapple peach pear plum cherry kiwi papaya pomegranate apricot fig salad herb scallion leek radish beet asparagus artichoke okra yam jalapeno tomatillo arugula romaine sprout fruit vegetable veggie coconut tofu shallot nectarine clementine tangerine'],
 ['Pantry','rice pasta noodle spaghetti macaroni ramen flour sugar salt oil vinegar sauce salsa ketchup mustard mayo mayonnaise dressing bean lentil chickpea cereal oat oatmeal granola honey syrup jam jelly soup broth stock spice seasoning powder cinnamon cumin paprika oregano vanilla yeast chip cracker cookie pretzel popcorn snack bar nut almond peanut cashew walnut pecan pistachio raisin chocolate candy cocoa flake starch quinoa couscous tahini hummus pickle olive jerky crumb mix'],
];
const KIND=new Map<string,Category>(KEYWORDS.flatMap(([category,words])=>words.split(' ').map(word=>[word,category] as [string,Category])));
/** The word as listed above: itself, or its singular ("tomatoes", "berries", "chips"). */
function kindOf(word:string):Category|undefined {
 for(const form of [word,word.replace(/ies$/,'y'),word.replace(/es$/,''),word.replace(/s$/,'')]){const kind=KIND.get(form);if(kind)return kind;}
 // Every berry is produce: strawberries, blueberries, cranberries.
 return /berr(y|ies)$/.test(word)?'Produce':undefined;
}
export function categoryFor(name:string):Category {
 const text=name.toLowerCase().replace(/\([^)]*\)/g,' ').replace(/\s+/g,' ').trim();
 for(const [pattern,category] of PHRASES)if(pattern.test(text))return category;
 const words=text.split(/[^\p{L}]+/u).filter(Boolean);
 for(let index=words.length-1;index>=0;index--){const kind=kindOf(words[index]);if(kind)return kind;}
 return 'Other';
}

// ---------------------------------------------------------------------------------------------
// Reading typed, pasted or dictated groceries

const NUMBER_WORDS:Record<string,string>={a:'1',an:'1',one:'1',two:'2',three:'3',four:'4',five:'5',six:'6',seven:'7',eight:'8',nine:'9',ten:'10',eleven:'11',twelve:'12',half:'0.5'};
const NUMBER_WORD='one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|an|a';
/** Measures written after a number: "12 oz", "1.5 lb.", "2 liters". */
const MEASURE='ounces?|oz|gallons?|gal|liters?|litres?|ml|kg|grams?|g|pounds?|lbs?';
/** Containers and measures that can stand before the product, with or without "of": "2 cans tomatoes". */
const PACK='bottles?|bags?|boxes|box|packs?|cans?|cartons?|dozen|'+MEASURE;
/** Containers that are also ordinary words, so they count only with "of": "a loaf of bread", not "stick deodorant". */
const PACK_OF='loaf|loaves|bunch|bunches|heads?|sticks?|jars?|tubs?|rolls?|cases?|cloves?|packages?|containers?|quarts?|pints?';
/** A number that is part of the product's name, not how many to buy: 2 percent milk, seven grain bread, 7 Up. */
const IN_NAME=/^(?:percent\b|%|grain\b|bean\b|spice\b|layer\b|ply\b|alarm\b|hour\b|minute\b|seed\b|up$|musketeers\b|a day\b|in one\b|(?:&|and|n) half\b|cheese (?:blend|pizza|ravioli|tortellini|sauce|mix|lasagna|bread|mac)\b)/i;
/** Left as one product although they contain "and". */
const COMPOUNDS:[RegExp,string][]=[
 [/\bmac and cheese\b/gi,'mac & cheese'],[/\bhalf and half\b/gi,'half & half'],[/\bcookies and cream\b/gi,'cookies & cream'],
 [/\bsalt and vinegar\b/gi,'salt & vinegar'],[/\bsweet and sour\b/gi,'sweet & sour'],[/\bbread and butter pickles\b/gi,'bread & butter pickles'],
 [/\bpork and beans\b/gi,'pork & beans'],[/\bpeaches and cream\b/gi,'peaches & cream'],[/\bhead and shoulders\b/gi,'Head & Shoulders'],
 [/\bm and m'?s\b/gi,'M&M’s'],
];
/** Things named after a container: a can opener is not a can of opener. */
const NOT_CONTENTS=/^(?:openers?|cutters?|clips?|holders?|liners?|strainers?|ties)$/i;
const number=(word:string)=>NUMBER_WORDS[word.toLowerCase()]??word;
const FILLER=/^(?:and|add|buy|get|grab|also|then|plus|please|some|more|we need|i need)$/i;

/** How many, and what is left of the text. A number that belongs to the name is left in it. */
function leadingQuantity(text:string):{quantity:string;rest:string;found:boolean} {
 const couple=text.match(/^(?:a\s+)?couple\s+(?:of\s+)?/i);
 if(couple)return {quantity:'2',rest:text.slice(couple[0].length),found:true};
 // "2", "1.5", ".5", "1/2", "1 1/2", "2x" and "2 x"; or a number word.
 const digits=text.match(/^(\d+\s+\d+\/\d+|\d+(?:\.\d+)?(?:\/\d+)?|\.\d+)(?:\s*x)?\s+/i);
 const word=digits?null:text.match(new RegExp(`^(${NUMBER_WORD})\\s+`,'i'));
 const found=digits??word;
 if(!found)return {quantity:'1',rest:text,found:false};
 const rest=text.slice(found[0].length);
 if(IN_NAME.test(rest))return {quantity:'1',rest:text,found:false};
 return {quantity:digits?digits[1].replace(/\s+/g,' ').replace(/^\./,'0.'):number(word![1]),rest,found:true};
}

function parseItem(part:string) {
 let name=part.trim()
  // What a pasted list starts its lines with: "- milk", "• milk", "[ ] milk", "1. milk", "2) milk".
  .replace(/^(?:[-*•·–—]+|\[[ xX]?\]|\d{1,2}[.)](?=\s))\s*/,'');
 for(let again=true;again;){
  const before=name;
  name=name.replace(/^(?:please\s+)?(?:add|buy|get|grab|we need|i need|also|then|and|plus)\s+/i,'').replace(/^(?:some|a few|few|lots of|more)\s+/i,'');
  again=name!==before;
 }
 name=name.replace(/[.!?]+$/,'').replace(/\s+please$/i,'').trim();
 let size='';
 const leading=leadingQuantity(name);
 let quantity=leading.quantity;
 name=leading.rest.replace(/^(?:some|few|more)\s+/i,'');
 // "two 12 oz cans of tuna": the size of each, before the container.
 const each=leading.found?name.match(new RegExp(`^(\\d+(?:\\.\\d+)?)[\\s-]*(${MEASURE})\\b\\.?\\s+(?=(?:${PACK}|${PACK_OF})\\b)`,'i')):null;
 if(each){size=`${each[1]} ${each[2]}`;name=name.slice(each[0].length);}
 const pack=name.match(new RegExp(`^(${PACK})\\b\\.?\\s+(?:of\\s+)?`,'i'))??name.match(new RegExp(`^(${PACK_OF})\\s+of\\s+`,'i'));
 if(pack&&!NOT_CONTENTS.test(name.slice(pack[0].length).trim())){size=[size,pack[1]].filter(Boolean).join(' ');name=name.slice(pack[0].length);}
 // "milk two gallons", "rice 5 kg": an amount after the product.
 name=name.replace(new RegExp(`\\b(${NUMBER_WORD})\\s+(?=(?:${MEASURE})\\b)`,'gi'),(_,word:string)=>`${number(word)} `);
 const amount=name.match(new RegExp(`\\s+(\\d+(?:\\.\\d+)?\\s*(?:${MEASURE}))\\b\\.?`,'i'));
 if(amount){size=[size,amount[1]].filter(Boolean).join(' · ');name=name.replace(amount[0],'');}
 // "milk x2", "bananas x 3".
 const times=quantity==='1'?name.match(/\s+x\s*(\d+)$/i):null;
 if(times){quantity=times[1];name=name.slice(0,-times[0].length);}
 name=name.trim();
 return {name,quantity,size,notes:'',category:categoryFor(name),checked:false};
}

/** Deterministic, private parsing. Every result is editable before saving. */
export function parseShopping(text:string) {
 let prepared=text.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten) and a half\b/gi,(_,n)=>String(Number(NUMBER_WORDS[n.toLowerCase()])+0.5))
  .replace(/\bhalf (?:a|an)\b/gi,'half').replace(/\b(?:a|an|one) half\b/gi,'half');
 for(const [pattern,kept] of COMPOUNDS)prepared=prepared.replace(pattern,kept);
 // Dictation ends sentences with a full stop; an abbreviation ("Dr.", "lb.") or a decimal is not an end.
 // A numbered line ("1. milk") is not one either.
 prepared=prepared.replace(/(?<=\p{L})(?<!\b(?:dr|st|mr|mrs|ms|lbs?|oz|gal|pkg|qt|pt|no))[.!?]\s+(?=\p{L})/giu,'\n');
 // A part with no letters in it, or only a filler word, names nothing to buy.
 return prepared.split(/[,;\n]+|\s+and\s+/i).map(parseItem).filter(i=>/\p{L}/u.test(i.name)&&!FILLER.test(i.name)).slice(0,100);
}
