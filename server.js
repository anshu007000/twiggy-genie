import express from 'express';
import { searchDishes } from './search.js';

const app = express();
app.use(express.static('public')); // serves the web page

// Example: /api/search?city=Pune&diet=veg&allergens=peanut&maxPrice=300
app.get('/api/search', (req, res) => {
  const { city, diet = 'veg', allergens = '', maxPrice } = req.query;
  res.json(
    searchDishes({
      city,
      diet,
      allergens: String(allergens).split(',').filter(Boolean),
      maxPrice: maxPrice ? Number(maxPrice) : Infinity,
    }),
  );
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Open http://localhost:${port}`));
