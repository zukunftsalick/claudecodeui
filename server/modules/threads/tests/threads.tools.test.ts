import assert from 'node:assert/strict';
import test from 'node:test';

import { sessionRuntimeExtrasService } from '@/modules/providers/index.js';
import type { AgentThreadRow } from '@/modules/database/index.js';
import { createThreadsService } from '@/modules/threads/threads.service.js';
import { buildThreadsToolServer, COORDINATOR_INSTRUCTIONS, THREAD_INSTRUCTIONS } from '@/modules/threads/threads.tools.js';

const noopService = createThreadsService({
  runTurn: async () => ({ started: true, error: null }),
  isProcessing: () => false,
  hasBackgroundWork: () => false,
  getRunEvents: () => [],
  getPendingApprovals: () => [],
  listRunningSessionIds: () => [],
  createSession: () => ({ sessionId: 'new' }),
  getSessionFolder: () => null,
  notifyWaiting: () => undefined,
  maxRunningThreads: 3,
});

const context = { sessionId: 's1', userId: 1, projectPath: '/p', runOptions: {} };

test('chats outside a thread get the coordinator tools; allow_folder always needs approval', () => {
  const { server, allowedTools } = buildThreadsToolServer(noopService, context, null);
  assert.equal((server as { name?: string }).name, 'cloudcli');
  assert.deepEqual(allowedTools.sort(), [
    'mcp__cloudcli__close_thread',
    'mcp__cloudcli__list_folders',
    'mcp__cloudcli__list_threads',
    'mcp__cloudcli__message_thread',
    'mcp__cloudcli__read_thread',
    'mcp__cloudcli__start_thread',
  ]);
});

test('threads get the reporting tools instead', () => {
  const row = { session_id: 's1', role: 'thread' } as AgentThreadRow;
  const { allowedTools } = buildThreadsToolServer(noopService, context, row);
  assert.deepEqual(allowedTools.sort(), [
    'mcp__cloudcli__list_folders',
    'mcp__cloudcli__list_threads',
    'mcp__cloudcli__message_coordinator',
    'mcp__cloudcli__message_thread',
    'mcp__cloudcli__set_status',
  ]);
});

test('the extras service merges contributors and skips one that throws', () => {
  const input = { provider: 'claude' as const, sessionId: 's1', userId: 1, cwd: '/p', projectPath: '/p', runOptions: {} };
  const removeA = sessionRuntimeExtrasService.register(() => ({ mcpServers: { a: 1 }, allowedTools: ['x', 'y'], additionalDirectories: ['/one'] }));
  const removeB = sessionRuntimeExtrasService.register(() => ({ mcpServers: { b: 2 }, allowedTools: ['y'], additionalDirectories: ['/one', '/two'], waitForApprovalIndefinitely: true }));
  const removeC = sessionRuntimeExtrasService.register(() => {
    throw new Error('boom');
  });
  const removeD = sessionRuntimeExtrasService.register(() => null);
  const originalWarn = console.warn;
  console.warn = () => undefined;
  try {
    const merged = sessionRuntimeExtrasService.collect(input);
    assert.deepEqual(merged.mcpServers, { a: 1, b: 2 });
    assert.deepEqual(merged.allowedTools, ['x', 'y']);
    assert.deepEqual(merged.additionalDirectories, ['/one', '/two']);
    assert.equal(merged.waitForApprovalIndefinitely, true);
  } finally {
    console.warn = originalWarn;
    removeA();
    removeB();
    removeC();
    removeD();
  }
  assert.deepEqual(sessionRuntimeExtrasService.collect(input), { mcpServers: {}, allowedTools: [], additionalDirectories: [], waitForApprovalIndefinitely: false });
});

const instructionsOf = (server: unknown): string | undefined =>
  (server as { instance?: { server?: { _instructions?: string } } }).instance?.server?._instructions;

test('project chats are told to act as the orchestrator', () => {
  const { server } = buildThreadsToolServer(noopService, context, null);
  assert.equal(instructionsOf(server), COORDINATOR_INSTRUCTIONS);
  assert.match(COORDINATOR_INSTRUCTIONS, /orchestrator/);
  assert.match(COORDINATOR_INSTRUCTIONS, /never block or interrupt/);
  assert.match(COORDINATOR_INSTRUCTIONS, /start_thread/);
  assert.match(COORDINATOR_INSTRUCTIONS, /end your turn/);
  assert.match(COORDINATOR_INSTRUCTIONS, /own worktree and branch/);
  assert.match(COORDINATOR_INSTRUCTIONS, /Do not poll/);
  assert.match(COORDINATOR_INSTRUCTIONS, /message_thread instead of starting the task again/);
  assert.doesNotMatch(COORDINATOR_INSTRUCTIONS, /Pedro/);
});

test('threads do their task themselves and are not told to orchestrate', () => {
  const row = { session_id: 's1', role: 'thread' } as AgentThreadRow;
  const { server } = buildThreadsToolServer(noopService, context, row);
  assert.equal(instructionsOf(server), THREAD_INSTRUCTIONS);
  assert.match(THREAD_INSTRUCTIONS, /Do your task yourself/);
  assert.doesNotMatch(THREAD_INSTRUCTIONS, /start_thread/);
  assert.doesNotMatch(THREAD_INSTRUCTIONS, /You are the orchestrator|acts as the orchestrator/);
});
