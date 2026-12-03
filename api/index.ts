import dotenv from 'dotenv';
import { createApiApp } from '../src/server/app.ts';

// Only load local .env outside Vercel Serverless; on Vercel, runtime env vars are injected directly into process.env
if (!process.env.VERCEL) {
  dotenv.config();
}

// Vercel Serverless Function entry point for all /api/* routes
const app = createApiApp();

export default app;
