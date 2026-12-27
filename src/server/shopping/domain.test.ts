import {describe,expect,it} from 'vitest';
import {categoryFor,parseShopping} from './domain';

const parsed=(text:string)=>parseShopping(text).map(i=>[i.quantity,i.size,i.name]);

describe('reading typed, pasted and dictated groceries',()=>{
 it('keeps products whose names contain "and" or a number as one item',()=>{
  expect(parsed('half and half')).toEqual([['1','','half & half']]);
  expect(parsed('a quart of half and half')).toEqual([['1','quart','half & half']]);
  expect(parsed('cookies and cream ice cream')).toEqual([['1','','cookies & cream ice cream']]);
  expect(parsed('mac and cheese')).toEqual([['1','','mac & cheese']]);
  // The number is part of the name, not how many to buy.
  expect(parsed('two percent milk')).toEqual([['1','','two percent milk']]);
  expect(parsed('2 percent milk, 2% milk')).toEqual([['1','','2 percent milk'],['1','','2% milk']]);
  expect(parsed('seven grain bread; 12 grain bread')).toEqual([['1','','seven grain bread'],['1','','12 grain bread']]);
  expect(parsed('five spice powder, four cheese pizza, three bean salad')).toEqual([['1','','five spice powder'],['1','','four cheese pizza'],['1','','three bean salad']]);
  expect(parsed('7 up, seven up, 3 musketeers, one a day vitamins')).toEqual([['1','','7 up'],['1','','seven up'],['1','','3 musketeers'],['1','','one a day vitamins']]);
  // A number word later in a name is left alone.
  expect(parsed('vitamin a')).toEqual([['1','','vitamin a']]);
  // But a real quantity before the same words still counts.
  expect(parsed('4 cheese sticks, two half and half')).toEqual([['4','','cheese sticks'],['2','','half & half']]);
 });

 it('reads a list pasted from notes: bullets, checkboxes and numbered lines',()=>{
  expect(parsed('- milk\n- eggs\n* bread\n• 2 apples\n[ ] rice\n[x] beans')).toEqual([['1','','milk'],['1','','eggs'],['1','','bread'],['2','','apples'],['1','','rice'],['1','','beans']]);
  expect(parsed('1. milk\n2. eggs\n3) 2 lbs chicken')).toEqual([['1','','milk'],['1','','eggs'],['2','lbs','chicken']]);
  expect(parsed('Milk\n\nEggs\n')).toEqual([['1','','Milk'],['1','','Eggs']]);
 });

 it('reads dictation with punctuation and filler words',()=>{
  // Dictation adds the comma before "and", and full stops.
  expect(parsed('Milk, eggs, and bread.')).toEqual([['1','','Milk'],['1','','eggs'],['1','','bread']]);
  expect(parsed('I need milk. Also two eggs. And a loaf of bread')).toEqual([['1','','milk'],['2','','eggs'],['1','loaf','bread']]);
  expect(parsed('some milk, milk please, more milk, a few apples, lots of garlic')).toEqual([['1','','milk'],['1','','milk'],['1','','milk'],['1','','apples'],['1','','garlic']]);
  expect(parsed('a couple of onions and couple of limes')).toEqual([['2','','onions'],['2','','limes']]);
  // An abbreviation's full stop does not end the item.
  expect(parsed('Dr. Pepper, St. Louis ribs')).toEqual([['1','','Dr. Pepper'],['1','','St. Louis ribs']]);
  // Words that name nothing are dropped rather than added as items.
  expect(parsed('and, buy, 1, , please')).toEqual([]);
 });

 it('reads quantities written the ways people write them',()=>{
  expect(parsed('2x milk, 3 x bananas, eggs x2, limes x 4')).toEqual([['2','','milk'],['3','','bananas'],['2','','eggs'],['4','','limes']]);
  expect(parsed('1 1/2 pounds of beef, 1/2 gallon milk, .5 lb cheese')).toEqual([['1 1/2','pounds','beef'],['1/2','gallon','milk'],['0.5','lb','cheese']]);
  expect(parsed('a half gallon of milk, half a dozen eggs, two dozen eggs')).toEqual([['0.5','gallon','milk'],['0.5','dozen','eggs'],['2','dozen','eggs']]);
  expect(parsed('1 lb. ground beef, 2 lbs. chicken breast')).toEqual([['1','lb','ground beef'],['2','lbs','chicken breast']]);
  expect(parsed('two 12 oz cans of tuna, 2 12-oz cans of tuna')).toEqual([['2','12 oz cans','tuna'],['2','12 oz cans','tuna']]);
  expect(parsed('milk two gallons, coke 2 liters')).toEqual([['1','2 gallons','milk'],['1','2 liters','coke']]);
 });

 it('reads containers, but not things named after one',()=>{
  expect(parsed('a loaf of bread, a bunch of cilantro, a head of lettuce, 2 sticks of butter, 3 cloves of garlic, a jar of salsa, a case of water, 2 rolls of paper towels'))
   .toEqual([['1','loaf','bread'],['1','bunch','cilantro'],['1','head','lettuce'],['2','sticks','butter'],['3','cloves','garlic'],['1','jar','salsa'],['1','case','water'],['2','rolls','paper towels']]);
  expect(parsed('2 cans tomatoes, 12 pack of coke')).toEqual([['2','cans','tomatoes'],['12','pack','coke']]);
  expect(parsed('can opener, bottle opener, stick deodorant, 6 rolls')).toEqual([['1','','can opener'],['1','','bottle opener'],['1','','stick deodorant'],['6','','rolls']]);
 });

 it('still reads what it read before',()=>{
  expect(parsed('Add six bananas, one gallon of milk; eggs and four organic tomatoes.')).toEqual([['6','','bananas'],['1','gallon','milk'],['1','','eggs'],['4','','organic tomatoes']]);
  expect(parsed('one and a half pounds of chicken')).toEqual([['1.5','pounds','chicken']]);
  expect(parsed('two bags of rice 5 kg')).toEqual([['2','bags · 5 kg','rice']]);
  expect(parsed('500 g rice, 250 ml milk, half a gallon of milk')).toEqual([['500','g','rice'],['250','ml','milk'],['0.5','gallon','milk']]);
  expect(parseShopping(Array.from({length:150},(_,i)=>`item${i}`).join(','))).toHaveLength(100);
 });
});

