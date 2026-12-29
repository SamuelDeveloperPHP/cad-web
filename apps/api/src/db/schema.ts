import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  customType,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

/** Coluna bytea lida como Buffer (arquivos de imagem do desenho). */
const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => 'bytea',
  fromDriver: (value) => Buffer.from(value),
});

/** Empresas (tenants) do SaaS: a unidade de isolamento multiempresa. */
export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Usuarios, sempre vinculados a uma empresa pelo tenant_id. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    // Papel na empresa: admin | member | guest (ver modules/rbac/permissions.ts).
    role: text('role').notNull().default('admin'),
    // Tokens de acesso emitidos antes deste instante deixam de valer (redefinicao de senha).
    sessionsValidFrom: timestamp('sessions_valid_from', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // E-mail unico globalmente simplifica o login nesta primeira fatia.
    uniqueIndex('users_email_unique').on(table.email),
    // Acelera as consultas filtradas por empresa.
    index('users_tenant_idx').on(table.tenantId),
  ],
);

/** Projetos pertencem a uma empresa e agrupam desenhos. */
export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // Quem alem dos membros explicitos enxerga o projeto: tenant (todos os usuarios da
    // empresa, exceto convidados, com o papel default_role) ou restricted (so os membros).
    access: text('access').notNull().default('tenant'),
    // Papel implicito dos usuarios da empresa quando access = tenant.
    defaultRole: text('default_role').notNull().default('editor'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [index('projects_tenant_idx').on(table.tenantId)],
);

/** Membros de um projeto com papel proprio (viewer | editor | maintainer | owner). */
export const projectMembers = pgTable(
  'project_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('project_members_project_user_unique').on(table.projectId, table.userId),
    index('project_members_user_idx').on(table.userId),
    index('project_members_tenant_idx').on(table.tenantId),
  ],
);

/** Disciplinas de um projeto: um nome e as camadas (com `*`) que so os seus responsaveis alteram. */
export const projectDisciplines = pgTable(
  'project_disciplines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    layers: jsonb('layers').$type<string[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('project_disciplines_project_idx').on(table.projectId),
    index('project_disciplines_tenant_idx').on(table.tenantId),
  ],
);

/** Quem pode alterar as camadas de cada disciplina. */
export const disciplineUsers = pgTable(
  'discipline_users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    disciplineId: uuid('discipline_id')
      .notNull()
      .references(() => projectDisciplines.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [
    uniqueIndex('discipline_users_unique').on(table.disciplineId, table.userId),
    index('discipline_users_user_idx').on(table.userId),
  ],
);

/** Desenhos CAD de um projeto; o documento nativo e guardado como JSON opaco. */
export const drawings = pgTable(
  'drawings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    document: jsonb('document').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('drawings_tenant_idx').on(table.tenantId),
    index('drawings_project_idx').on(table.projectId),
  ],
);

/**
 * Arquivos binarios de imagem dos desenhos (pixels de imagens raster inseridas ou vindas de DWG/DXF). O documento so
 * guarda o SHA-256; os bytes ficam aqui, uma vez por empresa e hash (o mesmo arquivo em varios desenhos e' um so).
 */
export const assets = pgTable(
  'assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    // SHA-256 do conteudo, em hexadecimal minusculo (64 caracteres).
    hash: text('hash').notNull(),
    // jpeg | png | gif | bmp | webp, conferido pela assinatura do arquivo.
    format: text('format').notNull(),
    byteSize: integer('byte_size').notNull(),
    data: bytea('data').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('assets_tenant_hash_unique').on(table.tenantId, table.hash)],
);

