// Express routes fixture (CALLG-004): app routes, a router mounted with a
// prefix, a nested router, app.route chains and inline handlers.
const express = require('express');
const { Router } = require('express');

const app = express();
const api = express.Router();
const users = Router();

function health(req, res) {
  res.send('ok');
}

const listUsers = (req, res) => {
  res.json([]);
};

class UserHandlers {
  static show(req, res) {
    res.json({});
  }
}

app.get('/health', health);
app.post('/login', authenticate, (req, res) => res.sendStatus(204));

users.get('/', listUsers);
users.get('/:id', UserHandlers.show);
users.delete('/:id', async function (req, res) {
  res.sendStatus(204);
});

api.use('/users', users);
app.use('/api/', api);

app.route('/books')
  .get(listUsers)
  .put((req, res) => res.end());

app.all('*', notFound);

const cache = new Map();
cache.get('/not-a-route');
