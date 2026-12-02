# Deploy na Vercel com Banco de Dados Supabase + PostGIS — CIOSP Pulse

Este projeto está estruturado para rodar nativamente na **Vercel** (Frontend React/Vite + Serverless API em `api/index.ts`) conectado ao **Supabase** (PostgreSQL + **PostGIS** + Supabase Auth), utilizando uma pilha cartográfica **100% open-source** e sem necessidade de chaves pagas ou cartão de crédito para mapas.

## Pilha Cartográfica e Espacial (Código Aberto)

- **Leaflet + React Leaflet**: mapas interativos sem chave de API paga.
- **OpenStreetMap (CARTO Positron / Voyager CDN + OSM Padrão)**: base cartográfica aderente às políticas de uso de tiles do OpenStreetMap (e extensível para servidor próprio via `VITE_OSM_TILE_URL`).
- **Leaflet.heat**: geração de mapas de calor e manchas criminais ponderadas por gravidade.
- **Leaflet.markercluster**: agrupamento inteligente de ocorrências próximas.
- **PostGIS no Supabase**: coluna espacial `geom geometry(Point, 4326)` com índice `GIST`, trigger automático de sincronização e funções espaciais (`ST_DWithin`, `ST_Distance`, `ST_SnapToGrid`) respeitando RLS.
- **Privacidade Operacional**: arquivos PDF, CSV e Excel têm suas coordenadas `latitude`/`longitude` originais priorizadas diretamente; **nenhum dado policial sigiloso é enviado a serviços externos de geocodificação**.

---

## 1. Configurar o Supabase (PostgreSQL + PostGIS + Auth)

1. Crie um projeto gratuito em [supabase.com](https://supabase.com).
2. Abra **SQL Editor** no painel do Supabase, cole o conteúdo de `supabase/schema.sql` e clique em **Run**.
   - Ativa automaticamente a extensão `postgis` (`create extension if not exists postgis;`).
   - Cria as tabelas, a coluna espacial `geom geometry(Point, 4326)`, o índice espacial `GIST`, o trigger que sincroniza `latitude`/`longitude` com `geom`, as funções espaciais (`get_incidents_within_radius` e `get_spatial_hotspots`), o trigger de usuários `auth.users -> public.users` e todas as políticas de **Row Level Security (RLS)**.
3. Em **Project Settings -> Database -> Connection string**, copie:
   - **Transaction Pooler (porta 6543)** -> `DATABASE_URL` (recomendado para Vercel Serverless).
   - **Direct connection (porta 5432)** -> `DIRECT_URL` (opcional, para `npx drizzle-kit push`).
4. Em **Project Settings -> API**, copie:
   - **Project URL** -> `VITE_SUPABASE_URL` e `SUPABASE_URL`
   - **anon public key** -> `VITE_SUPABASE_ANON_KEY`
   - **service_role secret key** -> `SUPABASE_SERVICE_ROLE_KEY`
5. Em **Authentication -> Providers**:
   - **Email** já vem habilitado por padrão (login e cadastro imediato).
   - Opcionalmente habilite **Google** inserindo seu Client ID/Secret do Google Cloud.

---

## 2. Deploy na Vercel

1. Envie o repositório para o GitHub/GitLab/Bitbucket e importe-o na [Vercel](https://vercel.com).
2. A Vercel detectará automaticamente o `vercel.json`:
   - Build: `npm run build` (`dist/`)
   - API Serverless: todas as rotas `/api/*` são encaminhadas para `api/index.ts` (60s timeout, 1024 MB RAM).
   - SPA Fallback: todas as demais rotas servem `index.html`.
3. Configure as variáveis de ambiente em **Project Settings -> Environment Variables**:

| Variável | Obrigatória | Descrição |
|---|---|---|
| `DATABASE_URL` | Sim | Connection Pooler do Supabase (porta 6543) |
| `DIRECT_URL` | Opcional | Conexão direta PostgreSQL (porta 5432, para Drizzle CLI) |
| `VITE_SUPABASE_URL` | Sim | URL do projeto Supabase (frontend) |
| `VITE_SUPABASE_ANON_KEY` | Sim | Chave pública `anon` do Supabase (frontend) |
| `SUPABASE_URL` | Sim | URL do projeto Supabase (backend Serverless) |
| `SUPABASE_SERVICE_ROLE_KEY` | Sim | Chave privada `service_role` do Supabase (backend Serverless) |
| `OPENROUTER_API_KEY` | Sim | Chave OpenRouter para resumos com NVIDIA Nemotron 3 Ultra |
| `OPENROUTER_MODEL` | Sim | `nvidia/nemotron-3-ultra-550b-a55b` |
| `APP_URL` | Sim | URL final do projeto na Vercel (`https://seu-app.vercel.app`) |
| `VITE_OSM_TILE_URL` | Opcional | URL de servidor próprio de tiles OpenStreetMap (se omitido, usa CARTO/OSM automaticamente) |
| `VITE_OSM_TILE_ATTRIBUTION` | Opcional | Texto de atribuição do servidor próprio de tiles OSM |

> **Nota:** Nenhuma variável do Google Maps (`GOOGLE_MAPS_API_KEY` / `VITE_GOOGLE_MAPS_API_KEY`) é utilizada ou exigida. Todos os mapas, manchas de calor, clusters e PDFs georreferenciados operam com tecnologias de código aberto.

4. Após o deploy, volte ao Supabase em **Authentication -> URL Configuration** e adicione `https://seu-app.vercel.app` em **Site URL** e **Redirect URLs**.

---

## 3. Desenvolvimento Local

```bash
cp .env.example .env
# Preencha as variáveis do Supabase e OpenRouter no .env
npm install
npm run dev
```

O servidor local rodará em `http://localhost:3000`.
