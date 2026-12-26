--
-- =====================================================================
-- COOP — App para casais
-- Schema completo (PostgreSQL 13+)
--
-- Convenções:
-- * PKs uuid (gen_random_uuid, nativo a partir do PG 13).
-- * Todo dado compartilhado pelo casal tem couple_id (ON DELETE CASCADE).
-- * Referências a autores/responsáveis usam ON DELETE SET NULL, para
-- não perder o histórico do casal caso uma conta seja removida.
-- * Que os usuários referenciados (assigned_to, paid_by...) pertencem
-- ao mesmo casal é validado no service (NestJS), não no banco.
-- * Datas/horas com timezone (timestamptz); valores em numeric(12,2).
--
-- Mapa dos módulos (numeração do documento Coop_2.pdf):
-- 20-23 Autenticação, cadastro, validação e vínculo do casal
-- 1-4 Clubes (livro/quadrinho, filmes/cinema, séries/animes/doramas, jogos)
-- 5 Recomendações
-- 6, 10 Agenda compartilhada / geral
-- 7 Organização financeira
-- 8 Organização da moradia (tarefas da casa)
-- 9 Lista de compras
-- 11 Horas de sono 12 Humor               13 Conquistas
-- 14 Fotos/vídeos 15 Horário de foco 16 Metas de casal
-- 17 Lista de desejos
-- 18 Flo 2.0 (acompanhamento de ciclo menstrual — dado sensível, LGPD)
-- 19 Anotações        + notificações (6c, 7f, 8f, ...)
--
-- =====================================================================
-- ---------------------------------------------------------------------
-- 0. TIPOS ENUMERADOS
-- ---------------------------------------------------------------------
CREATE TYPE user_role                         AS ENUM ('user', 'admin');
CREATE TYPE user_token_type                        AS ENUM ('email_verification', 'phone_verification',
'password_reset', 'couple_invite');
CREATE TYPE push_platform                        AS ENUM ('ios', 'android', 'web');
CREATE TYPE notification_type                   AS ENUM ('task_deadline', 'bill_deadline',
'chore_upcoming', 'shopping_missing', 'mood_checkin', 'recommendation', 'couple',
'system');
CREATE TYPE media_category                 AS ENUM ('book', 'comic', 'movie', 'cinema', 'series',
'anime', 'dorama', 'game');
CREATE TYPE media_club                   AS ENUM ('books', 'movies', 'series', 'games');
CREATE TYPE entry_status    AS ENUM ('planned', 'in_progress', 'completed',
'dropped');
CREATE TYPE recommendation_status AS ENUM ('pending', 'accepted', 'dismissed');
CREATE TYPE agenda_status                AS ENUM ('pending', 'done');
CREATE TYPE agenda_visibility           AS ENUM ('shared', 'private');
CREATE TYPE transaction_kind    AS ENUM ('income', 'expense');
CREATE TYPE transaction_category AS ENUM ('salary', 'extra_income', 'shopping', 'food',
'other');
CREATE TYPE bill_status      AS ENUM ('pending', 'paid', 'overdue');
CREATE TYPE fund_movement_type AS ENUM ('deposit', 'withdrawal');
CREATE TYPE assignment_method  AS ENUM ('manual', 'random');
CREATE TYPE assignment_status AS ENUM ('proposed', 'accepted', 'done', 'skipped');
CREATE TYPE urgency_level      AS ENUM ('low', 'medium', 'high');
CREATE TYPE shopping_list_kind AS ENUM ('general', 'month_end');
CREATE TYPE shopping_item_status AS ENUM ('pending', 'bought');
CREATE TYPE gallery_file_kind           AS ENUM ('photo', 'video');
CREATE TYPE focus_status               AS ENUM ('running', 'completed', 'interrupted');
CREATE TYPE goal_status                AS ENUM ('active', 'completed', 'cancelled');
CREATE TYPE wish_status                AS ENUM ('wanted', 'purchased');
CREATE TYPE flow_intensity             AS ENUM ('none', 'light', 'medium', 'heavy');
-- ---------------------------------------------------------------------
-- 1. FUNÇÕES UTILITÁRIAS
-- ---------------------------------------------------------------------
CREATE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
NEW.updated_at = now();
RETURN NEW;
END;
$$ LANGUAGE plpgsql;
-- Agrupa as categorias de mídia nos 4 clubes
CREATE FUNCTION media_club_of(c media_category) RETURNS media_club
LANGUAGE sql IMMUTABLE AS $$
SELECT CASE c
WHEN 'book' THEN 'books'::media_club
WHEN 'comic' THEN 'books'
WHEN 'movie' THEN 'movies'
WHEN 'cinema' THEN 'movies'
WHEN 'series' THEN 'series'
WHEN 'anime' THEN 'series'
WHEN 'dorama' THEN 'series'
WHEN 'game' THEN 'games'
END
$$;
-- ---------------------------------------------------------------------
-- 2. CASAL, USUÁRIOS E AUTENTICAÇÃO (itens 20 a 23)
-- ---------------------------------------------------------------------
CREATE TABLE couples (
id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE users (
id           uuid       PRIMARY KEY DEFAULT gen_random_uuid(),
name            varchar(100) NOT NULL,
birth_date       date       NOT NULL,
email          varchar(255) NOT NULL,
phone           varchar(20),                 -- E.164: +5592999999999
password_hash         varchar(255) NOT NULL,              -- bcrypt/argon2
role          user_role NOT NULL DEFAULT 'user', -- permissão de sistema
email_verified_at timestamptz,
phone_verified_at timestamptz,
couple_id        uuid       REFERENCES couples(id) ON DELETE SET NULL,
created_at       timestamptz NOT NULL DEFAULT now(),
updated_at        timestamptz NOT NULL DEFAULT now(),
deleted_at       timestamptz,                  -- soft delete
CONSTRAINT users_email_unique UNIQUE (email),
CONSTRAINT users_email_lowercase CHECK (email = lower(email)),
CONSTRAINT users_phone_format CHECK (phone IS NULL OR phone ~
'^\+[1-9][0-9]{7,14}$')
);
CREATE UNIQUE INDEX users_phone_unique ON users (phone) WHERE phone IS NOT
NULL;
CREATE INDEX users_couple_idx ON users (couple_id);
-- Um casal tem no máximo 2 membros ativos.
-- O FOR UPDATE no casal serializa vínculos simultâneos (evita corrida).
CREATE FUNCTION enforce_couple_max_members() RETURNS trigger AS $$
BEGIN
IF NEW.couple_id IS NOT NULL AND NEW.deleted_at IS NULL THEN
PERFORM 1 FROM couples WHERE id = NEW.couple_id FOR UPDATE;
IF (SELECT count(*) FROM users
WHERE couple_id = NEW.couple_id
AND deleted_at IS NULL
AND id <> NEW.id) >= 2 THEN
RAISE EXCEPTION 'Um casal pode ter no máximo 2 membros (couple_id=%)',
NEW.couple_id
USING ERRCODE = 'check_violation';
END IF;
END IF;
RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_users_couple_max
BEFORE INSERT OR UPDATE OF couple_id ON users
FOR EACH ROW EXECUTE FUNCTION enforce_couple_max_members();
-- Códigos temporários de uso único: validação de e-mail/telefone,
-- redefinição de senha e código de vínculo do casal.
-- Guardar apenas o hash SHA-256 do código.
CREATE TABLE user_tokens (
id      uuid       PRIMARY KEY DEFAULT gen_random_uuid(),
user_id uuid          NOT NULL REFERENCES users(id) ON DELETE CASCADE,
type      user_token_type NOT NULL,
code_hash varchar(64) NOT NULL UNIQUE,
expires_at timestamptz NOT NULL,
used_at timestamptz,
created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_tokens_user_type_idx ON user_tokens (user_id, type);
-- Sessões (refresh tokens) para o login no app
CREATE TABLE refresh_sessions (
id      uuid     PRIMARY KEY DEFAULT gen_random_uuid(),
user_id uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
token_hash varchar(64) NOT NULL UNIQUE,
user_agent text,
ip      inet,
expires_at timestamptz NOT NULL,
revoked_at timestamptz,
created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_sessions_user_idx ON refresh_sessions (user_id);
-- ---------------------------------------------------------------------
-- 3. NOTIFICAÇÕES (prazos de tarefas/contas, tarefas da casa, humor...)
-- ---------------------------------------------------------------------
CREATE TABLE push_tokens (
id          uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
user_id         uuid          NOT NULL REFERENCES users(id) ON DELETE CASCADE,
token          text         NOT NULL UNIQUE,                           -- Expo push token
platform        push_platform NOT NULL,
created_at timestamptz NOT NULL DEFAULT now(),
last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_tokens_user_idx ON push_tokens (user_id);
CREATE TABLE notifications (
id        uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
user_id      uuid         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
type       notification_type NOT NULL,
title     varchar(150)     NOT NULL,
body        text,
ref_table    varchar(50),                 -- ex.: 'bills', 'agenda_items'
ref_id     uuid,
scheduled_for timestamptz      NOT NULL DEFAULT now(),
sent_at      timestamptz,
read_at      timestamptz,
created_at timestamptz        NOT NULL DEFAULT now()
);
CREATE INDEX notifications_due_idx ON notifications (scheduled_for) WHERE sent_at IS
NULL;
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
-- ---------------------------------------------------------------------
-- 4. CLUBES DE MÍDIA (itens 1 a 4)
-- ---------------------------------------------------------------------
-- Catálogo global (a "Obs" de cada clube: banco de livros/filmes/séries/jogos
-- para agilizar o cadastro). Pode ser populado por APIs externas.
CREATE TABLE media_catalog (
id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
category        media_category NOT NULL,
title       varchar(255) NOT NULL,
original_title varchar(255),
creator       varchar(255),                   -- autor / diretor / estúdio / desenvolvedora
release_year smallint,
genre         varchar(100),
total_pages integer          CHECK (total_pages IS NULL OR total_pages > 0),
cover_url       text,
source         varchar(30) NOT NULL DEFAULT 'manual', -- 'openlibrary', 'tmdb', 'igdb',
-- 'manual'...
external_id varchar(100),
metadata         jsonb      NOT NULL DEFAULT '{}',
created_at       timestamptz NOT NULL DEFAULT now(),
UNIQUE (source, external_id)
);
CREATE INDEX media_catalog_title_idx ON media_catalog (category, lower(title));
-- Item que o casal adicionou ao seu clube
CREATE TABLE media_entries (
id      uuid       PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id uuid          NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
catalog_id uuid         REFERENCES media_catalog(id) ON DELETE SET NULL,
added_by uuid           REFERENCES users(id) ON DELETE SET NULL,
category media_category NOT NULL,                     -- livro/quadrinho, filme/cinema,
-- série/anime/dorama, jogo
club     media_club GENERATED ALWAYS AS (media_club_of(category)) STORED,
title   varchar(255) NOT NULL,
genre     varchar(100),                    -- gênero do jogo (e dos demais)
total_pages integer     CHECK (total_pages IS NULL OR total_pages > 0),
status    entry_status NOT NULL DEFAULT 'planned',
consumed_on date,                            -- data em que foi assistido/lido/jogado
created_at timestamptz NOT NULL DEFAULT now(),
updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_entries_couple_club_idx ON media_entries (couple_id, club);
CREATE INDEX media_entries_couple_category_idx ON media_entries (couple_id,
category);
CREATE INDEX media_entries_consumed_idx            ON media_entries (couple_id,
consumed_on);
-- Nota e comentário de CADA pessoa do casal sobre o item
CREATE TABLE media_ratings (
entry_id uuid      NOT NULL REFERENCES media_entries(id) ON DELETE CASCADE,
user_id uuid       NOT NULL REFERENCES users(id) ON DELETE CASCADE,
rating   numeric(3,1) NOT NULL CHECK (rating BETWEEN 0 AND 10),
comment text,                           -- comentário ao terminar
rated_at timestamptz NOT NULL DEFAULT now(),
updated_at timestamptz NOT NULL DEFAULT now(),
PRIMARY KEY (entry_id, user_id)
);
-- Metas de leitura: prazo para ler N páginas (livros/quadrinhos)
CREATE TABLE reading_goals (
id       uuid      PRIMARY KEY DEFAULT gen_random_uuid(),
entry_id   uuid       NOT NULL REFERENCES media_entries(id) ON DELETE
CASCADE,
created_by uuid        REFERENCES users(id) ON DELETE SET NULL,
pages_target integer NOT NULL CHECK (pages_target > 0),
pages_read integer NOT NULL DEFAULT 0 CHECK (pages_read >= 0),
deadline    date      NOT NULL,
completed_at timestamptz,
created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reading_goals_entry_idx ON reading_goals (entry_id);
-- Item 5: recomendações (de uma pessoa para a outra; from_user_id nulo = sugestão do app)
CREATE TABLE recommendations (
id        uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id uuid             NOT NULL REFERENCES couples(id) ON DELETE
CASCADE,
from_user_id uuid            REFERENCES users(id) ON DELETE SET NULL,
to_user_id uuid             REFERENCES users(id) ON DELETE SET NULL,
category     media_category    NOT NULL,
catalog_id uuid            REFERENCES media_catalog(id) ON DELETE SET NULL,
title    varchar(255)      NOT NULL,
note      text,
status     recommendation_status NOT NULL DEFAULT 'pending',
entry_id    uuid          REFERENCES media_entries(id) ON DELETE SET NULL, --
-- preenchido ao aceitar
created_at timestamptz        NOT NULL DEFAULT now(),
responded_at timestamptz
);
CREATE INDEX recommendations_couple_idx ON recommendations (couple_id, status);
-- ---------------------------------------------------------------------
-- 5. AGENDA COMPARTILHADA / GERAL (itens 6 e 10)
-- ---------------------------------------------------------------------
CREATE TABLE event_categories (                                          -- "tipo de evento"
id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id uuid             NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
name         varchar(60) NOT NULL,
color      char(7) CHECK (color IS NULL OR color ~ '^#[0-9A-Fa-f]{6}$'),
UNIQUE (couple_id, name)
);
CREATE TABLE agenda_items (
id            uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id          uuid         NOT NULL REFERENCES couples(id) ON DELETE
CASCADE,
created_by          uuid         REFERENCES users(id) ON DELETE SET NULL,
assigned_to          uuid        REFERENCES users(id) ON DELETE SET NULL,
category_id         uuid         REFERENCES event_categories(id) ON DELETE SET
NULL,
title         varchar(150)      NOT NULL,
description       text,
visibility     agenda_visibility NOT NULL DEFAULT 'shared', -- 'private' = só quem
-- criou vê (agenda geral)
due_at           timestamptz       NOT NULL,          -- prazo / data do evento
all_day         boolean          NOT NULL DEFAULT false,
remind_minutes_before integer         CHECK (remind_minutes_before IS NULL OR
remind_minutes_before >= 0),
status          agenda_status NOT NULL DEFAULT 'pending',
completed_at          timestamptz,
completed_by           uuid        REFERENCES users(id) ON DELETE SET NULL,
created_at         timestamptz      NOT NULL DEFAULT now(),
updated_at          timestamptz     NOT NULL DEFAULT now(),
CHECK ((status = 'done') = (completed_at IS NOT NULL))
);
CREATE INDEX agenda_items_couple_due_idx ON agenda_items (couple_id, due_at);
CREATE INDEX agenda_items_assignee_idx ON agenda_items (assigned_to, status);
-- ---------------------------------------------------------------------
-- 6. ORGANIZAÇÃO FINANCEIRA (item 7)
-- ---------------------------------------------------------------------
-- Entradas (salário fixo / extra, com origem) e saídas (compras, alimentação, outros)
CREATE TABLE transactions (
id          uuid                PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id uuid                       NOT NULL REFERENCES couples(id) ON DELETE
CASCADE,
user_id         uuid               REFERENCES users(id) ON DELETE SET NULL,
kind          transaction_kind NOT NULL,
category         transaction_category NOT NULL,
description varchar(255)                 NOT NULL,
source          varchar(100),                                 -- de onde veio (entradas)
amount           numeric(12,2)            NOT NULL CHECK (amount > 0),
occurred_on date                       NOT NULL DEFAULT CURRENT_DATE,
is_recurring boolean                    NOT NULL DEFAULT false,
created_at timestamptz                    NOT NULL DEFAULT now(),
updated_at timestamptz                     NOT NULL DEFAULT now(),
CHECK (
(kind = 'income' AND category IN ('salary', 'extra_income')) OR
(kind = 'expense' AND category IN ('shopping', 'food', 'other'))
)
);
CREATE INDEX transactions_couple_date_idx ON transactions (couple_id, occurred_on);
-- Contas a pagar
CREATE TABLE bills (
id           uuid       PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id        uuid      NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
created_by        uuid      REFERENCES users(id) ON DELETE SET NULL,
name           varchar(120) NOT NULL,
description      text,
amount          numeric(12,2) NOT NULL CHECK (amount > 0),
due_date          date     NOT NULL,
status        bill_status NOT NULL DEFAULT 'pending',
is_urgent       boolean     NOT NULL DEFAULT false,
is_recurring     boolean     NOT NULL DEFAULT false,
remind_days_before smallint     NOT NULL DEFAULT 3 CHECK (remind_days_before >=
0),
paid_at        timestamptz,
paid_by         uuid      REFERENCES users(id) ON DELETE SET NULL,
transaction_id uuid         REFERENCES transactions(id) ON DELETE SET NULL, --
-- saída gerada ao pagar
created_at    timestamptz NOT NULL DEFAULT now(),
updated_at     timestamptz NOT NULL DEFAULT now(),
CHECK ((status = 'paid') = (paid_at IS NOT NULL))
);
CREATE INDEX bills_couple_due_idx ON bills (couple_id, due_date);
CREATE INDEX bills_couple_status_idx ON bills (couple_id, status);
-- Reserva de emergência (livro-razão de depósitos e retiradas)
CREATE TABLE emergency_fund_movements (
id      uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id uuid            NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
user_id    uuid         REFERENCES users(id) ON DELETE SET NULL,
type     fund_movement_type NOT NULL,
amount      numeric(12,2)   NOT NULL CHECK (amount > 0),
note     varchar(255),
occurred_on date           NOT NULL DEFAULT CURRENT_DATE,
created_at timestamptz       NOT NULL DEFAULT now()
);
CREATE INDEX emergency_fund_couple_idx ON emergency_fund_movements (couple_id,
occurred_on);
-- ---------------------------------------------------------------------
-- 7. ORGANIZAÇÃO DA MORADIA (item 8)
-- ---------------------------------------------------------------------
CREATE TABLE chores (
id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id              uuid         NOT NULL REFERENCES couples(id) ON DELETE
CASCADE,
created_by               uuid        REFERENCES users(id) ON DELETE SET NULL,
name                  varchar(120) NOT NULL,
description            text,
level              smallint NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 5), --
-- quanto maior, melhor a recompensa
default_assignee_id uuid                 REFERENCES users(id) ON DELETE SET NULL,               --
-- responsável fixo (opcional)
time_of_day               time,
days_of_week                smallint[] NOT NULL DEFAULT '{}'
CHECK (days_of_week <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),               -- 0 =
-- domingo ... 6 = sábado
is_active             boolean        NOT NULL DEFAULT true,
reward_description text,                                               -- decidida entre os
-- membros
reward_proposed_by uuid                     REFERENCES users(id) ON DELETE SET NULL,
reward_approved_by uuid                     REFERENCES users(id) ON DELETE SET NULL,
created_at              timestamptz NOT NULL DEFAULT now(),
updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chores_couple_idx ON chores (couple_id, is_active);
-- Quem faz o quê em cada dia (alimenta o quadro semanal interativo)
CREATE TABLE chore_assignments (
id       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
chore_id    uuid       NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
assigned_to uuid         REFERENCES users(id) ON DELETE SET NULL,
for_date    date       NOT NULL,
method      assignment_method NOT NULL DEFAULT 'manual', -- divisão aleatória ou
-- manual
status    assignment_status NOT NULL DEFAULT 'proposed',
accepted_at timestamptz,
completed_at timestamptz,
created_at timestamptz      NOT NULL DEFAULT now(),
UNIQUE (chore_id, for_date)
);
CREATE INDEX chore_assignments_user_date_idx ON chore_assignments (assigned_to,
for_date);
-- Sugestões de recompensa (catálogo global)
CREATE TABLE reward_suggestions (
id     integer   GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
title  varchar(150) NOT NULL UNIQUE,
min_level smallint NOT NULL DEFAULT 1 CHECK (min_level BETWEEN 1 AND 5)
);
-- ---------------------------------------------------------------------
-- 8. LISTA DE COMPRAS (item 9)
-- ---------------------------------------------------------------------
CREATE TABLE shopping_lists (
id          uuid              PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id uuid                     NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
created_by uuid                     REFERENCES users(id) ON DELETE SET NULL,
name            varchar(100)           NOT NULL,
kind          shopping_list_kind NOT NULL DEFAULT 'general', -- 'month_end' = lista de fim
-- de mês
period_month date,                                            -- 1º dia do mês, quando kind = 'month_end'
closed_at timestamptz,
created_at timestamptz                  NOT NULL DEFAULT now()
);
CREATE INDEX shopping_lists_couple_idx ON shopping_lists (couple_id, kind);
CREATE TABLE shopping_items (
id        uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
list_id    uuid          NOT NULL REFERENCES shopping_lists(id) ON DELETE
CASCADE,
added_by       uuid         REFERENCES users(id) ON DELETE SET NULL,
name        varchar(150)      NOT NULL,
price      numeric(12,2)     CHECK (price IS NULL OR price >= 0),
urgency           urgency_level    NOT NULL DEFAULT 'medium',
quantity         numeric(10,2)    NOT NULL DEFAULT 1 CHECK (quantity > 0),
description       text,
due_date           date,
status          shopping_item_status NOT NULL DEFAULT 'pending',
reported_missing_by uuid            REFERENCES users(id) ON DELETE SET NULL, --
-- "informar falta de algo"
reported_missing_at timestamptz,
bought_at          timestamptz,
created_at         timestamptz     NOT NULL DEFAULT now(),
updated_at          timestamptz     NOT NULL DEFAULT now()
);
CREATE INDEX shopping_items_list_idx ON shopping_items (list_id, status);
-- ---------------------------------------------------------------------
-- 9. CONQUISTAS (item 13)
-- ---------------------------------------------------------------------
CREATE TABLE achievements (
id         integer        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
code          varchar(60) NOT NULL UNIQUE,
name           varchar(100) NOT NULL,
description text            NOT NULL,
icon         varchar(50),
points        integer       NOT NULL DEFAULT 0
);
CREATE TABLE couple_achievements (
couple_id   uuid     NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
achievement_id integer NOT NULL REFERENCES achievements(id) ON DELETE
CASCADE,
unlocked_at timestamptz NOT NULL DEFAULT now(),
PRIMARY KEY (couple_id, achievement_id)
);
-- ---------------------------------------------------------------------
-- 10. FOTOS / VÍDEOS (item 14)
-- ---------------------------------------------------------------------
CREATE TABLE gallery_albums (
id         uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id uuid              NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
created_by uuid               REFERENCES users(id) ON DELETE SET NULL,
name          varchar(120) NOT NULL,
created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE gallery_files (
id      uuid      PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id uuid        NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
album_id uuid            REFERENCES gallery_albums(id) ON DELETE SET NULL,
uploaded_by uuid           REFERENCES users(id) ON DELETE SET NULL,
kind     gallery_file_kind NOT NULL,
storage_key text          NOT NULL UNIQUE,          -- caminho no storage (S3, etc.)
mime_type varchar(100)       NOT NULL,
size_bytes bigint         CHECK (size_bytes IS NULL OR size_bytes >= 0),
caption   text,
taken_at timestamptz,
created_at timestamptz      NOT NULL DEFAULT now()
);
CREATE INDEX gallery_files_couple_idx ON gallery_files (couple_id, taken_at DESC);
-- ---------------------------------------------------------------------
-- 11. HORÁRIO DE FOCO (item 15)
-- ---------------------------------------------------------------------
CREATE TABLE focus_sessions (
id             uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
user_id           uuid         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
label           varchar(100),
planned_minutes smallint NOT NULL CHECK (planned_minutes BETWEEN 1 AND
720),
lock_screen          boolean         NOT NULL DEFAULT false,
status           focus_status NOT NULL DEFAULT 'running',
started_at         timestamptz NOT NULL DEFAULT now(),
ended_at            timestamptz
);
CREATE INDEX focus_sessions_user_idx ON focus_sessions (user_id, started_at DESC);
-- ---------------------------------------------------------------------
-- 12. METAS DE CASAL (item 16)
-- ---------------------------------------------------------------------
CREATE TABLE couple_goals (
id          uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id uuid               NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
created_by uuid               REFERENCES users(id) ON DELETE SET NULL,
title       varchar(150) NOT NULL,
description text,
target_date date,
status         goal_status NOT NULL DEFAULT 'active',
completed_at timestamptz,
created_at timestamptz NOT NULL DEFAULT now(),
updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX couple_goals_couple_idx ON couple_goals (couple_id, status);
CREATE TABLE couple_goal_steps (
id     uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
goal_id uuid   NOT NULL REFERENCES couple_goals(id) ON DELETE CASCADE,
title varchar(150) NOT NULL,
position smallint NOT NULL DEFAULT 0,
is_done boolean     NOT NULL DEFAULT false,
done_at timestamptz
);
CREATE INDEX couple_goal_steps_goal_idx ON couple_goal_steps (goal_id, position);
-- ---------------------------------------------------------------------
-- 13. LISTA DE DESEJOS (item 17)
-- ---------------------------------------------------------------------
CREATE TABLE wishlist_items (
id             uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id          uuid          NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
owner_id            uuid          REFERENCES users(id) ON DELETE SET NULL, -- nulo =
-- desejo do casal
name              varchar(150) NOT NULL,
url            text,
estimated_price numeric(12,2) CHECK (estimated_price IS NULL OR estimated_price >=
0),
priority        urgency_level NOT NULL DEFAULT 'medium',
status           wish_status NOT NULL DEFAULT 'wanted',
purchased_at timestamptz,
created_at          timestamptz NOT NULL DEFAULT now(),
updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wishlist_couple_idx ON wishlist_items (couple_id, status);
-- ---------------------------------------------------------------------
-- 14. HUMOR (item 12)
-- ---------------------------------------------------------------------
CREATE TABLE mood_logs (
id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
user_id               uuid         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
mood                  smallint NOT NULL CHECK (mood BETWEEN 1 AND 5),
emotions                text[]     NOT NULL DEFAULT '{}',
note                 text,
prompted                 boolean NOT NULL DEFAULT false,               -- true = respondeu a um
-- check-in do app
shared_with_partner boolean NOT NULL DEFAULT true,
logged_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mood_logs_user_idx ON mood_logs (user_id, logged_at DESC);
-- ---------------------------------------------------------------------
-- 14b. HORAS DE SONO (item 11) — um registro por pessoa por dia
-- sleep_date = dia em que a pessoa acordou (a noite que terminou nele).
-- Dado de saúde: mesmo cuidado de consentimento/compartilhamento da LGPD.
-- ---------------------------------------------------------------------
CREATE TABLE sleep_logs (
id          uuid       PRIMARY KEY DEFAULT gen_random_uuid(),
user_id        uuid      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
sleep_date       date     NOT NULL,
hours_slept      numeric(4,2) NOT NULL CHECK (hours_slept BETWEEN 0 AND 24),
bedtime        time,                     -- horário em que deitou (opcional)
wake_time        time,                     -- horário em que acordou (opcional)
quality      smallint CHECK (quality IS NULL OR quality BETWEEN 1 AND 5),
notes         text,
shared_with_partner boolean    NOT NULL DEFAULT false,
created_at      timestamptz NOT NULL DEFAULT now(),
updated_at       timestamptz NOT NULL DEFAULT now(),
UNIQUE (user_id, sleep_date)
);
CREATE INDEX sleep_logs_user_idx ON sleep_logs (user_id, sleep_date DESC);
-- ---------------------------------------------------------------------
-- 15. "FLO 2.0" (item 18) — acompanhamento de ciclo menstrual
-- Rastreador de ciclo menstrual. São dados de saúde (sensíveis pela LGPD,
-- art. 5º, II e art. 11): exigem consentimento específico e destacado,
-- o compartilhamento com o parceiro é opt-in (shared_with_partner) e o
-- ideal é criptografar em repouso e permitir exclusão total pelo titular.
-- ---------------------------------------------------------------------
CREATE TABLE cycle_periods (
id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
user_id uuid              NOT NULL REFERENCES users(id) ON DELETE CASCADE,
start_date date            NOT NULL,
end_date date,
created_at timestamptz NOT NULL DEFAULT now(),
UNIQUE (user_id, start_date),
CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE TABLE cycle_logs (
id          uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
user_id         uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
log_date         date       NOT NULL,
flow         flow_intensity NOT NULL DEFAULT 'none',
symptoms           text[]    NOT NULL DEFAULT '{}',
notes          text,
shared_with_partner boolean      NOT NULL DEFAULT false,
created_at        timestamptz NOT NULL DEFAULT now(),
updated_at         timestamptz NOT NULL DEFAULT now(),
UNIQUE (user_id, log_date)
);
-- ---------------------------------------------------------------------
-- 16. ANOTAÇÕES (item 19)
-- ---------------------------------------------------------------------
CREATE TABLE notes (
id         uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
couple_id uuid              NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
author_id uuid              REFERENCES users(id) ON DELETE SET NULL,
title     varchar(150),
content text              NOT NULL,
is_shared boolean              NOT NULL DEFAULT true,
is_pinned boolean              NOT NULL DEFAULT false,
remind_at timestamptz,
created_at timestamptz NOT NULL DEFAULT now(),
updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notes_couple_idx ON notes (couple_id, is_pinned DESC, updated_at
DESC);
-- ---------------------------------------------------------------------
-- 17. VIEWS (rankings, retrospectivas, infográficos, quadro semanal)
-- ---------------------------------------------------------------------
-- Ranking por categoria (livro/quadrinho/filme...), por clube e geral
CREATE VIEW v_media_ranking AS
SELECT
e.couple_id,
e.id                AS entry_id,
e.category,
e.club,
e.title,
round(avg(r.rating), 2)   AS avg_rating,
count(r.user_id)        AS ratings_count,
rank() OVER (PARTITION BY e.couple_id, e.category ORDER BY avg(r.rating) DESC) AS
rank_in_category,
rank() OVER (PARTITION BY e.couple_id, e.club ORDER BY avg(r.rating) DESC) AS
rank_in_club,
rank() OVER (PARTITION BY e.couple_id               ORDER BY avg(r.rating) DESC) AS
rank_overall
FROM media_entries e
JOIN media_ratings r ON r.entry_id = e.id
GROUP BY e.id;
-- Retrospectiva do ano: filtre por couple_id e year (e category/club, se quiser)
CREATE VIEW v_yearly_retrospective AS
SELECT
e.couple_id,
EXTRACT(YEAR FROM e.consumed_on)::int AS year,
e.club,
e.category,
count(*)                    AS total_completed,
round(avg(x.avg_rating), 2)     AS avg_rating,
max(x.avg_rating)             AS best_rating
FROM media_entries e
LEFT JOIN (
SELECT entry_id, avg(rating) AS avg_rating
FROM media_ratings
GROUP BY entry_id
) x ON x.entry_id = e.id
WHERE e.status = 'completed' AND e.consumed_on IS NOT NULL
GROUP BY 1, 2, 3, 4;
-- Fluxo de caixa mensal
CREATE VIEW v_monthly_cashflow AS
SELECT
couple_id,
date_trunc('month', occurred_on)::date AS month,
coalesce(sum(amount) FILTER (WHERE kind = 'income'), 0) AS income_total,
coalesce(sum(amount) FILTER (WHERE kind = 'expense'), 0) AS expense_total,
coalesce(sum(amount) FILTER (WHERE kind = 'income'), 0)
- coalesce(sum(amount) FILTER (WHERE kind = 'expense'), 0) AS balance
FROM transactions
GROUP BY 1, 2;
-- Gastos por categoria (gráficos)
CREATE VIEW v_expenses_by_category AS
SELECT
couple_id,
date_trunc('month', occurred_on)::date AS month,
category,
sum(amount) AS total
FROM transactions
WHERE kind = 'expense'
GROUP BY 1, 2, 3;
-- Saldo da reserva de emergência
CREATE VIEW v_emergency_fund_balance AS
SELECT
couple_id,
coalesce(sum(CASE type WHEN 'deposit' THEN amount ELSE -amount END), 0) AS
balance
FROM emergency_fund_movements
GROUP BY couple_id;
-- Quadro semanal de tarefas da casa
CREATE VIEW v_weekly_chore_board AS
SELECT
c.couple_id,
a.for_date,
c.id     AS chore_id,
c.name      AS chore_name,
c.level,
c.time_of_day,
c.reward_description,
a.id      AS assignment_id,
a.assigned_to,
u.name      AS assigned_to_name,
a.status
FROM chore_assignments a
JOIN chores c ON c.id = a.chore_id
LEFT JOIN users u ON u.id = a.assigned_to;
-- Média de sono por semana (gráficos)
CREATE VIEW v_sleep_weekly AS
SELECT
user_id,
date_trunc('week', sleep_date)::date AS week_start,
round(avg(hours_slept), 2)       AS avg_hours,
count(*)                  AS days_logged
FROM sleep_logs
GROUP BY 1, 2;
-- ---------------------------------------------------------------------
-- 18. TRIGGERS DE updated_at (em toda tabela que tem a coluna)
-- ---------------------------------------------------------------------
DO $$
DECLARE
t record;
BEGIN
FOR t IN
SELECT c.table_name
FROM information_schema.columns c
JOIN information_schema.tables tb
ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
WHERE c.table_schema = 'public'
AND c.column_name = 'updated_at'
AND tb.table_type = 'BASE TABLE'
LOOP
EXECUTE format(
'CREATE TRIGGER trg_%1$s_updated_at BEFORE UPDATE ON %1$I
FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t.table_name);
END LOOP;
END $$;
-- ---------------------------------------------------------------------
-- 19. DADOS INICIAIS (catálogos globais)
-- ---------------------------------------------------------------------
INSERT INTO reward_suggestions (title, min_level) VALUES
('Escolher o filme da noite',                   1),
('Escolher o jantar',                       1),
('Sobremesa à escolha',                          2),
('Café da manhã na cama',                          3),
('Massagem de 15 minutos',                          3),
('Dia sem lavar louça',                       4),
('Escolher o programa do fim de semana', 4),
('Jantar fora (por conta do outro)',              5);
INSERT INTO achievements (code, name, description, icon, points) VALUES
('couple_connected', 'Conectados',         'Vocês vincularam as contas no app.',
'link', 10),
('first_book',    'Primeira leitura', 'Concluíram o primeiro livro ou quadrinho juntos.',
'book', 20),
('first_movie',    'Sessão de estreia', 'Registraram o primeiro filme assistido.',        'film',
20),
('first_game',      'Player 2 entrou', 'Registraram o primeiro jogo zerado.',
'gamepad', 20),
('bills_on_time', 'Contas em dia', 'Pagaram todas as contas do mês dentro do prazo.',
'wallet', 30),
('chore_streak_7', 'Semana em dia', 'Concluíram todas as tarefas da casa por 7 dias
seguidos.', 'home', 30),
('first_goal',   'Metas em dupla', 'Concluíram a primeira meta de casal.',
'target', 25);
