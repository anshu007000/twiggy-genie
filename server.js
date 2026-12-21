import express from 'express';
import { searchDishes, restaurantsIn, menuFor } from './search.js';
import { setup } from './db.js';
import { auth, requireUser, createDemoUser } from './auth.js';

const app = express();
app.use(express.json());
app.use(express.static('public')); // serves the web page
app.use('/api', auth);

// Diet and allergies come from the saved profile, not from the request
app.get('/api/search', requireUser, (req, res) => {
  const { city, diet, allergens } = req.user;
  const maxPrice = Number(req.query.maxPrice) || Infinity;
  res.json(searchDishes({ city, diet, allergens, maxPrice }));
});

app.get('/api/restaurants', requireUser, (req, res) => res.json(restaurantsIn(req.user.city)));

app.get('/api/restaurants/:id/menu', requireUser, (req, res) => {
  const menu = menuFor(req.params.id, req.user);
  if (!menu) return res.status(404).json({ error: 'Restaurant not found in your city' });
  res.json(menu);
});

// If anything breaks, log it and send a short message
app.use((err, req, res, next) => {
  console.error(err.message);
  res.status(500).json({ error: 'Something went wrong, please try again' });
});

await setup();
await createDemoUser();
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Open http://localhost:${port}`));
