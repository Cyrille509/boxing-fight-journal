const express = require('express');
const mongoose = require('mongoose');

const app = express();
const router = express.Router();
const port = process.env.PORT || 3000;

app.set('view engine', 'ejs');
app.set('views', __dirname);
app.get('/journal.css', (req, res) => res.sendFile('journal.css', { root: __dirname }));
app.use(express.urlencoded({ extended: false }));

const articleSchema = new mongoose.Schema({
  id: String,
  title: String,
  url: String,
  date: String,
  source: String
}, { _id: false });

const entrySchema = new mongoose.Schema({
  fighter1: { type: String, required: true },
  fighter2: { type: String, required: true },
  fightDate: { type: String, required: true },
  prediction: { type: String, required: true },
  result: String,
  reaction: String,
  article: articleSchema
}, { timestamps: true });

const Entry = mongoose.model('Entry', entrySchema);

function readText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function renderEntry(res, options = {}) {
  res.render('matchup', {
    articles: [],
    newsQuery: '',
    newsStatus: '',
    error: '',
    values: {},
    ...options
  });
}

async function searchNews(query) {
  const apiKey = process.env.GUARDIAN_API_KEY;
  if (!apiKey) {
    return { articles: [], newsStatus: 'Add a Guardian API key to enable boxing news search.' };
  }
  if (!query) return { articles: [], newsStatus: '' };

  const url = new URL('https://content.guardianapis.com/search');
  url.search = new URLSearchParams({
    'api-key': apiKey,
    tag: 'sport/boxing',
    q: query,
    'page-size': '6'
  });

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error('Guardian request failed');
    const data = await response.json();
    const articles = data.response.results
      .filter(item => item.id && item.webTitle && item.webUrl?.startsWith('https://www.theguardian.com/'))
      .map(item => ({
        id: item.id,
        title: item.webTitle,
        url: item.webUrl,
        date: item.webPublicationDate?.slice(0, 10) || '',
        source: 'The Guardian'
      }));
    return { articles, newsStatus: articles.length ? '' : 'No boxing articles found for this search.' };
  } catch {
    return { articles: [], newsStatus: 'Boxing news is unavailable right now. Try again shortly.' };
  }
}

router.get('/', async (req, res) => {
  const entries = await Entry.find().sort({ fightDate: -1, createdAt: -1 }).lean();
  res.render('fight-journal', { entries, error: '', values: {} });
});

router.post('/entries', async (req, res) => {
  const fighter1 = readText(req.body?.fighter1);
  const fighter2 = readText(req.body?.fighter2);
  const fightDate = readText(req.body?.fightDate);
  const prediction = readText(req.body?.prediction);
  const values = { fighter1, fighter2, fightDate, prediction };

  let error = '';
  if (!fighter1 || !fighter2 || !prediction || !validDate(fightDate)) {
    error = 'Enter both fighter names, a valid fight date, and your prediction.';
  } else if (fighter1.toLowerCase() === fighter2.toLowerCase()) {
    error = 'Enter two different fighters.';
  } else if (fighter1.length > 80 || fighter2.length > 80 || prediction.length > 500) {
    error = 'Use up to 80 characters per fighter name and 500 for the prediction.';
  }

  if (error) {
    const entries = await Entry.find().sort({ fightDate: -1, createdAt: -1 }).lean();
    return res.status(400).render('fight-journal', { entries, error, values });
  }

  const entry = await Entry.create(values);
  res.redirect(303, `/entries/${entry.id}`);
});

router.param('id', async (req, res, next, id) => {
  if (mongoose.isObjectIdOrHexString(id)) {
    res.locals.entry = await Entry.findById(id);
  }

  if (!res.locals.entry) {
    return res.status(404).render('error', { status: 404, message: 'Fight entry not found.' });
  }
  next();
});

router.get('/entries/:id', async (req, res) => {
  const newsQuery = readText(req.query.q);
  if (newsQuery.length > 120) {
    return renderEntry(res.status(400), { newsQuery, newsStatus: 'Use 120 characters or fewer.' });
  }
  renderEntry(res, { newsQuery, ...await searchNews(newsQuery) });
});

router.post('/entries/:id/result', async (req, res) => {
  const result = readText(req.body?.result);
  const reaction = readText(req.body?.reaction);

  if (!result || result.length > 160 || reaction.length > 1000) {
    return renderEntry(res.status(400), {
      error: 'Enter a result of up to 160 characters and a reaction of up to 1,000.',
      values: { result, reaction }
    });
  }

  const entry = res.locals.entry;
  entry.result = result;
  entry.reaction = reaction;
  await entry.save();
  res.redirect(303, `/entries/${entry.id}`);
});

router.post('/entries/:id/article', async (req, res) => {
  const newsQuery = readText(req.body?.newsQuery);
  const articleId = readText(req.body?.articleId);
  if (!articleId || !newsQuery || newsQuery.length > 120) {
    return renderEntry(res.status(400), { error: 'Search for and select a boxing article.' });
  }

  const { articles, newsStatus } = await searchNews(newsQuery);
  const article = articles.find(item => item.id === articleId);
  if (!article) {
    return renderEntry(res.status(400), {
      newsQuery,
      articles,
      newsStatus,
      error: 'Could not attach that article. Search again and pick an article from the results.'
    });
  }

  const entry = res.locals.entry;
  entry.article = article;
  await entry.save();
  res.redirect(303, `/entries/${entry.id}`);
});

app.use(router);

app.use((req, res) => {
  res.status(404).render('error', { status: 404, message: 'Page not found.' });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error.status >= 400 && error.status < 500 ? error.status : 500;
  if (status === 500) console.error(error.message);
  const message = status === 500 ? 'Something went wrong. Try again shortly.' : 'The request could not be processed.';
  res.status(status).render('error', { status, message });
});

async function start() {
  if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI in .env.');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  app.listen(port, '0.0.0.0', () => console.log(`Boxing Fight Journal is at http://localhost:${port}`));
}

start().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
