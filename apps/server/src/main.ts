import Fastify from 'fastify';

const app = Fastify({ logger: true });
app.get('/api/health', async () => ({ status: 'ok', driver: 'sqlite' }));
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
