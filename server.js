const express = require('express');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

// ── File paths ──
const DATA_FILE  = path.join(__dirname, 'data.json');
const USERS_FILE = path.join(__dirname, 'users.json');

// ── Helpers ──
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return fallback; }
}
function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}
function hashPassword(p) {
  return crypto.createHash('sha256').update(p).digest('hex');
}

// ── Load data ──
let db    = readJSON(DATA_FILE,  { expenses: [] });
let users = readJSON(USERS_FILE, []);

const saveDB    = () => writeJSON(DATA_FILE, db);
const saveUsers = () => writeJSON(USERS_FILE, users);

// ── Auth middleware ──
function auth(req, res, next) {
  const t = req.headers['x-token'] || req.query._token;
  const user = users.find(u => u.token === t);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  req.user = user;
  next();
}

// ── REGISTER ──
app.post('/api/register', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password)
    return res.status(400).json({ error: 'Username and password are required' });

  if (users.find(u => u.username === username))
    return res.status(409).json({ error: 'Username already taken' });

  const user = {
    id: uuidv4(),
    username,
    password: hashPassword(password),
    token: uuidv4(),
    budget: 10000,
    currency: 'INR',
    createdAt: new Date().toISOString().slice(0, 10)
  };
  users.push(user);
  saveUsers();

  res.json({ token: user.token, username: user.username, budget: user.budget, currency: user.currency });
});

// ── LOGIN ──
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  const user = users.find(u => u.username === username && u.password === hashPassword(password));
  if (!user) return res.status(401).json({ error: 'Invalid username or password' });

  user.token = uuidv4();
  saveUsers();

  res.json({ token: user.token, username: user.username, budget: user.budget, currency: user.currency });
});

// ── GET EXPENSES ──
app.get('/api/expenses', auth, (req, res) => {
  const { category, month, search } = req.query;
  let list = db.expenses.filter(e => e.userId === req.user.id);

  if (category && category !== 'All')
    list = list.filter(e => e.category === category);
  if (month)
    list = list.filter(e => e.date.startsWith(month));
  if (search)
    list = list.filter(e =>
      e.title.toLowerCase().includes(search.toLowerCase()) ||
      (e.note || '').toLowerCase().includes(search.toLowerCase())
    );

  res.json(list.sort((a, b) => new Date(b.date) - new Date(a.date)));
});

// ── ADD EXPENSE ──
app.post('/api/expenses', auth, (req, res) => {
  const { title, amount, category, date, note } = req.body;
  if (!title || !amount || !category || !date)
    return res.status(400).json({ error: 'Title, amount, category and date are required' });

  const expense = {
    id: uuidv4(),
    title,
    amount: parseFloat(amount),
    category,
    date,
    note: note || '',
    userId: req.user.id,
    createdAt: new Date().toISOString()
  };
  db.expenses.push(expense);
  saveDB();

  // Budget alert
  const month = date.slice(0, 7);
  const monthTotal = db.expenses
    .filter(e => e.userId === req.user.id && e.date.startsWith(month))
    .reduce((sum, e) => sum + e.amount, 0);
  const budget = req.user.budget || 10000;
  let alert = null;
  if (budget > 0 && monthTotal >= budget)
    alert = `You've exceeded your monthly budget of ₹${budget}!`;
  else if (budget > 0 && monthTotal >= budget * 0.8)
    alert = `Heads up! You've used 80% of your monthly budget.`;

  res.status(201).json({ expense, alert });
});

// ── EDIT EXPENSE ──
app.put('/api/expenses/:id', auth, (req, res) => {
  const idx = db.expenses.findIndex(e => e.id === req.params.id && e.userId === req.user.id);
  if (idx === -1) return res.status(404).json({ error: 'Expense not found' });

  const { title, amount, category, date, note } = req.body;
  db.expenses[idx] = { ...db.expenses[idx], title, amount: parseFloat(amount), category, date, note: note || '' };
  saveDB();
  res.json(db.expenses[idx]);
});

// ── DELETE EXPENSE ──
app.delete('/api/expenses/:id', auth, (req, res) => {
  const idx = db.expenses.findIndex(e => e.id === req.params.id && e.userId === req.user.id);
  if (idx === -1) return res.status(404).json({ error: 'Expense not found' });
  db.expenses.splice(idx, 1);
  saveDB();
  res.json({ message: 'Deleted' });
});

// ── STATS ──
app.get('/api/stats', auth, (req, res) => {
  const { month } = req.query;
  const all = db.expenses.filter(e => e.userId === req.user.id);
  const filtered = month ? all.filter(e => e.date.startsWith(month)) : all;

  const total = filtered.reduce((sum, e) => sum + e.amount, 0);
  const byCategory = {};
  const byDay = {};

  filtered.forEach(e => {
    byCategory[e.category] = (byCategory[e.category] || 0) + e.amount;
    byDay[e.date] = (byDay[e.date] || 0) + e.amount;
  });

  // Monthly totals for trend chart
  const monthly = {};
  all.forEach(e => {
    const m = e.date.slice(0, 7);
    monthly[m] = (monthly[m] || 0) + e.amount;
  });

  res.json({ total, byCategory, byDay, count: filtered.length, monthly, budget: req.user.budget });
});

// ── GET / UPDATE BUDGET ──
app.get('/api/budget', auth, (req, res) => {
  res.json({ budget: req.user.budget || 10000, currency: req.user.currency || 'INR' });
});

app.put('/api/budget', auth, (req, res) => {
  const user = users.find(u => u.id === req.user.id);
  user.budget = parseFloat(req.body.budget) || 10000;
  saveUsers();
  res.json({ budget: user.budget });
});

// ── EXPORT CSV ──
app.get('/api/export', auth, (req, res) => {
  const { month } = req.query;
  let list = db.expenses.filter(e => e.userId === req.user.id);
  if (month) list = list.filter(e => e.date.startsWith(month));
  list.sort((a, b) => new Date(b.date) - new Date(a.date));

  const rows = [['Date', 'Title', 'Category', 'Amount', 'Note']];
  list.forEach(e => {
    const [y, m, d] = e.date.split('-');
    rows.push([`${d}-${m}-${y}`, `"${e.title}"`, e.category, e.amount.toFixed(2), `"${e.note || ''}"`]);
  });

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename=expenses.csv');
  res.send(rows.map(r => r.join(',')).join('\n'));
});

const PORT = 3001;
app.listen(PORT, () => console.log(`\n✅ Expense Tracker running at http://localhost:${PORT}\n`));
