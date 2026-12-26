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

// ETA = prep time + 5 min + 3 min per km from the city centre
export function searchDishes({ city, diet, allergens = [], maxPrice = Infinity, cuisine = '', vegOnly = false, minRating = 0, maxEtaMinutes = Infinity, q = '' }) {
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
    .filter((d) => d.price <= maxPrice && d.rating >= minRating && (!vegOnly || d.veg_type === 'veg')
      && open.get(d.restaurant_id).cuisine.toLowerCase().includes(String(cuisine).toLowerCase())
      // the words typed may be in the dish, the restaurant or the cuisine
      && `${d.name} ${open.get(d.restaurant_id).name} ${open.get(d.restaurant_id).cuisine}`.toLowerCase().includes(String(q).trim().toLowerCase()))
    .map((d) => ({ ...d, restaurant: open.get(d.restaurant_id).name,
      etaMinutes: Math.round(d.prep_minutes + 5 + 3 * km(centreOf(city), open.get(d.restaurant_id))) }))
    .filter((d) => d.etaMinutes <= maxEtaMinutes)
    .sort((a, b) => b.rating - a.rating || a.price - b.price)
    .slice(0, 40);
}

const km = (a, b) => { // straight-line distance in km
  const rad = (x) => (x * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

const centreOf = (city) => { // we do not have the user's exact spot, so the city centre stands in
  const inCity = restaurants.filter((r) => r.city === city);
  return { lat: inCity.reduce((s, r) => s + r.lat, 0) / inCity.length, lng: inCity.reduce((s, r) => s + r.lng, 0) / inCity.length };
};

// Restaurants for the agent. Only dishes that are safe for this user are counted.
// A dish's ETA = its prep time + 5 min + 3 min per km from the city centre; a shop shows the average of those
// (we do not have the user's exact coordinates yet, so the centre stands in)
export function findRestaurants(user, f = {}, { shops = 10, perShop = 3 } = {}) {
  const inCity = restaurants.filter((r) => r.city === user.city);
  const centre = centreOf(user.city);
  const has = (text, part) => String(text).toLowerCase().includes(String(part).toLowerCase());
  const hasWords = (name, asked) => (String(asked).toLowerCase().match(/[a-z0-9]+/g) ?? []).every((word) => has(name, word));
  const found = [];
  for (const r of inCity) {
    if (!r.is_open || (f.cuisine && !has(r.cuisine, f.cuisine)) || r.rating < (f.minRating ?? 0)) continue;
    const fits = dishes.filter((d) => d.restaurant_id === r.id && isSafe(d, user)
      && (!f.vegOnly || d.veg_type === 'veg') && d.price <= (f.maxPrice ?? Infinity)
      && d.spice_level >= (f.minSpice ?? 0) && d.spice_level <= (f.maxSpice ?? 5) && (!f.dishQuery || hasWords(d.name, f.dishQuery))
      && Math.round(d.prep_minutes + 5 + 3 * km(centre, r)) <= (f.maxEtaMinutes ?? Infinity));
    if (!fits.length) continue;
    const prep = fits.reduce((s, d) => s + d.prep_minutes, 0) / fits.length;
    const etaMinutes = Math.round(prep + 5 + 3 * km(centre, r));
    const topDishes = fits.sort((a, b) => b.rating - a.rating).slice(0, perShop)
      .map(({ id, name, price, rating, spice_level, veg_type, jain_friendly }) =>
        ({ id, name, price, rating, spice_level, veg_type, jain_friendly }));
    found.push({ id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, etaMinutes, topDishes });
  }
  return found.sort((a, b) => b.rating - a.rating).slice(0, shops); // no description is ever returned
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
