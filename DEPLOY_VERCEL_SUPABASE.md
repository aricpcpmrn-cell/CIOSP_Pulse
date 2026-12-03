# Deploy na Vercel com Supabase Auth (CPF), RBAC e PostGIS — CIOSP Pulse

Este projeto roda nativamente na **Vercel** (Frontend React/Vite 8 + Serverless API em `api/index.ts`) conectado ao **Supabase** (**Supabase Auth** exclusivo com autenticação por **CPF e senha** + **PostgreSQL + PostGIS** + **Row Level Security**), com cartografia **100% open-source** (Leaflet, React Leaflet, OpenStreetMap, Leaflet.heat e Leaflet.markercluster).

> **Segurança e Conformidade:** Firebase Authentication, Login com Google e Google Maps Platform foram completamente removidos. Não há cadastro público de usuários e não existe geração aleatória de segredo de sessão em memória no ambiente de produção.

---

## 1. Autenticação por CPF, 1º Acesso com Matrícula e Perfis (RBAC)

- **Login por CPF:** os usuários acessam o sistema informando o **CPF** (`000.000.000-00`) e a senha. A verificação das credenciais ocorre no servidor (`POST /api/auth/login-cpf`) via **Supabase Auth**, sem expor endereços internos ou revelar se um CPF está cadastrado.
- **Cadastro pelo Administrador e 1º Acesso Obrigatório:**
  1. O `ADMINISTRADOR` cadastra novos usuários informando **Nome completo**, **CPF** e **Matrícula funcional** (mínimo 6 caracteres), além de perfil e unidade.
  2. A conta é criada no Supabase Auth tendo o **número da matrícula como senha inicial** e `must_change_password = true` em `public.profiles`.
  3. No primeiro login (CPF + matrícula), o sistema bloqueia todas as rotas operacionais (`403 PASSWORD_CHANGE_REQUIRED`) e exibe obrigatoriamente a tela de **Cadastro de Senha Pessoal** (mínimo 8 caracteres, diferente da matrícula e do CPF).
  4. Após salvar a senha pessoal (`POST /api/auth/complete-first-password`), `must_change_password` passa para `false` e o acesso ao painel é liberado.
  5. O administrador também pode redefinir a senha de qualquer usuário de volta para a matrícula (forçando novo cadastro de senha pessoal e revogando sessões anteriores).
- **Credenciais e Senhas:** gerenciadas exclusivamente pela tabela nativa `auth.users` do **Supabase Auth**. A tabela `public.profiles` **nunca** armazena senhas, hashes ou tokens.
- **Segurança das Sessões em Produção:** em produção (Vercel), o sistema utiliza exclusivamente os JWTs nativos do **Supabase Auth**. Nenhum segredo aleatório em memória é gerado em produção. Caso seja necessário habilitar fallback local de sessão em cenários específicos, configure explicitamente `AUTH_JWT_SECRET` com pelo menos 32 caracteres aleatórios.
- **Trigger Seguro (`on_auth_user_created`):** qualquer novo registro em `auth.users` cria automaticamente um perfil em `public.profiles` **sem privilégios administrativos** (`perfil_acesso = 'CONSULTA'`, `status = 'PENDENTE'`), exigindo liberação explícita de um `ADMINISTRADOR`.
- **Níveis de Acesso (validados no Backend Serverless + RLS do PostgreSQL + Frontend):**
  - `ADMINISTRADOR`: gerenciamento de usuários, alteração de perfis/status, redefinição para matrícula, bloqueio/desbloqueio, revogação de sessões, importação de arquivos, dashboards, mapas, exportação de relatórios, consulta aos logs de auditoria e visualização da aba Base de Dados.
  - `ANALISTA`: importação de PDF/CSV/Excel, dashboards, análise estatística, mapas de calor/PostGIS e exportação/impressão de relatórios dentro do próprio escopo autorizado.
  - `CONSULTA`: visualização somente leitura de dashboards e mapas dentro do próprio escopo autorizado (sem permissão para importar, alterar, excluir ou exportar).
- **Bloqueio Imediato e Revogação de Sessão:** toda requisição à API valida o JWT do Supabase e consulta `public.profiles.status = 'ATIVO'`, `must_change_password` e `session_revoked_at`, impedindo que contas bloqueadas ou inativadas continuem acessando dados com tokens anteriormente emitidos.

---

## 2. Executar a Migração no Supabase (Sem Perda de Dados)

Os scripts SQL são **100% idempotentes e não destrutivos** (não executam `DROP TABLE` nem `TRUNCATE`):

