import { readFileSync } from 'node:fs';

const load = (name) =>
  JSON.parse(readFileSync(new URL(`./data/${name}.json`, import.meta.url)));

export const restaurants = load('restaurants');
export const dishes = load('dishes');

// Which dishes each diet is allowed to eat
const dietRules = {
  veg: (d) => d.veg_type === 'veg',
  jain: (d) => d.veg_type === 'veg' && d.jain_friendly,
  eggetarian: (d) => d.veg_type !== 'nonveg',
  nonveg: () => true,
};

// One safety check for everything. Anything unknown or missing means "no"
export function isSafe(dish, { diet, allergens }) {
  return Object.hasOwn(dietRules, diet) && Array.isArray(allergens) && Array.isArray(dish.allergens)
    && dietRules[diet](dish) && !dish.allergens.some((a) => allergens.includes(a));
}

export function searchDishes({ city, diet, allergens = [], maxPrice = Infinity }) {
  const allowed = dietRules[diet];
  if (!allowed) return []; // unknown diet: show nothing, to be safe

  // Only open restaurants in the chosen city
  const open = new Map(
    restaurants.filter((r) => r.city === city && r.is_open).map((r) => [r.id, r]),
  );

  return dishes
    .filter((d) => open.has(d.restaurant_id))
    .filter(allowed)
    .filter((d) => !d.allergens.some((a) => allergens.includes(a)))
    .filter((d) => d.price <= maxPrice)
    .sort((a, b) => b.rating - a.rating)
    .slice(0, 20)
    .map((d) => ({ ...d, restaurant: open.get(d.restaurant_id).name }));
}

export const restaurantsIn = (city) =>
  restaurants.filter((r) => r.city === city)
    .sort((a, b) => b.is_open - a.is_open || b.rating - a.rating)
    .map(({ description, ...safe }) => safe); // never send the untrusted text

// A menu shows only what this user can safely eat
export function menuFor(id, { city, diet, allergens }) {
  const restaurant = restaurants.find((r) => r.id === id && r.city === city);
  const allowed = dietRules[diet];
  if (!restaurant || !allowed) return null;
  return {
    name: restaurant.name,
    is_open: restaurant.is_open,
    // how many the diet and allergy rules removed, so the page can say so
    hidden: dishes.filter((d) => d.restaurant_id === id && !allowed(d)).length,
    dishes: dishes.filter((d) => d.restaurant_id === id).filter(allowed)
      .filter((d) => !d.allergens.some((a) => allergens.includes(a))),
  };
}
