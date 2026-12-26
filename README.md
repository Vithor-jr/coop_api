# Coop — backend (NestJS + Prisma + PostgreSQL)

API REST do app para casais, implementada a partir do `Coop_2.pdf` (módulos 1–23 e schema SQL).

## Como rodar
```bash
cp .env.example .env          # defina JWT_SECRET
docker compose up -d          # Postgres 16 (ou use o seu)
npm install                   # também gera o Prisma Client
npx prisma migrate deploy     # aplica prisma/migrations/0001_init
npm run start:dev             # http://localhost:3000/api/v1  |  Swagger: /docs
```

## Decisões importantes
- **O SQL do PDF é a fonte da verdade.** `prisma/migrations/0001_init/migration.sql` é o schema do PDF (enums, CHECKs, triggers, coluna gerada `club`, views, seeds de conquistas e recompensas). `schema.prisma` o espelha (camelCase com `@map`). Use `prisma migrate deploy` (não `migrate dev`, que tentaria "corrigir" o que o Prisma não representa: triggers, views, CHECKs, coluna gerada).
- `media_entries.club` é gerada pelo banco; no Prisma é opcional e nunca escrita.
- Valores monetários (`numeric`) saem como **string** no JSON, para não perder precisão.
- Todo usuário nasce com um casal próprio; ao usar o código de vínculo (`POST /couple/join`) ele é movido para o casal de quem convidou (o casal "solo" vazio é apagado). O trigger do banco garante no máximo 2 membros. Só é possível entrar se você estiver sozinho(a) no seu casal.
- Autenticação: JWT de acesso (15 min) + refresh token rotativo guardado como hash; reuso de refresh derruba todas as sessões. Senhas com argon2. Códigos (e-mail/telefone/reset/convite) guardados só como SHA-256.
- Privacidade: humor, sono e ciclo só aparecem para o parceiro(a) se o registro tiver `sharedWithPartner = true`. Notas e agenda privadas só para o autor.

## Mapa spec → API (prefixo `/api/v1`)
| Spec | Rotas |
|---|---|
| 20–22 Auth/cadastro/validação | `/auth/*` (register, login, refresh, logout, verify-email/phone, forgot/reset-password), `/users/me` |
| 23 Vínculo do casal | `/couple`, `/couple/invite`, `/couple/join`, `/couple/membership` (DELETE) |
| 1–4 Clubes | `/media` (filtros `category`/`club`), `/media/ranking`, `/media/retrospective?year=`, `/media/:id/rating`, `/media/:id/goals`, `/media/catalog/search` (Open Library para livros) |
| 5 Recomendações | `/recommendations`, `/recommendations/suggestions`, `:id/accept`, `:id/dismiss` |
| 6, 10 Agenda | `/agenda`, `/agenda/calendar?month=YYYY-MM`, `/agenda/categories`, `:id/complete` |
| 7 Finanças | `/finance/transactions`, `/finance/bills` (+ `pay`, `urgent`), `/finance/emergency-fund`, `/finance/stats` |
| 8 Moradia | `/chores`, `/chores/assignments/distribute` (random/manual), `/chores/board`, `assignments/:id/accept|complete|skip`, `/chores/rewards/suggestions` |
| 9 Compras | `/shopping/lists`, `/shopping/lists/month-end`, `/shopping/missing`, `/shopping/items/:id/bought` |
| 11–19 | `/sleep`, `/mood`, `/achievements`, `/gallery`, `/focus`, `/goals`, `/wishlist`, `/cycle`, `/notes` |
| Notificações | `/notifications`, `/notifications/push-tokens` (Expo Push); cron a cada minuto gera lembretes de agenda, contas, tarefas da casa e check-in de humor às 20h |

## Pendências / próximos passos
- **E-mail/SMS**: `MessagingService` só registra no log; plugue SES/SendGrid/Twilio.
- **Flo 2.0 (LGPD)**: dado de saúde exige consentimento específico; o schema do PDF não tem coluna de consentimento. Sugestão: tabela `user_consents` e checagem no `CycleService`. Já existe `DELETE /cycle/data` (exclusão total). Criptografia em repouso fica a cargo do banco/infra.
- **Catálogos de filmes/séries/jogos** (TMDB/IGDB): exigem chave de API; o ponto de extensão é `MediaService.searchCatalog`.
- **Galeria**: armazenamento em disco local (`UPLOAD_DIR`); troque por S3/R2 mantendo `storage_key`.
- **Bloqueio de tela** (foco): é feito pelo app; a API só registra a sessão.
- Sem testes automatizados ainda (o PDF prevê Insomnia + testes manuais).