/** Quais arquivos cada desenho usa; so quem acessa o desenho acessa os arquivos dele. */
export const drawingAssets = pgTable(
  'drawing_assets',
  {
    drawingId: uuid('drawing_id')
      .notNull()
      .references(() => drawings.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('drawing_assets_unique').on(table.drawingId, table.assetId),
    index('drawing_assets_asset_idx').on(table.assetId),
  ],
);

/** Branches de um desenho: ponteiros nomeados para o commit de cabeca (head). */
export const branches = pgTable(
  'branches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    drawingId: uuid('drawing_id')
      .notNull()
      .references(() => drawings.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // Aponta para o ultimo commit da branch; nulo enquanto nao houver commits.
    // AnyPgColumn quebra o ciclo de tipos entre branches e commits (FK circular).
    headCommitId: uuid('head_commit_id').references((): AnyPgColumn => commits.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('branches_drawing_name_unique').on(table.drawingId, table.name),
    index('branches_drawing_idx').on(table.drawingId),
    index('branches_tenant_idx').on(table.tenantId),
  ],
);

/** Commits: snapshot JSON imutavel do documento, com autor, mensagem e parent. */
export const commits = pgTable(
  'commits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    drawingId: uuid('drawing_id')
      .notNull()
      .references(() => drawings.id, { onDelete: 'cascade' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    // Commit anterior na cadeia; nulo no primeiro commit. Auto-referencia.
    parentId: uuid('parent_id').references((): AnyPgColumn => commits.id, { onDelete: 'set null' }),
    // Segundo pai, usado em commits de merge (o head da branch de origem).
    mergeParentId: uuid('merge_parent_id').references((): AnyPgColumn => commits.id, {
      onDelete: 'set null',
    }),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    message: text('message').notNull(),
    document: jsonb('document').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('commits_drawing_idx').on(table.drawingId),
    index('commits_branch_idx').on(table.branchId),
    index('commits_tenant_idx').on(table.tenantId),
  ],
);

/** Merge requests: propoem mesclar uma branch de origem em uma de destino. */
export const mergeRequests = pgTable(
  'merge_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    drawingId: uuid('drawing_id')
      .notNull()
      .references(() => drawings.id, { onDelete: 'cascade' }),
    sourceBranchId: uuid('source_branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    targetBranchId: uuid('target_branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    // Estado: open | approved | merged | rejected.
    status: text('status').notNull().default('open'),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    mergeCommitId: uuid('merge_commit_id').references(() => commits.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('merge_requests_drawing_idx').on(table.drawingId),
    index('merge_requests_tenant_idx').on(table.tenantId),
  ],
);

/** Revisoes de um merge request (aprovacao/rejeicao), para auditoria. */
export const mergeRequestReviews = pgTable(
  'merge_request_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    mergeRequestId: uuid('merge_request_id')
      .notNull()
      .references(() => mergeRequests.id, { onDelete: 'cascade' }),
    reviewerId: uuid('reviewer_id').references(() => users.id, { onDelete: 'set null' }),
    // Decisao: approved | rejected.
    decision: text('decision').notNull(),
    comment: text('comment'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('mr_reviews_mr_idx').on(table.mergeRequestId),
    index('mr_reviews_tenant_idx').on(table.tenantId),
  ],
);

/**
 * Bibliotecas de blocos compartilhadas da empresa. O arquivo da biblioteca (JSON
 * `cad-web.block-library`) e guardado como JSON opaco em `data`; so os campos de
 * listagem (nome, disciplina, descricao, quantidade de blocos) sao copiados dele.
 */
export const blockLibraries = pgTable(
  'block_libraries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    discipline: text('discipline').notNull(),
    description: text('description'),
    // tenant: todos os usuarios da empresa (exceto convidados); private: so o criador e os admins.
    visibility: text('visibility').notNull().default('tenant'),
    // Sobe a cada gravacao; o cliente envia o que leu para detectar edicao concorrente.
    revision: integer('revision').notNull().default(1),
    blockCount: integer('block_count').notNull().default(0),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [index('block_libraries_tenant_idx').on(table.tenantId)],
);

/**
 * Templates de documento da empresa (camadas, tipos e espessuras de linha, estilos de cota e unidades por
 * disciplina). O arquivo `cad-web.document-template` e guardado como JSON opaco (o cliente valida o
 * conteudo); nome, disciplina, descricao e contagens sao copiados dele para a listagem.
 */
export const documentTemplates = pgTable(
  'document_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    discipline: text('discipline').notNull(),
    description: text('description'),
    // tenant: todos os usuarios da empresa (exceto convidados); private: so o criador e os admins.
    visibility: text('visibility').notNull().default('tenant'),
    // Sobe a cada gravacao; o cliente envia o que leu para detectar edicao concorrente.
    revision: integer('revision').notNull().default(1),
    layerCount: integer('layer_count').notNull().default(0),
    dimensionStyleCount: integer('dimension_style_count').notNull().default(0),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [index('document_templates_tenant_idx').on(table.tenantId)],
);

/**
 * Trilha de auditoria da empresa (somente insercao: um gatilho no banco recusa UPDATE
 * e DELETE). Os dados de quem agiu e do alvo sao copias (e-mail, nome), sem chaves
 * estrangeiras, para o registro sobreviver a remocao do usuario, projeto ou desenho.
 */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    actorId: uuid('actor_id'),
    actorEmail: text('actor_email'),
    // Ex.: 'project.created'. O catalogo fica em modules/audit/actions.ts.
    action: text('action').notNull(),
    // success | failure (ex.: senha errada no login).
    outcome: text('outcome').notNull().default('success'),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    // Nome do alvo no momento do evento (projeto, desenho, e-mail do usuario...).
    entityLabel: text('entity_label'),
    projectId: uuid('project_id'),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (table) => [
    index('audit_events_tenant_created_idx').on(table.tenantId, table.createdAt),
    index('audit_events_project_created_idx').on(table.tenantId, table.projectId, table.createdAt),
  ],
);

/**
 * Links de uso unico enviados por e-mail: convite para entrar na empresa (`invite`) e
 * redefinicao de senha (`reset`). So o hash SHA-256 do token e guardado; o token em si
 * existe apenas no link do e-mail.
 */
export const userTokens = pgTable(
  'user_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    // invite | reset
    purpose: text('purpose').notNull(),
    email: text('email').notNull(),
    // Reset: usuario dono da senha. Convite: nulo (o usuario ainda nao existe).
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    // Convite: papel na empresa que o convidado recebe.
    role: text('role'),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    // Usado (aceito/concluido) ou revogado: o link nao vale mais.
    usedAt: timestamp('used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('user_tokens_hash_unique').on(table.tokenHash),
    index('user_tokens_tenant_purpose_idx').on(table.tenantId, table.purpose),
    index('user_tokens_email_idx').on(table.email),
  ],
);

/** Tipos inferidos para uso nas camadas de servico e apresentacao. */
export type Tenant = typeof tenants.$inferSelect;
export type User = typeof users.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type ProjectMember = typeof projectMembers.$inferSelect;
export type Drawing = typeof drawings.$inferSelect;
export type Branch = typeof branches.$inferSelect;
export type Commit = typeof commits.$inferSelect;
export type MergeRequest = typeof mergeRequests.$inferSelect;
export type UserToken = typeof userTokens.$inferSelect;
export type AuditEventRow = typeof auditEvents.$inferSelect;
export type BlockLibraryRow = typeof blockLibraries.$inferSelect;
export type DocumentTemplateRow = typeof documentTemplates.$inferSelect;
export type MergeRequestReview = typeof mergeRequestReviews.$inferSelect;

/** Erros capturados, agrupados por impressao digital (ver modules/observability). Nao pertencem a uma empresa. */
export const errorEvents = pgTable(
  'error_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fingerprint: text('fingerprint').notNull(),
    // api | web
    source: text('source').notNull(),
    name: text('name').notNull(),
    message: text('message').notNull(),
    stack: text('stack').notNull().default(''),
    context: jsonb('context').$type<Record<string, unknown>>().notNull(),
    count: integer('count').notNull().default(1),
    firstSeen: timestamp('first_seen', { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp('last_seen', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('error_events_fingerprint_unique').on(table.fingerprint), index('error_events_last_seen_idx').on(table.lastSeen)],
);

/** Registro de cada execucao do backup, gravado pelo script deploy/backup/backup.sh. */
export const backupRuns = pgTable(
  'backup_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull().defaultNow(),
    // success | failed
    status: text('status').notNull(),
    file: text('file'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    durationSeconds: integer('duration_seconds'),
    // A copia foi restaurada num banco temporario e conferida.
    verified: boolean('verified').notNull().default(false),
    message: text('message'),
  },
  (table) => [index('backup_runs_finished_idx').on(table.finishedAt)],
);
