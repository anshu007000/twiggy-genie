import express from 'express';
import { searchDishes } from './search.js';
import { setup } from './db.js';
import { auth, requireUser } from './auth.js';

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

await setup();
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Open http://localhost:${port}`));
