import 'dotenv/config';
import { createApiApp } from '../src/server/app.ts';

// Vercel Serverless Function entry point for all /api/* routes
const app = createApiApp();

export default app;
