# Deploy na Vercel com Supabase Auth (CPF), RBAC e PostGIS — CIOSP Pulse

Este projeto roda nativamente na **Vercel** (Frontend React/Vite + Serverless API em `api/index.ts`) conectado ao **Supabase** (**Supabase Auth** exclusivo com autenticação por **CPF e senha** + **PostgreSQL + PostGIS** + **Row Level Security**), com cartografia **100% open-source** (Leaflet, React Leaflet, OpenStreetMap, Leaflet.heat e Leaflet.markercluster).

> **Segurança e Conformidade:** Firebase Authentication, Login com Google e Google Maps Platform foram completamente removidos. Não há cadastro público de usuários e não existem credenciais administrativas fixas no código-fonte.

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

## 3. Cadastrar o Primeiro Administrador (Sem Senhas Fixas no Código)

Como o cadastro público é desabilitado e não existem credenciais padrão no código-fonte:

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

5. Acesse o CIOSP Pulse informando o **CPF** cadastrado e a senha definida no passo 2. A partir da aba **Gerenciamento de Usuários**, o administrador poderá cadastrar novos usuários com **Nome completo**, **CPF** e **Matrícula**.

---

## 4. Configuração de Recuperação de Senha, Convites e E-mail (SMTP)

1. No painel do Supabase, vá em **Authentication -> Providers -> Email**:
   - Mantenha **Enable Email provider** ativado.
   - Em **Authentication -> Sign In / Providers**, **desabilite o cadastro público** (*Allow new users to sign up* = OFF) se desejar reforço adicional no Supabase Auth (o backend já provisiona contas via `supabase.auth.admin` com `SUPABASE_SERVICE_ROLE_KEY`).
   - Desabilite o provedor **Google** (não é utilizado).
2. Em **Authentication -> URL Configuration**:
   - **Site URL:** `https://seu-projeto.vercel.app`
   - **Redirect URLs:** adicione `https://seu-projeto.vercel.app/**` e (para desenvolvimento local) `http://localhost:3000/**`.
3. Em **Authentication -> Email Templates**:
   - Revise os modelos **Invite user** e **Reset Password** para o texto institucional desejado.
4. Em **Project Settings -> Authentication -> SMTP Settings** (recomendado para produção):
   - Configure o servidor SMTP institucional (ou provedor SMTP dedicado) para evitar o limite padrão de e-mails do Supabase Free Tier e garantir a entrega confiável de convites e links de recuperação de senha.

---

## 5. Migração Segura de Registros Legados (Firebase UID -> Supabase UUID)

Caso o banco já possua registros antigos em `public.users` / `public.police_reports` vinculados a UIDs do Firebase, **não há associação automática sem verificação**. Para migrar após confirmar a titularidade da conta:

1. Crie a nova conta do titular pelo painel **Gerenciamento de Usuários** (gerando um UUID no Supabase Auth).
2. Identifique o UID legado em `public.users` e o UUID novo em `public.profiles`.
3. Execute no **SQL Editor** do Supabase como administrador verificado:

```sql
SELECT public.migrate_legacy_user_to_supabase(
  'UID_LEGADO_FIREBASE',
  'UUID-DESTINO-SUPABASE-AUTH'::uuid,
  'UUID-DO-ADMINISTRADOR-ATIVO'::uuid,
  'Migração verificada após confirmação de identidade funcional'
);
```

A função transfere `police_reports` e `productivity_tasks` de forma transacional, registra o vínculo em `public.legacy_uid_migrations` e grava o evento em `public.audit_logs`.

---

## 6. Variáveis de Ambiente (Vercel e Local)

Configure em **Vercel -> Project Settings -> Environment Variables**:

| Variável | Escopo | Obrigatória | Descrição |
|---|---|---|---|
| `DATABASE_URL` | Servidor | Sim | Connection Pooler do Supabase (porta 6543, Transaction Mode) |
| `DIRECT_URL` | Servidor / CLI | Opcional | Conexão direta PostgreSQL (porta 5432, para Drizzle CLI) |
| `VITE_SUPABASE_URL` | Frontend | Sim | URL pública do projeto Supabase |
| `VITE_SUPABASE_ANON_KEY` | Frontend | Sim | Chave pública `anon` do Supabase Auth |
| `SUPABASE_URL` | Servidor | Sim | URL do projeto Supabase para o backend Serverless |
| `SUPABASE_SERVICE_ROLE_KEY` | Servidor | Sim | Chave `service_role` (exclusiva do servidor para ações administrativas autenticadas; **nunca** use prefixo `VITE_`) |
| `VITE_OSM_TILE_URL` | Frontend | Opcional | Servidor próprio de tiles OpenStreetMap (padrão: CARTO/OSM gratuito) |
| `VITE_OSM_TILE_ATTRIBUTION` | Frontend | Opcional | Texto de atribuição do servidor próprio de tiles OSM |
| `OPENROUTER_API_KEY` | Servidor | Opcional | Chave OpenRouter (exclusiva do servidor) |
| `OPENROUTER_MODEL` | Servidor | Opcional | `nvidia/nemotron-3-ultra-550b-a55b` |
| `OPENROUTER_AI_AUTHORIZED` | Servidor | Opcional | Defina `true` **somente** se houver autorização institucional para envio de síntese à IA externa (padrão `false`: processamento 100% local) |
| `APP_URL` | Servidor | Recomendado | URL pública da aplicação na Vercel (`https://seu-projeto.vercel.app`) |

> **Variáveis removidas:** nenhuma variável do Firebase, Google OAuth ou Google Maps (`GOOGLE_MAPS_API_KEY`) é utilizada.

---

## 7. Deploy na Vercel e Desenvolvimento Local

1. Conecte o repositório à [Vercel](https://vercel.com) — o arquivo `vercel.json` configura automaticamente o build Vite (`dist/`), as Serverless Functions (`/api/*` -> `api/index.ts`) e o fallback SPA.
2. Cadastre as variáveis da tabela acima na Vercel e realize o deploy.
3. Para rodar localmente:

```bash
cp .env.example .env
# Preencha as variáveis do Supabase no .env
npm install
npm run dev
```

A aplicação local rodará em `http://localhost:3000`.