describe('which aisle an item goes in',()=>{
 const aisle=(names:string)=>Object.fromEntries(names.split(', ').map(name=>[name,categoryFor(name)]));
 const all=(names:string,category:string)=>expect(aisle(names)).toEqual(Object.fromEntries(names.split(', ').map(name=>[name,category])));

 it('goes by what the product is, which is usually the last word',()=>{
  all('orange juice, apple juice, coconut water, sparkling water, iced tea, tea bags, club soda, Dr Pepper, beer','Drinks');
  all('banana bread, garlic bread, hot dog buns, bagels, muffins, tortilla wraps','Bakery');
  all('peanut butter, strawberry jam, potato chips, chicken broth, cream of mushroom soup, egg noodles, apple cider vinegar, black pepper, baking soda, milk chocolate, rice cakes, black beans, mac & cheese, olive oil (extra virgin)','Pantry');
  all('chicken breast, ground beef, turkey bacon, hot dogs, lunch meat, tuna, shrimp, steak','Meat & Seafood');
  all('milk, MILK, eggs, strawberry yogurt, cottage cheese, sour cream, buttermilk, half & half, coffee creamer','Dairy & Eggs');
  all('ice cream, cookies & cream ice cream, frozen peas, frozen pizza, ice','Frozen');
  all('aluminum foil, toilet paper, paper towels, trash bags, dish soap, plastic wrap, toothpaste, candles, diapers','Household');
 });
 it('does not mistake one word for another inside it',()=>{
  // Each of these used to match a shorter word: egg, butter, water, can, oil, apple, orange.
  all('eggplant, butternut squash, watermelon, cantaloupe, pineapple, grapefruit, green beans, bell peppers, Organic Tomatoes, strawberries, cherries, potatoes, garlic, mushrooms','Produce');
  expect(categoryFor('scanner')).toBe('Other');
  expect(categoryFor('pecans')).toBe('Pantry');
  expect(categoryFor('vitamins')).toBe('Other');
 });
});