1. Acesse o painel do seu projeto em [supabase.com](https://supabase.com).
2. Abra **SQL Editor**.
3. **Instalação nova:** execute `supabase/schema.sql`.
4. **Banco existente (atualização):** execute em ordem:
   - `supabase/migrations/002_supabase_auth_rbac_profiles.sql` (cria `public.profiles`, `public.audit_logs`, `public.legacy_uid_migrations`, triggers RBAC e políticas RLS);
   - `supabase/migrations/003_cpf_auth_first_login_password.sql` (adiciona `cpf` único de 11 dígitos e `must_change_password` em `public.profiles`).

---

## 3. Cadastrar o Primeiro Administrador

1. No painel do Supabase, vá em **Authentication -> Users -> Add user -> Create new user**.
2. Informe o e-mail institucional do primeiro administrador, defina uma senha forte e marque **Auto Confirm User**.
3. O trigger criará o registro em `public.profiles` com `perfil_acesso = 'CONSULTA'` e `status = 'PENDENTE'`.
4. Abra o **SQL Editor** do Supabase e execute o comando abaixo substituindo pelo CPF (apenas 11 dígitos), matrícula e e-mail do administrador:

```sql
UPDATE public.profiles
SET
  nome_completo = 'Nome Completo do Administrador',
  cpf = '00000000000',
  matricula_funcional = '000000',
  posto_graduacao = 'Coordenação CIOSP',
  unidade_lotacao = 'CIOSP Central',
  perfil_acesso = 'ADMINISTRADOR',
  status = 'ATIVO',
  must_change_password = false,
  updated_at = now()
WHERE lower(email) = lower('admin@sua-instituicao.gov.br');
```

5. Acesse o CIOSP Pulse informando o **CPF** cadastrado e a senha definida no passo 2.

---

## 4. Configuração de Recuperação de Senha, Convites e E-mail (SMTP)

1. No painel do Supabase, vá em **Authentication -> Providers -> Email**:
   - Mantenha **Enable Email provider** ativado.
   - Em **Authentication -> Sign In / Providers**, **desabilite o cadastro público** (*Allow new users to sign up* = OFF).
   - Desabilite o provedor **Google** (não é utilizado).
2. Em **Authentication -> URL Configuration**:
   - **Site URL:** `https://seu-projeto.vercel.app`
   - **Redirect URLs:** adicione `https://seu-projeto.vercel.app/**` e (para desenvolvimento local) `http://localhost:3000/**`.
3. Em **Project Settings -> Authentication -> SMTP Settings** (recomendado para produção):
   - Configure o servidor SMTP institucional para garantir a entrega confiável de links de recuperação de senha.

---

## 5. Conexão PostgreSQL Serverless com Supabase (Transaction Pooler — Porta 6543)

Para evitar falhas de rede IPv6 e esgotamento de conexões em funções Serverless da Vercel:

1. No painel do Supabase, clique em **Connect -> Transaction pooler** (porta **6543**).
2. Copie a URI no formato:
   ```
   postgresql://postgres.<PROJECT_REF>:<SENHA>@aws-0-<REGIAO>.pooler.supabase.com:6543/postgres
   ```
3. **Atenção importante:**
   - **Não utilize `db.<PROJECT_REF>.supabase.co:5432` em `DATABASE_URL` na Vercel:** esse host direto é IPv6-only no plano padrão do Supabase, enquanto as funções Serverless da Vercel operam em IPv4 (causando falha `ipv6_direct_on_serverless`).
   - **Codifique caracteres especiais na senha:** se a senha do banco contiver `@`, `#`, `?`, `/`, `:` ou `%`, faça *URL-encoding* (ex.: `@` -> `%40`, `#` -> `%23`).
   - **Prepared statements:** o projeto usa `pg` (`node-postgres`) + `drizzle-orm/node-postgres` com consultas parametrizadas sem nome (*unnamed prepared statements*), 100% compatíveis com o Transaction Pooler (porta 6543). O pool reutiliza `globalThis._postgresPool` com `max: 2`, `idleTimeoutMillis: 5000` e `allowExitOnIdle: true` em ambiente Serverless.
   - **Sem aspas extras:** cole os valores na Vercel sem envolver em aspas simples ou duplas.

---

## 6. Variáveis de Ambiente (Vercel — Escopo Production)

Configure em **Vercel -> Project Settings -> Environment Variables** marcando **Production** (e **Preview**, se desejar):

| Variável | Escopo | Obrigatória | Descrição |
|---|---|---|---|
| `DATABASE_URL` | Servidor | Sim | Connection Pooler IPv4 do Supabase em **Transaction Mode (porta 6543)** |
| `DIRECT_URL` | Servidor / CLI | Opcional | Conexão direta PostgreSQL (porta 5432, para Drizzle CLI) |
| `VITE_SUPABASE_URL` | Frontend | Sim | URL pública do projeto Supabase (lida no build via `import.meta.env`) |
| `VITE_SUPABASE_ANON_KEY` | Frontend | Sim | Chave pública `anon` do Supabase Auth (lida no build via `import.meta.env`) |
| `SUPABASE_URL` | Servidor | Sim | URL do projeto Supabase para a API Serverless (`process.env`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Servidor | Sim | Chave `service_role` exclusiva do servidor (**nunca** use prefixo `VITE_`) |
| `APP_URL` | Servidor | Recomendado | URL pública na Vercel (`https://ciosppulse.vercel.app`) |
| `AUTH_JWT_SECRET` | Servidor | Opcional | Necessária apenas se quiser habilitar fallback de sessão assinada pelo servidor (>= 32 caracteres); não necessária com Supabase Auth nativo |
| `VITE_OSM_TILE_URL` | Frontend | Opcional | Servidor próprio de tiles OpenStreetMap (padrão: OpenStreetMap gratuito sem chave de API) |
| `VITE_OSM_TILE_ATTRIBUTION` | Frontend | Opcional | Texto de atribuição do servidor próprio de tiles OSM |
| `OPENROUTER_API_KEY` | Servidor | Opcional | Chave OpenRouter (exclusiva do servidor) |
| `OPENROUTER_MODEL` | Servidor | Opcional | `nvidia/nemotron-3-ultra-550b-a55b` |
| `OPENROUTER_AI_AUTHORIZED` | Servidor | Opcional | Defina `true` **somente** se houver autorização institucional para envio à IA externa (padrão `false`) |

> **Atenção:** variáveis `VITE_*` são injetadas durante o **build do frontend**. Sempre execute um **Redeploy** após criar ou alterar qualquer variável na Vercel.

---

## 7. Diagnóstico via `/api/health`

Após publicar, acesse `https://seu-projeto.vercel.app/api/health`. O endpoint retorna diagnósticos sanitizados (sem expor senhas, URLs ou tokens):

- `database.diagnostic`:
  - `ok`: conexão PostgreSQL ativa;
  - `missing_env`: `DATABASE_URL` ausente em Production;
  - `ipv6_direct_on_serverless`: `DATABASE_URL` usa `db.<ref>.supabase.co:5432` em vez do Pooler IPv4 (`pooler.supabase.com:6543`);
  - `pooler_tenant_error`: usuário da URI do Pooler não está no formato `postgres.<project-ref>`;
  - `auth_failed`: usuário ou senha incorretos (ou senha com caracteres especiais sem URL-encoding);
  - `ssl_error`: erro na negociação TLS/SSL;
  - `timeout` / `host_unreachable`: projeto Supabase pausado ou host incorreto.
- `database.schemaStatus`: `ready` ou `pending_migrations` (lista tabelas/colunas ausentes caso falte rodar `supabase/schema.sql` ou a migração `003`).
- `postgisAvailable`: indica se a extensão PostGIS está ativa (`spatialEngine: "postgis"` vs `"haversine"`).
- `supabaseAuth.status`: indica se `SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY` estão presentes.

---

## 8. Procedimento de Publicação na Vercel e Desenvolvimento Local

1. **Gerenciador de pacotes consistente:** o projeto utiliza `bun.lock` (detectado automaticamente pela Vercel com `bun install`).
2. **TypeScript separado:**
   - Frontend: `tsconfig.app.json` (`npm run typecheck:app`, com `vite/client`);
   - Backend / Serverless: `tsconfig.node.json` (`npm run typecheck:server`, com `node`);
   - Raiz `tsconfig.json`: sem `types: ["vite/client"]`, garantindo transpilação limpa da API Serverless no `@vercel/node`.
3. **Publicação na Vercel:**
   - Faça commit e push das alterações para o repositório conectado à Vercel.
   - Confirme as variáveis da Seção 6 em **Vercel -> Settings -> Environment Variables -> Production**.
   - Execute **Deployments -> Redeploy** (desmarcando *Use existing Build Cache* na primeira publicação após corrigir variáveis).
   - Valide `https://seu-projeto.vercel.app/api/health` (`database.connected: true`, `database.schemaStatus: "ready"`, `supabaseConfigured: true`).
4. **Desenvolvimento local:**

```bash
cp .env.example .env
# Preencha as variáveis do Supabase no .env
bun install
npm run dev
```

A aplicação local rodará em `http://localhost:3000`.
