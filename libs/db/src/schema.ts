import { bigserial, char, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Debe coincidir con migrations/0001_guardian_base.sql. */
export const auditEvents = pgTable(
  'audit_events',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    id: uuid('id').notNull().unique(),
    ts: text('ts').notNull(),
    type: text('type').notNull(),
    taskId: text('task_id').notNull(),
    data: jsonb('data').notNull(),
    prevHash: char('prev_hash', { length: 64 }).notNull(),
    hash: char('hash', { length: 64 }).notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('audit_events_task_idx').on(t.taskId), index('audit_events_type_idx').on(t.type)],
);

export const proposals = pgTable('proposals', {
  taskId: text('task_id').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  task: text('task').notNull(),
  proposal: jsonb('proposal').notNull(),
  proposalHash: char('proposal_hash', { length: 64 }).notNull(),
  approvalLevel: text('approval_level').notNull(),
  uncoveredFiles: jsonb('uncovered_files').notNull().default([]),
  controls: jsonb('controls').notNull().default([]),
  status: text('status').notNull(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  applied: jsonb('applied'),
  rolledBackAt: timestamp('rolled_back_at', { withTimezone: true }),
});
