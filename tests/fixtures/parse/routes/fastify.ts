// Fastify routes fixture (CALLG-004): shorthand routes, fastify.route,
// plugins registered with a prefix (inline and named, nested) and inline handlers.
import Fastify, { FastifyInstance } from 'fastify';

const fastify = Fastify({ logger: true });

async function getStatus(request, reply) {
  return { ok: true };
}

fastify.get('/status', getStatus);
fastify.post('/echo', { schema: {} }, async (request, reply) => request.body);

fastify.route({
  method: ['GET', 'HEAD'],
  url: '/info',
  handler: getStatus,
});

async function itemRoutes(instance: FastifyInstance) {
  instance.get('/', async () => []);
  instance.put('/:id', { handler: getStatus });
}

fastify.register(
  async (v1, opts) => {
    v1.get('/ping', async () => 'pong');
    v1.register(itemRoutes, { prefix: '/items' });
  },
  { prefix: '/v1' },
);
