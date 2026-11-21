const Koa = require('koa');
const Router = require('@koa/router');

const app = new Koa();
const router = new Router({ prefix: '/api' });
const admin = new Router();

async function listUsers(ctx) {
  ctx.body = [];
}

router.get('/users', listUsers);
router.post('/users', async (ctx) => {
  ctx.status = 201;
});
router.get('user', '/users/:id', listUsers);
router.del('/users/:id', listUsers);
router.all('/any', listUsers);

admin.prefix('/admin');
admin.put('/settings', listUsers);

const nested = new Router();
nested.get('/inner', listUsers);
router.use('/nested', nested.routes());

ctx.get('X-Header');

app.use(router.routes()).use(router.allowedMethods());
app.listen(3000);
