import { randomUUID } from 'node:crypto';
import type { AgentInfo, AgentMessage, AgentState, SwarmState } from '../shared/session.js';
import { getConfig } from './config.js';
import { logInfo, logWarn } from './logger.js';
import { inheritWorkspace, releasePrimeWorkspace } from './workspace.js';
import { temporaryAgentSlots } from './scheduled/tasks.js';

export const PRIME_ID = 'prime';

const MAX_QUEUE = 200;
export const MAX_MESSAGE_CHARS = 4000;
export const WORKER_SLEEP_RETENTION_MS = 60 * 60_000;
const MAX_INBOX_OFFER_CHARS = 32_000;
export const MAX_BATCH_MESSAGES = 16;
const MAX_TASK_CHARS = 4000;
const MAX_CONTEXT_CHARS = 4000;
const MAX_LABEL_CHARS = 60;

export const TRANSFER_TTL_MS = 10 * 60_000;

export const DETACHED_SILENCE_MS = 5 * 60_000;

export const WORKER_CONTEXT_CEILING_TOKENS = 400_000;


export class AgentError extends Error {}

const APP_FAULT =
  'This is a fault inside the app, not something you did. Do not retry this agents call. Continue the task ' +
  'yourself in this chat, and mention the fault in your next report.';

export class IdentityLostError extends AgentError {
  constructor() {
    super(
      'WORKSTREAM_SETUP_REQUIRED: this call did not say which workstream it belongs to. Call the workstream tool ' +
        'with action="continue" and your workstream name, then repeat this call with the workstream_id it returns.'
    );
  }
}

export function isOver(state: AgentState): boolean {
  return state === 'finished' || state === 'failed';
}

export function occupiesSlot(state: AgentState): boolean {
  return state === 'invited' || state === 'active' || state === 'detached' || state === 'waking';
}

function ceilingCrossed(info: AgentInfo): boolean {
  return info.contextTokens >= WORKER_CONTEXT_CEILING_TOKENS;
}

function hasStopped(state: AgentState): boolean {
  return isOver(state) || state === 'sleeping';
}

interface Agent {
  info: AgentInfo;
  queue: AgentMessage[];
}

interface PrimeTransfer {
  from: string;
  at: number;
  frozen: boolean;
}

interface Run {
  runId: string;
  primeWorkstreamId: string;
  primeConversationId: string;
  startedAt: number;
  agents: Map<string, Agent>;
  transfer: PrimeTransfer | null;
  primeGoneAt: number | null;
}

const runs = new Map<string, Run>();

let run: Run | null = null;

function setRun(next: Run | null): void {
  if (run && run !== next && runs.get(run.primeWorkstreamId) === run) runs.delete(run.primeWorkstreamId);
  if (next) runs.set(next.primeWorkstreamId, next);
  run = next;
}

function inRun<T>(scope: Run | null, body: () => T): T {
  const outer = run;
  run = scope;
  try {
    return body();
  } finally {
    run = outer && runs.get(outer.primeWorkstreamId) === outer ? outer : null;
  }
}

function runForWorkstream(workstreamId: string | null | undefined): Run | null {
  if (!workstreamId) return null;
  const owned = runs.get(workstreamId);
  if (owned) return owned;
  for (const candidate of runs.values()) {
    for (const agent of candidate.agents.values()) {
      if (agent.info.workstreamId === workstreamId) return candidate;
    }
  }
  return null;
}

function runForConversation(conversationId: string | null | undefined): Run | null {
  if (!conversationId) return null;
  for (const candidate of runs.values()) {
    if (candidate.primeConversationId === conversationId) return candidate;
    for (const agent of candidate.agents.values()) {
      if (agent.info.conversationId === conversationId) return candidate;
    }
  }
  return null;
}

function runById(runId: string | null | undefined): Run | null {
  if (!runId) return null;
  for (const candidate of runs.values()) if (candidate.runId === runId) return candidate;
  return null;
}

function runForAgentId(id: string, runId?: string | null): Run | null {
  if (runId) {
    const owner = runById(runId);
    return owner?.agents.has(id) ? owner : null;
  }
  let found: Run | null = null;
  for (const candidate of runs.values()) {
    if (!candidate.agents.has(id)) continue;
    if (found) {
      logWarn(`multi-agent: ${id} names a worker in more than one run and no run id was given`);
      return null;
    }
    found = candidate;
  }
  return found;
}

interface DormantRun {
  primeWorkstreamId: string;
  primeConversationId: string;
  startedAt: number;
  parkedAt: number;
  agents: Map<string, Agent>;
  transfer: PrimeTransfer | null;
}

const dormantRuns = new Map<string, DormantRun>();

let livenessFloor = 0;

let spawnRequest: ((workers: WorkerSpawn[]) => void) | null = null;
const listeners = new Set<() => void>();
const endListeners = new Set<(reason: string, retired: RetiredChat[], runId: string) => void>();
let persist: (() => void) | null = null;
let persistNow: ((snapshot: SwarmSnapshot | null) => Promise<void>) | null = null;
let criticalMutationRevision = 0;
let persistedCriticalRevision = 0;
let criticalPersistFlight: Promise<boolean> | null = null;
let retiredPersist: (() => void) | null = null;
let retiredPersistNow: ((snapshot: RetiredWorkersSnapshot) => Promise<void>) | null = null;
const RETIRED_WORKER_TTL_MS = 30 * 60_000;
const retiredWorkers = new Map<string, RetiredChat>();
const unpublishedAgents = new WeakSet<Agent>();
let unpublishedRun: Run | null = null;
interface SpawnStageState {
  run: Run;
  created: Agent[];
  becamePrime: boolean;
  resumedDormant: DormantRun | null;
  createdFreshRun: boolean;
  settled: boolean;
}
let activeSpawnStage: SpawnStageState | null = null;
const unpublishedMessages = new WeakSet<AgentMessage>();
interface FinishStageState {
  run: Run;
  agent: Agent;
  info: AgentInfo;
  report: AgentMessage;
  acknowledgedMessageIds: string[];
  settled: boolean;
}
const activeFinishStages = new Map<Agent, FinishStageState>();

export function onSwarmChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

type SwarmMutationDurability = 'critical' | 'telemetry';

function changed(durability: SwarmMutationDurability = 'critical'): void {
  if (durability === 'critical') criticalMutationRevision += 1;
  persist?.();
  for (const listener of listeners) listener();
}

export function onSwarmPersist(handler: (() => void) | null): void {
  persist = handler;
}

export function onSwarmPersistNow(handler: ((snapshot: SwarmSnapshot | null) => Promise<void>) | null): void {
  persistNow = handler;
}

export async function persistCriticalSwarmNow(): Promise<boolean> {
  if (!persistNow) return false;
  if (persistedCriticalRevision >= criticalMutationRevision) return true;
  if (!criticalPersistFlight) {
    criticalPersistFlight = (async () => {
      while (persistedCriticalRevision < criticalMutationRevision) {
        const handler = persistNow;
        if (!handler) return false;
        const targetRevision = criticalMutationRevision;
        const snapshot = snapshotSwarmIncludingUnpublished();
        await handler(snapshot);
        persistedCriticalRevision = Math.max(persistedCriticalRevision, targetRevision);
      }
      return true;
    })().finally(() => {
      criticalPersistFlight = null;
    });
  }
  return criticalPersistFlight;
}

export function onRetiredWorkersPersist(handler: (() => void) | null): void {
  retiredPersist = handler;
}

export function onRetiredWorkersPersistNow(
  handler: ((snapshot: RetiredWorkersSnapshot) => Promise<void>) | null
): void {
  retiredPersistNow = handler;
}

export async function persistRetiredWorkersNow(): Promise<boolean> {
  const handler = retiredPersistNow;
  if (!handler) return false;
  await handler(snapshotRetiredWorkers());
  return true;
}

export async function persistAgentAuthorityNow(): Promise<boolean> {
  if (!(await persistRetiredWorkersNow())) return false;
  return persistCriticalSwarmNow();
}

export function onSwarmEnd(
  listener: (reason: string, retired: RetiredChat[], runId: string) => void
): () => void {
  endListeners.add(listener);
  return () => endListeners.delete(listener);
}

export interface RetiredChat {
  id: string;
  workstreamId: string;
  conversationId: string | null;
  reason: string;
  retiredAt: number;
}

export interface WorkerSpawn {
  id: string;
  task: string;
  workstreamId: string;
  runId: string;
}

export function pendingWorkerSpawns(): WorkerSpawn[] {
  return [...runs.values()].flatMap((owner) =>
    [...owner.agents.values()]
      .filter(
        (agent) =>
          agent.info.role === 'worker' && agent.info.state === 'invited' && !unpublishedAgents.has(agent)
      )
      .map((agent) => ({
        id: agent.info.id,
        task: agent.info.task,
        workstreamId: agent.info.workstreamId,
        runId: owner.runId
      }))
  );
}

export function onSpawnRequest(handler: (workers: WorkerSpawn[]) => void): () => void {
  spawnRequest = handler;
  const owed = pendingWorkerSpawns();
  if (owed.length > 0) {
    handler(owed);
    logInfo(`multi-agent: ${owed.length} worker chat(s) still owed a tab`);
  }
  return () => {
    if (spawnRequest === handler) spawnRequest = null;
  };
}

export interface Caller {
  workstreamId?: string | null;
  conversationId?: string | null;
}

function requireEnabled(): void {
  if (!getConfig().multiAgent.enabled) {
    throw new AgentError(
      'Sub-agents are switched off in this app, so no workers can be created or messaged. Do the work yourself in ' +
        'this chat and do not call agents again.'
    );
  }
}

function agentForConversationId(conversationId: string): Agent | null {
  if (!run) return null;
  if (conversationId === run.primeConversationId) return run.agents.get(PRIME_ID) ?? null;
  for (const agent of run.agents.values()) {
    if (agent.info.conversationId === conversationId && !isOver(agent.info.state)) return agent;
  }
  return null;
}

function agentForWorkstreamId(workstreamId: string): Agent | null {
  if (!run) return null;
  for (const agent of run.agents.values()) {
    if (
      agent.info.workstreamId === workstreamId &&
      !isOver(agent.info.state)
    )
      return agent;
  }
  return null;
}

function dormantRunForPrime(conversationId: string | null | undefined): DormantRun | null {
  if (!conversationId) return null;
  let found: DormantRun | null = null;
  for (const dormant of dormantRuns.values()) {
    if (dormant.primeConversationId !== conversationId) continue;
    if (found) return null;
    found = dormant;
  }
  return found;
}

function dormantRunForPrimeWorkstream(
  workstreamId: string | null | undefined,
): DormantRun | null {
  if (!workstreamId) return null;
  return dormantRuns.get(workstreamId) ?? null;
}

function dormantRunForWorkerConversation(conversationId: string | null | undefined): DormantRun | null {
  if (!conversationId) return null;
  let found: DormantRun | null = null;
  for (const dormant of dormantRuns.values()) {
    const owns = [...dormant.agents.values()].some(
      (agent) => agent.info.role === 'worker' && agent.info.conversationId === conversationId
    );
    if (!owns) continue;
    if (found) return null;
    found = dormant;
  }
  return found;
}

function dormantAgentForConversation(
  conversationId: string | null | undefined
): { owner: DormantRun; agent: Agent } | null {
  if (!conversationId) return null;
  let found: { owner: DormantRun; agent: Agent } | null = null;
  for (const dormant of dormantRuns.values()) {
    if (dormant.primeConversationId === conversationId) {
      const prime = dormant.agents.get(PRIME_ID);
      if (!prime || found) return null;
      found = { owner: dormant, agent: prime };
      continue;
    }
    for (const agent of dormant.agents.values()) {
      if (agent.info.role !== 'worker' || agent.info.conversationId !== conversationId) continue;
      if (found) return null;
      found = { owner: dormant, agent };
    }
  }
  return found;
}

function dormantAgentForWorkstream(
  workstreamId: string | null | undefined,
): { owner: DormantRun; agent: Agent } | null {
  if (!workstreamId) return null;
  let found: { owner: DormantRun; agent: Agent } | null = null;
  for (const dormant of dormantRuns.values()) {
    for (const agent of dormant.agents.values()) {
      if (agent.info.workstreamId !== workstreamId) continue;
      if (found) return null;
      found = { owner: dormant, agent };
    }
  }
  return found;
}

function reactivateDormantRun(dormant: DormantRun): Run | null {
  if (runs.has(dormant.primeWorkstreamId)) return null;
  if (dormantRuns.get(dormant.primeWorkstreamId) !== dormant) return null;
  if (dormant.transfer && !transferExpired(dormant.transfer)) return null;
  if (dormant.transfer && transferExpired(dormant.transfer)) dormant.transfer = null;
  const prime = dormant.agents.get(PRIME_ID);
  if (!prime) return null;
  dormantRuns.delete(dormant.primeWorkstreamId);
  const now = Date.now();
  prime.info.state = 'active';
  prime.info.detachedAt = null;
  prime.info.lastSeenAt = now;
  const revived: Run = {
    runId: randomUUID(),
    primeWorkstreamId: dormant.primeWorkstreamId,
    primeConversationId: dormant.primeConversationId,
    startedAt: dormant.startedAt,
    agents: dormant.agents,
    transfer: dormant.transfer,
    primeGoneAt: null
  };
  setRun(revived);
  logInfo(`multi-agent: reactivated workers owned by workstream ${dormant.primeWorkstreamId} as run ${revived.runId}`);
  changed();
  return revived;
}

export function reactivateDormantRunForConversation(conversationId: string | null | undefined): boolean {
  if (!conversationId) return false;
  const dormant = dormantRunForPrime(conversationId) ?? dormantRunForWorkerConversation(conversationId);
  return dormant ? inRun(null, () => reactivateDormantRun(dormant)) !== null : false;
}

export function swarmStateForCaller(caller: Caller): SwarmState {
  requireEnabled();
  if (!caller.workstreamId) throw new IdentityLostError();

  const active = runForWorkstream(caller.workstreamId);
  if (active && inRun(active, () => agentForWorkstreamId(caller.workstreamId as string))) {
    return stateForAgents(active.agents, true);
  }

  const dormant = dormantRunForPrimeWorkstream(caller.workstreamId);
  if (dormant) return stateForAgents(dormant.agents, false);

  throw new AgentError(
    'This workstream has no coordination run. Ordinary workers should execute their assigned work themselves. ' +
      'Only an explicitly designated orchestrator may commission a run.'
  );
}

export interface CallerSwarmStatus {
  self: AgentInfo;
  state: SwarmState;
  runId: string | null;
  freeWorkerSlots: number;
}

export function statusForCaller(caller: Caller): CallerSwarmStatus {
  requireEnabled();
  if (!caller.workstreamId) throw new IdentityLostError();
  const active = runForWorkstream(caller.workstreamId);
  const member = active ? inRun(active, () => agentForWorkstreamId(caller.workstreamId as string)) : null;
  if (active && member) {
    return {
      self: { ...member.info },
      state: stateForAgents(active.agents, true),
      runId: active.runId,
      freeWorkerSlots: freeWorkerSlots()
    };
  }
  const dormant = dormantRunForPrimeWorkstream(caller.workstreamId);
  const prime = dormant?.agents.get(PRIME_ID);
  if (dormant && prime) {
    return {
      self: { ...prime.info },
      state: stateForAgents(dormant.agents, false),
      runId: null,
      freeWorkerSlots: freeWorkerSlots()
    };
  }
  throw new AgentError(
    'This workstream has no coordination run. Ordinary workers should execute their assigned work themselves. ' +
      'Only an explicitly designated orchestrator may commission a run.'
  );
}

function resolve(caller: Caller): Agent | null {
  if (!run || !caller.workstreamId) return null;
  return agentForWorkstreamId(caller.workstreamId);
}

export function agentForCaller(caller: Caller): string | null {
  if (!getConfig().multiAgent.enabled) return null;
  return inRun(runForWorkstream(caller.workstreamId), () => resolve(caller))?.info.id ?? null;
}

export function agentForFinishCaller(caller: Caller): string | null {
  if (!getConfig().multiAgent.enabled) return null;
  return (
    inRun(runForWorkstream(caller.workstreamId), () => resolve(caller) ?? retiredAgent(caller)) ??
    dormantAgentForWorkstream(caller.workstreamId)?.agent
  )?.info.id ?? null;
}

function requireMember(caller: Caller): Agent {
  requireEnabled();
  if (!caller.workstreamId) throw new IdentityLostError();
  const agent = resolve(caller);
  if (!run || !agent) {
    throw new AgentError(
      'This workstream has no coordination run and no worker to message. ' +
        'Continue your own assignment unless explicitly commissioned to coordinate other workstreams.'
    );
  }
  return agent;
}

export function identify(caller: Caller): AgentInfo {
  requireEnabled();
  if (!caller.workstreamId) throw new IdentityLostError();
  const active = inRun(runForWorkstream(caller.workstreamId), () => resolve(caller));
  if (active) return { ...active.info };
  const dormant = dormantRunForPrimeWorkstream(caller.workstreamId);
  const prime = dormant?.agents.get(PRIME_ID);
  if (prime) return { ...prime.info };
  throw new AgentError(
    'This workstream has no coordination run. Ordinary workers should execute their assigned work themselves. ' +
      'Only an explicitly designated orchestrator may commission a run.'
  );
}

function briefFor(context: string, task: string): string {
  if (!context) return task;
  return `Shared context for every worker in this run:
${context}

Your task:
${task}`;
}

function workerWorkstreamId(runId: string, id: string): string {
  return `swarm-${runId}-${id}`;
}

function makeWorker(
  id: string,
  label: string,
  task: string,
  workstreamId: string,
): Agent {
  return {
    info: {
      id,
      workstreamId,
      role: 'worker',
      label,
      task,
      state: 'invited',
      createdAt: Date.now(),
      activatedAt: null,
      finishedAt: null,
      result: null,
      pending: 0,
      awaitingAck: 0,
      delivered: 0,
      conversationId: null,
      detachedAt: null,
      lastSeenAt: null,
      revivable: false,
      sleptAt: null,
      contextTokens: 0
    },
    queue: []
  };
}

function makePrime(
  workstreamId: string,
  conversationId: string | null,
): Agent {
  return {
    info: {
      id: PRIME_ID,
      workstreamId,
      role: 'prime',
      label: 'Prime',
      task: 'Coordinates the workers',
      state: 'active',
      createdAt: Date.now(),
      activatedAt: Date.now(),
      finishedAt: null,
      result: null,
      pending: 0,
      awaitingAck: 0,
      delivered: 0,
      conversationId,
      detachedAt: null,
      lastSeenAt: Date.now(),
      revivable: false,
      sleptAt: null,
      contextTokens: 0
    },
    queue: []
  };
}

function slotHolders(owner: Run | null): Agent[] {
  if (!owner) return [];
  return [...owner.agents.values()].filter(
    (agent) => agent.info.role === 'worker' && occupiesSlot(agent.info.state) && !unpublishedAgents.has(agent)
  );
}

function workingWorkers(): Agent[] {
  return slotHolders(run);
}

function allWorkingWorkers(): Agent[] {
  return [...runs.values()].flatMap((owner) => slotHolders(owner));
}

let openingTemporaryAgents = 0;

function occupiedWorkerSlots(): number {
  return allWorkingWorkers().length + temporaryAgentSlots() + openingTemporaryAgents;
}

export function freeWorkerSlots(): number {
  return Math.max(0, getConfig().multiAgent.maxWorkers - occupiedWorkerSlots());
}

export async function reserveTemporaryAgentSlot<T>(open: () => Promise<T>): Promise<T> {
  if (!freeWorkerSlots()) throw new AgentError('NO_FREE_SLOT: all configured worker slots are in use.');
  ++openingTemporaryAgents;
  try {
    return await open();
  } finally {
    --openingTemporaryAgents;
  }
}

function slotWaitGuidance(): string {
  const max = getConfig().multiAgent.maxWorkers;
  const own = slotHolders(run).length;
  const others = Math.max(0, occupiedWorkerSlots() - own);
  return (
    `Right now ${own} of the ${max} worker slots are held by your own running workers and ${others} by other ` +
    'workstreams on this app; a slot frees when a worker reports back (usually within minutes). Do not retry ' +
    'this call straight away. Carry on with the work yourself in this chat. After your next completed step, call ' +
    'agents action=status and read freeWorkerSlots: when it is large enough, make this same call again. ' +
    'Nothing is lost by waiting.'
  );
}

function recount(agent: Agent): void {
  const live = agent.queue.filter((message) => message.ackedAt === null && !unpublishedMessages.has(message));
  agent.info.pending = live.length;
  agent.info.awaitingAck = live.filter((message) => message.offeredAt !== null).length;
}

function primeAgent(): Agent {
  const agent = run?.agents.get(PRIME_ID);
  if (!agent) throw new AgentError(APP_FAULT);
  return agent;
}

function endRun(reason: string): void {
  if (!run) return;
  releasePrimeWorkspace(run.primeWorkstreamId);
  const retired: RetiredChat[] = [...run.agents.values()]
    .filter((agent) => agent.info.role === 'worker')
    .map((agent) => ({
      id: agent.info.id,
      workstreamId: agent.info.workstreamId,
      conversationId: agent.info.conversationId,
      reason,
      retiredAt: Date.now()
    }));
  for (const worker of retired)
    retiredWorkers.set(worker.workstreamId, worker);
  retiredPersist?.();
  const endedRunId = run.runId;
  const what = `${endedRunId} (${[...run.agents.keys()].join(', ')})`;
  setRun(null);
  logInfo(`multi-agent: ended run ${what} — ${reason}`);
  for (const listener of endListeners) listener(reason, retired, endedRunId);
}

function parkRun(reason: string): boolean {
  if (!run || workingWorkers().length > 0) return false;
  const current = run;
  releasePrimeWorkspace(current.primeWorkstreamId);
  dormantRuns.set(current.primeWorkstreamId, {
    primeWorkstreamId: current.primeWorkstreamId,
    primeConversationId: current.primeConversationId,
    startedAt: current.startedAt,
    parkedAt: Date.now(),
    agents: current.agents,
    transfer: current.transfer
  });
  setRun(null);
  logInfo(
    `multi-agent: parked run ${current.runId} for workstream ${current.primeWorkstreamId} — ${reason}`
  );
  changed();
  return true;
}

function pruneRetiredWorkers(): void {
  const cutoff = Date.now() - RETIRED_WORKER_TTL_MS;
  let changed = false;
  for (const [workstreamId, worker] of retiredWorkers) {
    if (worker.retiredAt >= cutoff) continue;
    retiredWorkers.delete(workstreamId);
    changed = true;
  }
  if (changed) retiredPersist?.();
}

export function retiredWorkerForConversation(conversationId: string | null | undefined): RetiredChat | null {
  pruneRetiredWorkers();
  if (!conversationId) return null;
  let found: RetiredChat | null = null;
  for (const worker of retiredWorkers.values()) {
    if (worker.conversationId !== conversationId) continue;
    if (found) return null;
    found = worker;
  }
  return found ? { ...found } : null;
}

export function retiredWorkerForWorkstream(
  workstreamId: string | null | undefined,
): RetiredChat | null {
  pruneRetiredWorkers();
  if (!workstreamId) return null;
  const worker = retiredWorkers.get(workstreamId);
  return worker ? { ...worker } : null;
}

export function hasRetiredWorkerLeases(): boolean {
  pruneRetiredWorkers();
  return retiredWorkers.size > 0;
}

export function forgetRetiredWorker(conversationId: string): void {
  for (const [workstreamId, worker] of retiredWorkers) {
    if (worker.conversationId !== conversationId) continue;
    retiredWorkers.delete(workstreamId);
    retiredPersist?.();
    return;
  }
}

export interface SpawnInput {
  workers: ReadonlyArray<{ label?: string; task: string }>;
  context?: string | null;
  caller: Caller;
}

export interface SpawnResult {
  created: AgentInfo[];
  becamePrime: boolean;
  runId: string;
}

export interface StagedSpawn extends SpawnResult {
  commit: () => void;
  rollback: () => void;
}

interface SpawnOptions {
  deferDelivery?: boolean;
  stageTopology?: boolean;
}

function settleSpawnStage(stage: SpawnStageState, accepted: boolean): void {
  if (stage.settled) return;
  stage.settled = true;
  if (activeSpawnStage === stage) activeSpawnStage = null;
  for (const agent of stage.created) unpublishedAgents.delete(agent);
  if (unpublishedRun === stage.run) unpublishedRun = null;
  const current = runs.get(stage.run.primeWorkstreamId) === stage.run ? stage.run : null;

  if (accepted) {
    if (current) changed('telemetry');
    return;
  }

  if (!current) return;
  inRun(current, () => {
    for (const agent of stage.created) {
      if (current.agents.get(agent.info.id) === agent) current.agents.delete(agent.info.id);
    }
    if (stage.createdFreshRun) {
      setRun(null);
    } else if (stage.resumedDormant) {
      releasePrimeWorkspace(current.primeWorkstreamId);
      dormantRuns.set(stage.resumedDormant.primeWorkstreamId, {
        ...stage.resumedDormant,
        primeWorkstreamId: current.primeWorkstreamId,
        agents: current.agents,
        transfer: current.transfer
      });
      setRun(null);
    }
    changed();
  });
}

export function stageSpawn(input: SpawnInput): StagedSpawn {
  const result = spawn(input, { deferDelivery: true, stageTopology: true });
  const stage = activeSpawnStage;
  if (!stage) return { ...result, commit: () => undefined, rollback: () => undefined };
  return {
    ...result,
    commit: () => settleSpawnStage(stage, true),
    rollback: () => settleSpawnStage(stage, false)
  };
}

export function requestWorkerBootstraps(ids: readonly string[], runId: string): number {
  const owner = runById(runId);
  if (!owner || ids.length === 0) return 0;
  const wanted = new Set(ids);
  const owed = [...owner.agents.values()]
    .filter(
      (agent) =>
        agent.info.role === 'worker' &&
        agent.info.state === 'invited' &&
        !unpublishedAgents.has(agent) &&
        wanted.has(agent.info.id)
    )
    .map((agent) => ({
      id: agent.info.id,
      task: agent.info.task,
      workstreamId: agent.info.workstreamId,
      runId: owner.runId
    }));
  if (owed.length === 0) return 0;
  if (spawnRequest) spawnRequest(owed);
  else logWarn('multi-agent: no browser extension is paired, so worker chats cannot be opened automatically');
  return owed.length;
}

export function spawn(input: SpawnInput, options: SpawnOptions = {}): SpawnResult {
  requireEnabled();
  if (activeSpawnStage) {
    throw new AgentError(
      'SPAWN_IN_PROGRESS: your previous spawn is still being saved (this takes seconds). Call agents action=status: ' +
        'if the workers you asked for are listed, they exist and you must not spawn them again. If they are not ' +
        'listed, repeat this spawn once.'
    );
  }
  if (input.workers.length === 0) throw new AgentError(
      'No workers were given. Pass workers=[{label: "short name", task: "what this worker must do"}] with at least one entry.'
    );

  const context = input.context?.trim() ?? '';
  if (context.length > MAX_CONTEXT_CHARS) {
    throw new AgentError(
      `The shared context is ${context.length} characters; the limit is ${MAX_CONTEXT_CHARS}. No workers were created. ` +
        'Put long material in a file in the repository and give its path in the context instead, then spawn again.'
    );
  }

  const planned = input.workers.map((worker, index) => {
    const task = worker.task.trim();
    if (!task)
      throw new AgentError(
        `Worker ${index + 1} has an empty task. No workers were created. Give every worker a task saying what it must do, then spawn again.`
      );
    if (task.length > MAX_TASK_CHARS)
      throw new AgentError(
        `Worker ${index + 1}'s task is ${task.length} characters; the limit is ${MAX_TASK_CHARS}. No workers were created. ` +
          'Move detail shared by all workers into context, or into a repository file named by path, then spawn again.'
      );
    const label = worker.label?.trim() ?? '';
    if (label.length > MAX_LABEL_CHARS) {
      throw new AgentError(
        `Worker ${index + 1}'s label is ${label.length} characters; the limit is ${MAX_LABEL_CHARS}. Use a few words, then spawn again.`
      );
    }
    return { label, task: briefFor(context, task) };
  });

  const workstreamId = input.caller.workstreamId ?? null;
  if (!workstreamId) {
    throw new AgentError(
      'WORKSTREAM_SETUP_REQUIRED: this call did not say which workstream it belongs to, so no workers were created. ' +
        'Call the workstream tool with action="continue" and your workstream name, then repeat this spawn with the ' +
        'workstream_id it returns.'
    );
  }
  const conversationId = input.caller.conversationId ?? null;
  if (!conversationId)
    throw new AgentError(
      'WORKSTREAM_FRONTEND_UNBOUND: the app has not yet connected this chat to its browser page, which happens ' +
        'briefly after a chat is opened or replaced. No workers were created. Carry on with the task yourself for ' +
        'one step, then repeat this spawn.'
    );

  return inRun(runForWorkstream(workstreamId), () =>
    spawnInScope(input, options, planned, workstreamId, conversationId)
  );
}

function spawnInScope(
  input: SpawnInput,
  options: SpawnOptions,
  planned: ReadonlyArray<{ label: string; task: string }>,
  workstreamId: string,
  conversationId: string
): SpawnResult {
  const max = getConfig().multiAgent.maxWorkers;
  if (run) {
    const caller = resolve(input.caller);
    if (caller && caller.info.role === 'worker') {
      throw new AgentError(
        `You are ${caller.info.id}, a worker, and workers cannot create workers. Do the task yourself; if it really ` +
          'needs more hands, call agents action=message to="prime" explaining what should be split off, and keep working.'
      );
    }
  }

  const becamePrime = run === null;
  let resumedDormant: DormantRun | null = null;
  let createdFreshRun = false;
  if (!run) {
    resumedDormant = dormantRunForPrimeWorkstream(workstreamId);
    if (resumedDormant) {
      if (!reactivateDormantRun(resumedDormant)) {
        throw new AgentError(
          'PRIME_TRANSFER_IN_PROGRESS: this chat is being handed over to a fresh chat because it is running out of ' +
            'context. Do not call agents again from here; the continuation chat will pick the workers up.'
        );
      }
    } else {
      setRun({
        runId: randomUUID(),
        primeWorkstreamId: workstreamId,
        primeConversationId: conversationId,
        startedAt: Date.now(),
        agents: new Map([[PRIME_ID, makePrime(workstreamId, conversationId)]]),
        transfer: null,
        primeGoneAt: null
      });
      createdFreshRun = true;
    }
  }
  const activeRun = run as Run | null;
  if (!activeRun) throw new AgentError('The worker history could not acquire an active run.');

  const live = workingWorkers();
  const repeat = matchExistingRequest(planned, live);
  if (repeat) {
    const runId = activeRun.runId;
    if (!options.deferDelivery) requestWorkerBootstraps(repeat.map((agent) => agent.info.id), runId);
    logInfo(`multi-agent: repeated spawn matched ${repeat.length} existing worker(s) in run ${runId}`);
    return { created: repeat.map((agent) => ({ ...agent.info })), becamePrime, runId };
  }

  const working = occupiedWorkerSlots();
  if (working + planned.length > max) {
    if (resumedDormant) parkRun('a new spawn was rejected before changing its dormant history');
    else if (createdFreshRun) setRun(null);
    const free = Math.max(0, max - working);
    throw new AgentError(
      `NO_FREE_SLOT: this spawn asked for ${planned.length} worker${planned.length === 1 ? '' : 's'} but only ${free} ` +
        `can start now, so none were created. ${free > 0 ? `You may spawn up to ${free} now instead. ` : ''}` +
        slotWaitGuidance()
    );
  }

  const ids: string[] = [];
  for (let n = 1; ids.length < planned.length; n++) {
    const id = `worker-${n}`;
    if (!workerIdTaken(id)) ids.push(id);
  }

  const created: AgentInfo[] = [];
  const createdAgents: Agent[] = [];
  for (const [index, worker] of planned.entries()) {
    const id = ids[index] as string;
    const agent = makeWorker(
      id,
      worker.label || id,
      worker.task,
      workerWorkstreamId(activeRun.runId, id),
    );
    activeRun.agents.set(id, agent);
    inheritWorkspace(agent.info.workstreamId, activeRun.primeWorkstreamId);
    createdAgents.push(agent);
    created.push({ ...agent.info });
  }

  if (options.stageTopology) {
    const stage: SpawnStageState = {
      run: activeRun,
      created: createdAgents,
      becamePrime,
      resumedDormant,
      createdFreshRun,
      settled: false
    };
    activeSpawnStage = stage;
    for (const agent of createdAgents) unpublishedAgents.add(agent);
    if (becamePrime) unpublishedRun = activeRun;
  }

  logInfo(
    becamePrime
      ? `multi-agent: run ${activeRun.runId} started by workstream ${workstreamId} with ${created.length} worker(s)`
      : `multi-agent: created ${created.length} worker(s) in run ${activeRun.runId}`
  );
  changed();
  if (!options.deferDelivery) requestWorkerBootstraps(created.map((agent) => agent.id), activeRun.runId);
  return { created, becamePrime, runId: activeRun.runId };
}

function workerIdTaken(id: string): boolean {
  for (const owner of runs.values()) if (owner.agents.has(id)) return true;
  for (const owner of dormantRuns.values()) if (owner.agents.has(id)) return true;
  return false;
}

function matchExistingRequest(
  requested: ReadonlyArray<{ label: string; task: string }>,
  live: readonly Agent[]
): Agent[] | null {
  if (requested.length === 0 || live.length === 0) return null;
  const shape = (label: string, task: string): string => JSON.stringify([label.trim(), task.trim()]);
  const taken = new Set<Agent>();
  const matched: Agent[] = [];
  for (const worker of requested) {
    const found = live.find(
      (agent) =>
        !taken.has(agent) &&
        (shape(agent.info.label, agent.info.task) === shape(worker.label || agent.info.id, worker.task) ||
          shape(agent.info.label, agent.info.task) === shape(worker.label, worker.task))
    );
    if (!found) return null;
    taken.add(found);
    matched.push(found);
  }
  return matched;
}

function retiredAgent(caller: Caller): Agent | null {
  if (!run || !caller.workstreamId) return null;
  for (const agent of run.agents.values()) {
    if (
      agent.info.workstreamId === caller.workstreamId &&
      isOver(agent.info.state)
    )
      return agent;
  }
  return null;
}

function assertRoute(from: Agent, to: Agent): void {
  if (from.info.id === to.info.id) throw new AgentError('That message is addressed to you. Put the note in your own work instead, or address it to another agent.');
  if (from.info.role === 'worker' && to.info.role !== 'prime') {
    throw new AgentError('Workers can message only the prime. Call agents action=message to="prime" and let it pass things on.');
  }
  if (from.info.role === 'prime' && to.info.role !== 'worker') {
    throw new AgentError('As the prime you can message only your workers. Call agents action=status to see their ids.');
  }
}

function assertRoom(to: Agent, incoming: number): void {
  const waiting = to.queue.filter((item) => item.ackedAt === null).length;
  if (waiting + incoming > MAX_QUEUE) {
    throw new AgentError(
      `QUEUE_FULL: ${to.info.id} has ${waiting} messages it has not read yet, which is the limit, so this one was ` +
        'not sent (nothing was lost). Stop messaging it. Call agents action=status: if it is not working, spawn a ' +
        'new worker for its task; otherwise wait for its report.'
    );
  }
}

function enqueue(to: Agent, message: AgentMessage): void {
  assertRoom(to, 1);
  to.queue.push(message);
  if (to.queue.length > MAX_QUEUE * 2) {
    const settled = to.queue.filter((item) => item.ackedAt !== null).slice(-MAX_QUEUE);
    to.queue = [...settled, ...to.queue.filter((item) => item.ackedAt === null)];
  }
  recount(to);
}

function newMessage(from: Agent, to: Agent, text: string): AgentMessage {
  return {
    id: randomUUID().slice(0, 8),
    from: from.info.id,
    fromWorkstreamId: from.info.workstreamId,
    to: to.info.id,
    toWorkstreamId: to.info.workstreamId,
    time: Date.now(),
    text,
    offeredAt: null,
    offers: 0,
    offeredOnFinish: false,
    offeredViaRevival: false,
    ackedAt: null
  };
}

export function sendMessage(caller: Caller, toId: string, text: string): AgentMessage {
  return sendMessages(caller, [{ to: toId, text }])[0] as AgentMessage;
}

export interface StagedAgentMessages {
  messages: AgentMessage[];
  waking: string[];
  runId: string;
  commit: () => void;
  rollback: () => void;
}

export function stageMessages(
  caller: Caller,
  items: ReadonlyArray<{ to: string; text: string }>
): StagedAgentMessages {
  if (items.length === 0) throw new AgentError('No messages were given. Pass messages=[{to, text}] with at least one entry.');
  if (items.length > MAX_BATCH_MESSAGES) {
    throw new AgentError(`${items.length} messages in one call; the limit is ${MAX_BATCH_MESSAGES}. Nothing was sent. Split them over several calls.`);
  }
  return inRun(runForWorkstream(caller.workstreamId), () => stageMessagesForCaller(caller, items));
}

function stageMessagesForCaller(
  caller: Caller,
  items: ReadonlyArray<{ to: string; text: string }>
): StagedAgentMessages {
  let resumedDormant = false;
  if (!run && caller.workstreamId) {
    const dormant = dormantRunForPrimeWorkstream(caller.workstreamId);
    if (dormant) {
      if (!reactivateDormantRun(dormant)) {
        throw new AgentError(
          'PRIME_TRANSFER_IN_PROGRESS: this chat is being handed over to a fresh chat because it is running out of ' +
            'context, so nothing was sent. Do not call agents again from here; the continuation chat will pick the workers up.'
        );
      }
      resumedDormant = true;
    }
  }
  try {
    return stageMessagesActive(caller, items, resumedDormant);
  } catch (error) {
    if (resumedDormant) parkRun('a dormant-owner message was rejected before any worker was woken');
    throw error;
  }
}

function stageMessagesActive(
  caller: Caller,
  items: ReadonlyArray<{ to: string; text: string }>,
  resumedDormant: boolean
): StagedAgentMessages {
  const from = requireMember(caller);
  const owner = run as Run;
  if (activeFinishStages.has(from)) {
    throw new AgentError(
      'FINISH_IN_PROGRESS: your finish call is still being saved, so this message was not sent. Wait for finish to ' +
        'return, then send this again with agents action=message to="prime".'
    );
  }
  if (isOver(from.info.state)) {
    throw new AgentError(
      from.info.state === 'failed'
        ? `The app has stopped driving this chat (${from.info.result ?? 'no reason recorded'}) and has told the prime ` +
          'that this worker will not report, so this message was not sent and no tool will run from this chat again. ' +
          'That is about the chat, not your work: files you changed stay in the repository, where the prime can see ' +
          'them. End your turn with a plain reply saying where you stopped.'
        : `Your finish report reached the prime, but this chat is now too large for the app to reopen, so no message ` +
          'or tool will run from it again and this message was not sent. Files you changed stay in the repository, ' +
          'where the prime can see them. End your turn with a plain reply saying anything left unsaid.'
    );
  }

  const planned: Array<{ to: Agent; message: AgentMessage }> = [];
  const perRecipient = new Map<string, number>();
  const reserved = new Set<Agent>();
  for (const [index, item] of items.entries()) {
    const where = items.length > 1 ? ` (message ${index + 1} of ${items.length})` : '';
    const trimmed = item.text?.trim() ?? '';
    if (!trimmed) throw new AgentError(`The message is empty${where}. Nothing was sent; give it text and send again.`);
    if (trimmed.length > MAX_MESSAGE_CHARS) {
      throw new AgentError(
        `The message is ${trimmed.length} characters${where}; the limit is ${MAX_MESSAGE_CHARS}. Nothing was sent. ` +
          'Put the detail in a repository file, name its path in a shorter message, and send again.'
      );
    }
    const toId = item.to?.trim() ?? '';
    const to = toId ? run?.agents.get(toId) : undefined;
    if (!to) {
      throw new AgentError(`Unknown agent "${toId}"${where}. Call agents action=status to see who exists.`);
    }
    if (unpublishedAgents.has(to)) {
      throw new AgentError(
        `SPAWN_IN_PROGRESS: ${toId} is still being created${where}, so nothing was sent. Its task already reaches it ` +
          'at start; send any extra message after the spawn call returns.'
      );
    }
    if (activeFinishStages.has(to)) {
      throw new AgentError(
        `FINISH_IN_PROGRESS: ${toId} is reporting back right now${where}, so nothing was sent. Its report will reach you ` +
          'as a message; read it before deciding whether to wake it with more work.'
      );
    }
    assertRoute(from, to);
    if (isOver(to.info.state)) {
      throw new AgentError(
        to.info.state === 'failed'
          ? `${toId} has stopped and cannot receive messages${where}. Nothing was sent. Spawn a new worker with this work.`
          : `${toId} is finished for good — its own chat reached the context limit, so it cannot be woken` +
            `${where}. Spawn a new worker for this work.`
      );
    }
    if (to.info.state === 'waking') {
      throw new AgentError(
        `REVIVE_IN_PROGRESS: ${toId} is being woken right now${where}. Nothing was sent; send this again once it is ` +
          'awake, or once you are told the revival failed.'
      );
    }
    if (to.info.state === 'sleeping') {
      if (to.info.sleptAt !== null && Date.now() - to.info.sleptAt >= WORKER_SLEEP_RETENTION_MS) {
        throw new AgentError(
          `${toId} has been asleep for over an hour and cannot be resumed. Nothing was sent. ` +
          'Spawn a fresh worker for any work still needed.'
        );
      }
      if (!to.info.conversationId) {
        throw new AgentError(
          `${toId} is asleep and cannot be woken${where}, so nothing was sent. Spawn a new worker with this work instead.`
        );
      }
      if (!reserved.has(to) && freeWorkerSlots() - reserved.size <= 0) {
        throw new AgentError(
          `NO_FREE_SLOT: ${toId} is asleep and waking it needs a free worker slot${where}, so nothing was sent. ` +
            slotWaitGuidance()
        );
      }
      reserved.add(to);
    }
    const already = perRecipient.get(to.info.id) ?? 0;
    assertRoom(to, already + 1);
    perRecipient.set(to.info.id, already + 1);
    planned.push({ to, message: newMessage(from, to, trimmed) });
  }

  for (const { to, message } of planned) {
    unpublishedMessages.add(message);
    enqueue(to, message);
  }
  for (const agent of reserved) beginRevival(agent);
  changed();
  const messages = planned.map(({ message }) => ({ ...message }));
  let settled = false;
  const recipients = [...new Set(planned.map(({ to }) => to))];
  return {
    messages,
    waking: [...reserved].map((agent) => agent.info.id),
    runId: owner.runId,
    commit: () => {
      if (settled) return;
      settled = true;
      for (const { message } of planned) unpublishedMessages.delete(message);
      for (const recipient of recipients) recount(recipient);
      changed('telemetry');
    },
    rollback: () => {
      if (settled) return;
      settled = true;
      for (const { to, message } of planned) {
        unpublishedMessages.delete(message);
        const index = to.queue.indexOf(message);
        if (index >= 0) to.queue.splice(index, 1);
      }
      for (const agent of reserved) {
        if (agent.info.state !== 'waking') continue;
        returnWakingWorkerToStopped(
          agent,
          Date.now(),
          'Its pending revival was rolled back before any new work was accepted.'
        );
      }
      for (const recipient of recipients) recount(recipient);
      changed();
      if (resumedDormant && runs.get(owner.primeWorkstreamId) === owner) {
        inRun(owner, () => parkRun('a dormant-owner message rolled back before its worker was woken'));
      }
    }
  };
}

export function sendMessages(
  caller: Caller,
  items: ReadonlyArray<{ to: string; text: string }>
): AgentMessage[] {
  const staged = stageMessages(caller, items);
  staged.commit();
  return staged.messages;
}

export function offerMessages(id: string, onFinish = false): AgentMessage[] {
  const agent = runForAgentId(id)?.agents.get(id);
  if (!agent) return [];
  return offerAgentMessages(agent, onFinish);
}

function offerAgentMessages(agent: Agent, onFinish = false): AgentMessage[] {
  const browserOwnsWake = agent.info.role === 'worker' && agent.info.state === 'waking' && !agent.info.revivable;
  if (browserOwnsWake) return [];
  const waiting: AgentMessage[] = [];
  let offeredChars = 0;
  for (const message of agent.queue) {
    if (message.ackedAt !== null || message.offeredViaRevival || unpublishedMessages.has(message)) continue;
    if (waiting.length > 0 && offeredChars + message.text.length > MAX_INBOX_OFFER_CHARS) break;
    waiting.push(message);
    offeredChars += message.text.length;
  }
  if (waiting.length === 0) return [];
  const now = Date.now();
  for (const message of waiting) {
    message.offeredAt = now;
    message.offers += 1;
    message.offeredOnFinish = onFinish;
  }
  recount(agent);
  changed('telemetry');
  return waiting.map((message) => ({ ...message }));
}

export function offerMessagesForConversation(
  conversationId: string | null | undefined,
  onFinish = false,
  allowDormantWorkerFinishRetry = false
): { agentId: string; messages: AgentMessage[] } | null {
  if (!conversationId) return null;
  const active = boundAgentAnywhere(conversationId);
  if (active) return { agentId: active.info.id, messages: offerAgentMessages(active, onFinish) };
  const dormant = dormantAgentForConversation(conversationId);
  if (!dormant) return null;
  if (dormant.agent.info.role === 'worker') {
    if (!allowDormantWorkerFinishRetry || !onFinish || !hasStopped(dormant.agent.info.state)) return null;
    return { agentId: dormant.agent.info.id, messages: offerAgentMessages(dormant.agent, true) };
  }
  return { agentId: PRIME_ID, messages: offerAgentMessages(dormant.agent, onFinish) };
}

export function offerMessagesForWorkstream(
  workstreamId: string | null | undefined,
  onFinish = false,
  allowDormantWorkerFinishRetry = false,
): { agentId: string; messages: AgentMessage[] } | null {
  if (!workstreamId) return null;
  const active = boundAgentForWorkstreamAnywhere(workstreamId);
  if (active)
    return {
      agentId: active.info.id,
      messages: offerAgentMessages(active, onFinish),
    };
  const dormant = dormantAgentForWorkstream(workstreamId);
  if (!dormant) return null;
  if (dormant.agent.info.role === 'worker') {
    if (
      !allowDormantWorkerFinishRetry ||
      !onFinish ||
      !hasStopped(dormant.agent.info.state)
    )
      return null;
    return {
      agentId: dormant.agent.info.id,
      messages: offerAgentMessages(dormant.agent, true),
    };
  }
  return {
    agentId: PRIME_ID,
    messages: offerAgentMessages(dormant.agent, onFinish),
  };
}

export function acknowledgeOffers(id: string, byFinish = false, callStartedAt = Number.POSITIVE_INFINITY): AgentMessage[] {
  const agent = runForAgentId(id)?.agents.get(id);
  if (!agent) return [];
  return acknowledgeAgentOffers(agent, byFinish, callStartedAt);
}

function acknowledgeAgentOffers(
  agent: Agent,
  byFinish = false,
  callStartedAt = Number.POSITIVE_INFINITY
): AgentMessage[] {
  const offered = agent.queue.filter(
    (message) =>
      message.ackedAt === null &&
      message.offeredAt !== null &&
      message.offeredAt < callStartedAt &&
      !(byFinish && message.offeredOnFinish)
  );
  if (offered.length === 0) return [];
  const now = Date.now();
  for (const message of offered) message.ackedAt = now;
  agent.info.delivered += offered.length;
  recount(agent);
  changed('telemetry');
  return offered.map((message) => ({ ...message }));
}

export function acknowledgeOffersForConversation(
  conversationId: string | null | undefined,
  byFinish = false,
  callStartedAt = Number.POSITIVE_INFINITY,
  allowDormantWorkerFinishRetry = false
): { agentId: string; messages: AgentMessage[] } | null {
  if (!conversationId) return null;
  const active = boundAgentAnywhere(conversationId);
  if (active) {
    return { agentId: active.info.id, messages: acknowledgeAgentOffers(active, byFinish, callStartedAt) };
  }
  const dormant = dormantAgentForConversation(conversationId);
  if (!dormant) return null;
  if (dormant.agent.info.role === 'worker') {
    if (!allowDormantWorkerFinishRetry || !byFinish || !hasStopped(dormant.agent.info.state)) return null;
    return {
      agentId: dormant.agent.info.id,
      messages: acknowledgeAgentOffers(dormant.agent, true, callStartedAt)
    };
  }
  return { agentId: PRIME_ID, messages: acknowledgeAgentOffers(dormant.agent, byFinish, callStartedAt) };
}

export function acknowledgeOffersForWorkstream(
  workstreamId: string | null | undefined,
  byFinish = false,
  callStartedAt = Number.POSITIVE_INFINITY,
  allowDormantWorkerFinishRetry = false,
): { agentId: string; messages: AgentMessage[] } | null {
  if (!workstreamId) return null;
  const active = boundAgentForWorkstreamAnywhere(workstreamId);
  if (active) {
    return {
      agentId: active.info.id,
      messages: acknowledgeAgentOffers(active, byFinish, callStartedAt),
    };
  }
  const dormant = dormantAgentForWorkstream(workstreamId);
  if (!dormant) return null;
  if (dormant.agent.info.role === 'worker') {
    if (
      !allowDormantWorkerFinishRetry ||
      !byFinish ||
      !hasStopped(dormant.agent.info.state)
    )
      return null;
    return {
      agentId: dormant.agent.info.id,
      messages: acknowledgeAgentOffers(
        dormant.agent,
        true,
        callStartedAt,
      ),
    };
  }
  return {
    agentId: PRIME_ID,
    messages: acknowledgeAgentOffers(
      dormant.agent,
      byFinish,
      callStartedAt,
    ),
  };
}

export function pendingCount(id: string): number {
  return runForAgentId(id)?.agents.get(id)?.info.pending ?? 0;
}

export function releaseQuiescentRun(
  options: { allowPendingReports?: boolean; reason?: string; runId?: string | null } = {}
): boolean {
  const candidates = options.runId ? [runById(options.runId)].filter((owner): owner is Run => owner !== null) : [...runs.values()];
  let parked = false;
  for (const owner of candidates) {
    if (inRun(owner, () => releaseScopedRunIfQuiescent(options.reason))) parked = true;
  }
  return parked;
}

function releaseScopedRunIfQuiescent(reason: string | undefined): boolean {
  if (!run) return false;
  if (activeSpawnStage?.run === run) return false;
  if ([...run.agents.values()].some((agent) => agent.queue.some((message) => unpublishedMessages.has(message)))) {
    return false;
  }
  if (workingWorkers().length > 0) return false;
  return parkRun(reason ?? 'no worker is currently running');
}

export interface FinishResult {
  info: AgentInfo;
  report: AgentMessage | null;
  repeat: boolean;
  runId?: string;
}

export interface StagedFinish extends FinishResult {
  commit: () => void;
  rollback: () => void;
}

function finishTarget(caller: Caller): Agent {
  requireEnabled();
  if (!caller.workstreamId) throw new IdentityLostError();
  const agent = resolve(caller) ?? retiredAgent(caller);
  if (agent) {
    if (agent.info.role !== 'worker') {
      throw new AgentError(
        'finish is only for workers; you are the prime, so there is nothing to finish. Read your workers\' reports and carry on with your own task.'
      );
    }
    return agent;
  }

  const dormant =
    dormantAgentForWorkstream(caller.workstreamId)?.agent ?? null;
  if (dormant?.info.role === 'worker' && hasStopped(dormant.info.state)) return dormant;
  if (!dormant)
    throw new AgentError(
      'finish is only for workers, and this chat is not one. Carry on with your task.',
    );
  if (dormant.info.role !== 'worker') {
    throw new AgentError(
      'finish is only for workers; you are the prime, so there is nothing to finish. Read your workers\' reports and carry on with your own task.'
    );
  }
  throw new AgentError(
    `You (${dormant.info.id}) are asleep and have not been given new work, so there is nothing to finish. Stop calling tools.`
  );
}

function planFinish(agent: Agent, result: string): { info: AgentInfo; report: AgentMessage } {
  const unconfirmed = agent.queue
    .filter(
      (message) =>
        message.ackedAt === null && (message.offeredAt === null || message.offeredOnFinish)
    )
    .map((message) => message.id);
  const terminal = ceilingCrossed(agent.info);
  const now = Date.now();
  const info: AgentInfo = {
    ...agent.info,
    state: terminal ? 'finished' : 'sleeping',
    finishedAt: terminal ? now : null,
    sleptAt: now,
    detachedAt: null,
    result: result.slice(0, MAX_MESSAGE_CHARS),
    revivable: !terminal
  };
  const caveat =
    unconfirmed.length > 0
      ? `\n(${agent.info.id} ended without ever confirming ${unconfirmed.length} message(s) you sent it — ` +
        `${unconfirmed.slice(0, 5).join(', ')}${unconfirmed.length > 5 ? ', …' : ''}. ` +
        'Assume it may not have read them and check the result against what you asked for.)'
      : '';
  const max = getConfig().multiAgent.maxWorkers;
  const stillWorking = occupiedWorkerSlots() - (allWorkingWorkers().includes(agent) ? 1 : 0);
  const free = Math.max(0, max - stillWorking);
  const slots =
    free > 0
      ? `${free} of ${max} worker slot${max === 1 ? '' : 's'} ${free === 1 ? 'is' : 'are'} free. `
      : '';
  const capacity = terminal
    ? `
(${agent.info.id} is finished for good: its own chat has reached the context limit, so it cannot be woken again. ` +
      `${slots}Spawn a new worker for any remaining work.)`
    : `
(${agent.info.id} is sleeping, not gone. ${slots}It keeps this chat and everything it has already worked out, so send ` +
      `it more work with agents action=message to="${agent.info.id}" — that wakes it up where it left off. Prefer that ` +
      'to action=spawn: a new worker starts from nothing.)';
  const prime = primeForOwnedAgent(agent);
  if (!prime) throw new AgentError(APP_FAULT);
  const report = newMessage(
    agent,
    prime,
    `[${agent.info.id} ${terminal ? 'finished' : 'reported'}] ${info.result}${caveat}${capacity}`
  );
  return { info, report };
}

function upgradeStagedFinishAtCeiling(agent: Agent): boolean {
  const stage = activeFinishStages.get(agent);
  if (
    !stage ||
    stage.settled ||
    !runProjectionStillOwned(stage.run) ||
    stage.info.state === 'finished' ||
    !ceilingCrossed(agent.info)
  ) {
    return false;
  }
  const terminal = planFinish(agent, stage.info.result ?? '');
  stage.info.state = 'finished';
  stage.info.finishedAt = stage.info.sleptAt ?? terminal.info.finishedAt ?? Date.now();
  stage.info.revivable = false;
  stage.info.contextTokens = agent.info.contextTokens;
  stage.report.text = terminal.report.text;
  return true;
}

function publishFinish(agent: Agent, info: AgentInfo, report: AgentMessage, durability: SwarmMutationDurability): void {
  agent.info.state = info.state;
  agent.info.finishedAt = info.finishedAt;
  agent.info.sleptAt = info.sleptAt;
  agent.info.detachedAt = null;
  agent.info.result = info.result;
  agent.info.revivable = info.revivable;
  const prime = primeForOwnedAgent(agent);
  if (!prime) throw new AgentError(APP_FAULT);
  prime.queue.push(report);
  recount(prime);
  logInfo(`multi-agent: ${agent.info.id} ${info.state === 'finished' ? 'finished for good' : 'is sleeping'}`);
  changed(durability);
}

function runProjectionStillOwned(owner: Run): boolean {
  if (runs.get(owner.primeWorkstreamId) === owner) return true;
  return [...dormantRuns.values()].some((history) => history.agents === owner.agents);
}

function stageFinish(agent: Agent, result: string, acknowledgedMessageIds: readonly string[] = []): StagedFinish {
  if (hasStopped(agent.info.state)) {
    logInfo(`multi-agent: ${agent.info.id} called finish again after it had already stopped (${agent.info.state})`);
    return {
      info: { ...agent.info },
      report: null,
      repeat: true,
      commit: () => undefined,
      rollback: () => undefined
    };
  }
  if (activeFinishStages.has(agent)) {
    throw new AgentError(
      'FINISH_IN_PROGRESS: your earlier finish call is still being saved. Do not call finish again; wait for that ' +
        'call to return.'
    );
  }
  if (!run) throw new AgentError(APP_FAULT);
  const planned = planFinish(agent, result);
  const stage: FinishStageState = {
    run,
    agent,
    ...planned,
    acknowledgedMessageIds: [...new Set(acknowledgedMessageIds)],
    settled: false
  };
  activeFinishStages.set(agent, stage);
  changed();

  const settle = (accepted: boolean): void => {
    if (stage.settled) return;
    stage.settled = true;
    if (activeFinishStages.get(agent) === stage) activeFinishStages.delete(agent);
    if (!runProjectionStillOwned(stage.run) || stage.run.agents.get(agent.info.id) !== agent) return;
    if (accepted) {
      if (stage.acknowledgedMessageIds.length > 0) {
        const acked = new Set(stage.acknowledgedMessageIds);
        const now = Date.now();
        let delivered = 0;
        for (const message of agent.queue) {
          if (message.ackedAt !== null || !acked.has(message.id)) continue;
          message.ackedAt = now;
          delivered += 1;
        }
        agent.info.delivered += delivered;
        recount(agent);
      }
      publishFinish(agent, stage.info, stage.report, 'telemetry');
      return;
    }
    changed();
  };
  return {
    info: stage.info,
    report: stage.report,
    repeat: false,
    commit: () => settle(true),
    rollback: () => settle(false)
  };
}

export function stageFinishAgent(caller: Caller, result: string): StagedFinish {
  return inRun(runForWorkstream(caller.workstreamId), () => stageFinish(finishTarget(caller), result));
}

export function finishAgent(caller: Caller, result: string): FinishResult {
  return inRun(runForWorkstream(caller.workstreamId), () => finishCaller(caller, result));
}

function finishCaller(caller: Caller, result: string): FinishResult {
  const agent = finishTarget(caller);
  if (hasStopped(agent.info.state)) {
    logInfo(`multi-agent: ${agent.info.id} called finish again after it had already stopped (${agent.info.state})`);
    return { info: { ...agent.info }, report: null, repeat: true };
  }
  const planned = planFinish(agent, result);
  publishFinish(agent, planned.info, planned.report, 'critical');
  return { info: { ...agent.info }, report: { ...planned.report }, repeat: false };
}

export function finishWorkerConversation(conversationId: string, result: string): FinishResult | null {
  if (!conversationId) return null;
  const agent = inRun(runForConversation(conversationId), () => agentForConversationId(conversationId));
  if (!agent || agent.info.role !== 'worker' || hasStopped(agent.info.state)) return null;
  return finishAgent({ workstreamId: agent.info.workstreamId, conversationId }, result);
}

export function stageWorkerConversationFinish(conversationId: string, result: string): StagedFinish | null {
  if (!conversationId) return null;
  return inRun(runForConversation(conversationId), () => stageScopedWorkerConversationFinish(conversationId, result));
}

function stageScopedWorkerConversationFinish(conversationId: string, result: string): StagedFinish | null {
  if (!run) return null;
  const agent = agentForConversationId(conversationId);
  if (!agent || agent.info.role !== 'worker' || hasStopped(agent.info.state)) return null;
  const acknowledged = agent.queue
    .filter((message) => message.ackedAt === null && message.offeredAt !== null && !message.offeredOnFinish)
    .map((message) => message.id);
  return stageFinish(agent, result, acknowledged);
}

export function failAgent(
  id: string,
  reason: string,
  note?: string,
  options: { revivable?: boolean; runId?: string | null } = {}
): FinishResult | null {
  return inRun(runForAgentId(id, options.runId), () => failScopedAgent(id, reason, note, options));
}

function failScopedAgent(
  id: string,
  reason: string,
  note: string | undefined,
  options: { revivable?: boolean }
): FinishResult | null {
  const agent = run?.agents.get(id);
  if (!run || !agent || agent.info.role !== 'worker' || isOver(agent.info.state)) return null;
  if (activeFinishStages.has(agent)) return null;
  agent.info.state = 'failed';
  agent.info.finishedAt = Date.now();
  agent.info.detachedAt = null;
  agent.info.result = reason.slice(0, MAX_MESSAGE_CHARS);
  agent.info.revivable = options.revivable === true;
  if (!agent.info.revivable) agent.queue = [];
  recount(agent);

  const prime = primeAgent();
  const report = newMessage(
    agent,
    prime,
    note ??
      `[${id} failed] Its ChatGPT tab never came up: ${agent.info.result}. It will not report. Do that part of the ` +
        'work yourself or spawn a replacement worker.'
  );
  prime.queue.push(report);
  recount(prime);
  logWarn(`multi-agent: ${id} failed — ${reason}`);
  changed();
  return { info: { ...agent.info }, report: { ...report }, repeat: false };
}

function sleepAgent(agent: Agent, reason: string): FinishResult | null {
  if (!run || agent.info.role !== 'worker') return null;
  if (hasStopped(agent.info.state)) return null;
  if (activeFinishStages.has(agent)) return null;
  const terminal = ceilingCrossed(agent.info);
  const now = Date.now();
  agent.info.state = terminal ? 'finished' : 'sleeping';
  agent.info.sleptAt = now;
  agent.info.finishedAt = terminal ? now : null;
  agent.info.detachedAt = null;
  agent.info.revivable = !terminal;
  recount(agent);
  const prime = primeAgent();
  const report = newMessage(
    agent,
    prime,
    terminal
      ? `[${agent.info.id} finished] ${reason} Its chat has also reached the context limit, so it cannot be woken ` +
        'again. Its worker slot is free; spawn a new worker if that work still matters.'
      : `[${agent.info.id} is sleeping] ${reason} Its worker slot is free and its chat is intact — wake it with ` +
        `agents action=message to="${agent.info.id}" when you have more for it, rather than spawning a new worker.`
  );
  prime.queue.push(report);
  recount(prime);
  logInfo(`multi-agent: ${agent.info.id} ${terminal ? 'finished for good' : 'is sleeping'} — ${reason}`);
  changed();
  return { info: { ...agent.info }, report: { ...report }, repeat: false };
}

export function sleepWorkerConversation(conversationId: string, reason: string): FinishResult | null {
  if (!conversationId) return null;
  return inRun(runForConversation(conversationId), () => {
    const agent = agentForConversationId(conversationId);
    if (!agent || agent.info.role !== 'worker') return null;
    return sleepAgent(agent, reason);
  });
}

export function retirePrimeRuns(workstreamId: string, conversationId: string | null, reason: string): number {
  let slept = 0;
  for (const owner of [...runs.values()]) {
    if (owner.primeWorkstreamId !== workstreamId && owner.primeConversationId !== conversationId) continue;
    for (const agent of [...owner.agents.values()]) {
      if (agent.info.role !== 'worker' || isOver(agent.info.state)) continue;
      if (inRun(owner, () => sleepAgent(agent, reason))) slept += 1;
    }
    releaseQuiescentRun({ runId: owner.runId, reason });
  }
  return slept;
}

export function sleepWorker(id: string, reason: string, runId?: string | null): FinishResult | null {
  const owner = runForAgentId(id, runId);
  const agent = owner?.agents.get(id);
  if (!agent) return null;
  return inRun(owner, () => sleepAgent(agent, reason));
}

export interface WorkerRevival {
  id: string;
  conversationId: string;
  runId: string;
  text: string;
  messageIds: string[];
}

let reviveRequest: ((revivals: WorkerRevival[]) => void) | null = null;

export function onReviveRequest(handler: (revivals: WorkerRevival[]) => void): () => void {
  reviveRequest = handler;
  const owed = pendingWorkerRevivals();
  if (owed.length > 0) {
    handler(owed);
    logInfo(`multi-agent: ${owed.length} worker chat(s) still owed a revival`);
  }
  return () => {
    if (reviveRequest === handler) reviveRequest = null;
  };
}

export function pendingWorkerRevivals(): WorkerRevival[] {
  const out: WorkerRevival[] = [];
  for (const owner of runs.values()) {
    for (const agent of owner.agents.values()) {
      if (agent.info.state !== 'waking' || !agent.info.conversationId) continue;
      const plan = planRevivalText(agent);
      out.push({
        id: agent.info.id,
        conversationId: agent.info.conversationId,
        runId: owner.runId,
        text: plan.text,
        messageIds: plan.messageIds
      });
    }
  }
  return out;
}

function workerByIdAndConversation(id: string, conversationId: string): Agent | null {
  const agent = runForConversation(conversationId)?.agents.get(id) ?? null;
  return agent?.info.conversationId === conversationId ? agent : null;
}

export function claimWorkerRevival(id: string, conversationId: string): boolean {
  const agent = workerByIdAndConversation(id, conversationId);
  if (!agent || agent.info.state !== 'waking' || agent.info.conversationId !== conversationId) return false;
  if (!agent.info.revivable) return true;
  agent.info.revivable = false;
  changed('critical');
  return true;
}

export function rollbackWorkerRevivalClaim(id: string, conversationId: string): boolean {
  const agent = workerByIdAndConversation(id, conversationId);
  if (!agent || agent.info.state !== 'waking' || agent.info.conversationId !== conversationId || agent.info.revivable) {
    return false;
  }
  agent.info.revivable = true;
  changed('critical');
  return true;
}

export function workerRevivalClaimed(conversationId: string | null | undefined): boolean {
  if (!conversationId) return false;
  const agent = boundAgentAnywhere(conversationId);
  return Boolean(agent?.info.role === 'worker' && agent.info.state === 'waking' && !agent.info.revivable);
}

export function workerRevivalDeliveredSince(
  id: string,
  conversationId: string,
  commandId: string,
  claimedAt: number
): boolean {
  const agent = conversationId ? workerByIdAndConversation(id, conversationId) : null;
  if (!agent || !conversationId || agent.info.conversationId !== conversationId) return false;
  if (commandId && agent.info.lastRevivalCommandId === commandId) return true;
  return agent.queue.some(
    (message) =>
      message.offeredViaRevival === true &&
      message.offeredAt !== null &&
      message.offeredAt >= claimedAt
  );
}

function planRevivalText(agent: Agent): { text: string; messageIds: string[] } {
  const waiting: AgentMessage[] = [];
  let chars = 0;
  for (const message of agent.queue) {
    if (message.ackedAt !== null || message.offeredViaRevival || unpublishedMessages.has(message)) continue;
    if (waiting.length > 0 && chars + message.text.length > MAX_INBOX_OFFER_CHARS) break;
    waiting.push(message);
    chars += message.text.length;
  }
  const body = waiting.map((message) => message.text).join('\n\n');
  const text = body || 'Read your pending messages.';
  return { text, messageIds: waiting.map((message) => message.id) };
}

function beginRevival(agent: Agent): void {
  agent.info.state = 'waking';
  agent.info.sleptAt = null;
  agent.info.detachedAt = null;
  agent.info.revivable = true;
  logInfo(`multi-agent: ${agent.info.id} is being woken in conversation ${agent.info.conversationId}`);
}

export function stageQueuedWorkerRevivals(ids: readonly string[], runId?: string | null): {
  waking: string[];
  commit: () => void;
  rollback: () => void;
} {
  const owners = runId ? [runById(runId)].filter((owner): owner is Run => owner !== null) : [...runs.values()];
  if (owners.length === 0 || ids.length === 0) return { waking: [], commit: () => undefined, rollback: () => undefined };
  const wanted = new Set(ids);
  const reserved: Array<{ agent: Agent; sleptAt: number | null }> = [];
  for (const agent of owners.flatMap((owner) => [...owner.agents.values()])) {
    if (
      agent.info.role !== 'worker' ||
      !wanted.has(agent.info.id) ||
      agent.info.state !== 'sleeping' ||
      !agent.info.revivable ||
      !agent.info.conversationId ||
      ceilingCrossed(agent.info)
    ) {
      continue;
    }
    const failedAt = agent.info.revivalFailedAt ?? null;
    const hasUnseen = agent.queue.some(
      (message) =>
        message.ackedAt === null &&
        message.offeredAt === null &&
        !unpublishedMessages.has(message) &&
        (failedAt === null || message.time > failedAt)
    );
    if (!hasUnseen || freeWorkerSlots() <= 0) continue;
    const sleptAt = agent.info.sleptAt;
    beginRevival(agent);
    reserved.push({ agent, sleptAt });
  }
  if (reserved.length === 0) return { waking: [], commit: () => undefined, rollback: () => undefined };
  changed();
  let settled = false;
  return {
    waking: reserved.map(({ agent }) => agent.info.id),
    commit: () => {
      if (settled) return;
      settled = true;
      changed('telemetry');
    },
    rollback: () => {
      if (settled) return;
      settled = true;
      for (const { agent, sleptAt } of reserved) {
        if (agent.info.state !== 'waking') continue;
        returnWakingWorkerToStopped(
          agent,
          sleptAt ?? Date.now(),
          'Its queued-work revival was rolled back before the browser could safely deliver it.'
        );
      }
      changed();
    }
  };
}

export function requestWorkerRevivals(ids: readonly string[], runId?: string | null): number {
  if (ids.length === 0) return 0;
  const wanted = new Set(ids);
  const owed = pendingWorkerRevivals().filter(
    (revival) => wanted.has(revival.id) && (!runId || revival.runId === runId)
  );
  if (owed.length === 0) return 0;
  if (reviveRequest) reviveRequest(owed);
  else logWarn('multi-agent: no browser extension is paired, so sleeping worker chats cannot be reopened');
  return owed.length;
}

export function noteWorkerRevived(
  id: string,
  conversationId: string,
  messageIds: readonly string[],
  commandId: string | null = null
): boolean {
  const agent = conversationId ? workerByIdAndConversation(id, conversationId) : null;
  if (!agent || agent.info.state !== 'waking') return false;
  if (!conversationId || agent.info.conversationId !== conversationId) {
    logWarn(`multi-agent: refused a revival ack for ${id} naming conversation ${conversationId}`);
    return false;
  }
  const now = Date.now();
  agent.info.state = 'active';
  agent.info.revivable = false;
  agent.info.finishedAt = null;
  agent.info.sleptAt = null;
  agent.info.result = null;
  agent.info.revivalFailedAt = null;
  agent.info.lastSeenAt = now;
  if (!agent.info.activatedAt) agent.info.activatedAt = now;
  if (commandId) agent.info.lastRevivalCommandId = commandId;
  const offered = new Set(messageIds);
  for (const message of agent.queue) {
    if (message.ackedAt !== null || !offered.has(message.id)) continue;
    message.offeredAt = now;
    message.offers += 1;
    message.offeredOnFinish = false;
    message.offeredViaRevival = true;
  }
  recount(agent);
  logInfo(`multi-agent: ${id} is awake again in conversation ${conversationId}`);
  changed();
  return true;
}

function finishStoppedWorkerAtCeiling(agent: Agent, reason: string, sleptAt = Date.now()): AgentMessage {
  const now = Date.now();
  const neverOffered = agent.queue.filter(
    (message) => message.ackedAt === null && message.offeredAt === null && !unpublishedMessages.has(message)
  );
  if (neverOffered.length > 0) {
    const doomed = new Set(neverOffered);
    agent.queue = agent.queue.filter((message) => !doomed.has(message));
  }

  agent.info.state = 'finished';
  agent.info.sleptAt = sleptAt;
  agent.info.finishedAt = now;
  agent.info.detachedAt = null;
  agent.info.revivable = false;
  recount(agent);

  const missed =
    neverOffered.length > 0
      ? ` ${neverOffered.length} queued message${neverOffered.length === 1 ? '' : 's'} could not be delivered before that limit` +
        ` (${neverOffered
          .slice(0, 3)
          .map((message) => `“${message.text.slice(0, 180)}”`)
          .join(', ')}${neverOffered.length > 3 ? ', …' : ''}). Those instructions are no longer queued.`
      : '';
  const prime = primeForOwnedAgent(agent);
  if (!prime) throw new AgentError(APP_FAULT);
  const report = newMessage(
    agent,
    prime,
    `[${agent.info.id} finished for good] ${reason} Its chat has reached the context limit, so it cannot be woken again.` +
      `${missed} Its worker slot is free; spawn a new worker for any remaining work.`
  );
  prime.queue.push(report);
  recount(prime);
  return report;
}

function primeForOwnedAgent(agent: Agent): Agent | null {
  for (const owner of runs.values()) {
    if ([...owner.agents.values()].includes(agent)) return owner.agents.get(PRIME_ID) ?? null;
  }
  for (const dormant of dormantRuns.values()) {
    if ([...dormant.agents.values()].includes(agent)) return dormant.agents.get(PRIME_ID) ?? null;
  }
  return null;
}

function returnWakingWorkerToStopped(agent: Agent, sleptAt: number, reason: string): AgentMessage | null {
  if (ceilingCrossed(agent.info)) return finishStoppedWorkerAtCeiling(agent, reason, sleptAt);
  agent.info.state = 'sleeping';
  agent.info.sleptAt = sleptAt;
  agent.info.finishedAt = null;
  agent.info.detachedAt = null;
  agent.info.revivable = true;
  recount(agent);
  return null;
}

export function failWorkerRevival(id: string, why: string, runId?: string | null): AgentMessage | null {
  const owner = runForAgentId(id, runId);
  return inRun(owner, () => failScopedWorkerRevival(id, why));
}

function failScopedWorkerRevival(id: string, why: string): AgentMessage | null {
  const agent = run?.agents.get(id);
  if (!agent || agent.info.state !== 'waking') return null;
  const terminal = returnWakingWorkerToStopped(
    agent,
    Date.now(),
    `The browser could not complete its revival: ${why}`
  );
  if (terminal) {
    logWarn(`multi-agent: could not wake ${id}; the chat crossed its context ceiling while revival was in flight`);
    changed();
    return terminal;
  }
  agent.info.revivalFailedAt = Date.now();
  const prime = primeAgent();
  const report = newMessage(
    agent,
    prime,
    `[${id} could not be woken] ${why} It is still asleep and still holds everything it knew, and what you sent it is ` +
      'still queued unread. Its slot is free again: try agents action=message to="' +
      id +
      '" once more, or do that work another way.'
  );
  prime.queue.push(report);
  recount(prime);
  logWarn(`multi-agent: could not wake ${id} — ${why}`);
  changed();
  return report;
}

export function noteAgentContextTokens(conversationId: string | null | undefined, tokens: number): void {
  if (!conversationId || !Number.isFinite(tokens) || tokens < 0) return;
  const agent = boundAgentAnywhere(conversationId) ?? dormantAgentForConversation(conversationId)?.agent ?? null;
  if (!agent || agent.info.contextTokens >= tokens) return;
  const crossed = !ceilingCrossed(agent.info) && tokens >= WORKER_CONTEXT_CEILING_TOKENS;
  agent.info.contextTokens = tokens;
  if (crossed && agent.info.role === 'worker') {
    const staged = upgradeStagedFinishAtCeiling(agent);
    if (!staged && agent.info.state === 'sleeping') {
      finishStoppedWorkerAtCeiling(
        agent,
        'A late measurement crossed the context ceiling after this worker had already stopped.'
      );
    } else if (hasStopped(agent.info.state)) {
      agent.info.revivable = false;
    }
    logInfo(
      `multi-agent: ${agent.info.id} passed the ${WORKER_CONTEXT_CEILING_TOKENS} token ceiling; it keeps working but cannot be woken again`
    );
    changed('critical');
    return;
  }
  changed('telemetry');
}

export function swarmRunning(): boolean {
  return runs.size > 0;
}

export function activeRunIds(): string[] {
  return [...runs.values()].map((owner) => owner.runId);
}

export function runIsActive(runId: string | null | undefined): boolean {
  return runById(runId) !== null;
}

export function runIdForConversation(conversationId: string | null | undefined): string | null {
  return runForConversation(conversationId)?.runId ?? null;
}

export function swarmStateForRun(runId: string): SwarmState | null {
  const owner = runById(runId);
  if (!owner || unpublishedRun === owner) return null;
  return stateForAgents(owner.agents, true, dormantRuns.size > 0);
}

export function swarmTransferActive(runId?: string | null): boolean {
  const owners = runId ? [runById(runId)].filter((owner): owner is Run => owner !== null) : [...runs.values()];
  let active = false;
  for (const owner of owners) {
    const transfer = owner.transfer;
    if (!transfer) continue;
    if (!transferExpired(transfer)) {
      active = true;
      continue;
    }
    owner.transfer = null;
    changed();
  }
  return active;
}

export function primeConversationGone(conversationId: string): boolean {
  return inRun(activeRunForPrime(conversationId), () => scopedPrimeConversationGone(conversationId));
}

function scopedPrimeConversationGone(conversationId: string): boolean {
  if (!run || run.primeConversationId !== conversationId) return false;
  if (run.transfer && !transferExpired(run.transfer)) return false;
  const prime = run.agents.get(PRIME_ID);
  const pendingPrimeReport = Boolean(prime?.queue.some((message) => message.ackedAt === null));
  const reusable = [...run.agents.values()].some(
    (agent) => agent.info.role === 'worker' && (occupiesSlot(agent.info.state) || canBeRevived(agent.info))
  );
  if (!reusable && !pendingPrimeReport) {
    endRun('the prime conversation was closed and no worker was left to come back to');
    changed();
    return true;
  }
  if (prime && prime.info.state !== 'detached') {
    prime.info.state = 'detached';
    prime.info.detachedAt = Date.now();
  }
  if (run.primeGoneAt === null) {
    run.primeGoneAt = Date.now();
    logInfo(
      `multi-agent: the prime chat ${conversationId} closed, but its run keeps ${pendingPrimeReport ? 'its undelivered reports' : 'its workers'} until the user returns or clears it`
    );
  }
  changed();
  return false;
}

function canBeRevived(info: AgentInfo): boolean {
  return info.role === 'worker' && info.state === 'sleeping' && info.revivable;
}

export function workerConversationGone(conversationId: string): boolean {
  if (!conversationId) return false;
  const owner = runForConversation(conversationId);
  if (!owner) return false;
  return inRun(owner, () => scopedWorkerConversationGone(conversationId));
}

function scopedWorkerConversationGone(conversationId: string): boolean {
  if (!run) return false;
  const worker = [...run.agents.values()].find(
    (agent) =>
      agent.info.role === 'worker' &&
      agent.info.conversationId === conversationId &&
      occupiesSlot(agent.info.state)
  );
  if (!worker || worker.info.state === 'detached' || worker.info.state === 'waking') return false;
  worker.info.state = 'detached';
  worker.info.detachedAt = Date.now();
  worker.info.revivable = true;
  logInfo(`multi-agent: ${worker.info.id} detached — its chat was closed while its turn may still be running`);
  changed();
  return true;
}

export interface AliveResult {
  agentId: string;
  revived: boolean;
  report: AgentMessage | null;
}

export function noteAgentAlive(
  conversationId: string | null | undefined,
  source: 'call' | 'page' = 'page',
): AliveResult | null {
  if (!conversationId) return null;
  const owner = runForConversation(conversationId);
  if (!owner) return null;
  return inRun(owner, () => {
    const agent = boundAgent(conversationId);
    if (!agent) return null;
    return noteAgentAliveAgent(agent, source, `conversation ${conversationId}`);
  });
}

export function noteAgentAliveForWorkstream(
  workstreamId: string | null | undefined,
): AliveResult | null {
  if (!workstreamId) return null;
  const owner = runForWorkstream(workstreamId);
  if (!owner) return null;
  return inRun(owner, () => {
    const agent = boundAgentForWorkstream(workstreamId);
    if (!agent) return null;
    return noteAgentAliveAgent(agent, 'call', `workstream ${workstreamId}`);
  });
}

function noteAgentAliveAgent(
  agent: Agent,
  source: 'call' | 'page',
  sourceLabel: string,
): AliveResult {
  const activeRun = run;
  if (!activeRun)
    return { agentId: agent.info.id, revived: false, report: null };
  const now = Date.now();
  if (agent.info.role === 'prime') {
    agent.info.lastSeenAt = now;
    const returned =
      activeRun.primeGoneAt !== null || agent.info.state === 'detached';
    if (returned) {
      activeRun.primeGoneAt = null;
      agent.info.state = 'active';
      agent.info.detachedAt = null;
      logInfo(`multi-agent: the prime ${sourceLabel} is active, so its run carries on`);
      changed();
    }
    return { agentId: agent.info.id, revived: returned, report: null };
  }
  const sleeping = agent.info.state === 'sleeping' || agent.info.state === 'waking';
  if (sleeping && source === 'page') {
    agent.info.lastSeenAt = now;
    return { agentId: agent.info.id, revived: false, report: null };
  }
  if (agent.info.state === 'detached' && source === 'call') {
    agent.info.lastSeenAt = now;
    return { agentId: agent.info.id, revived: false, report: null };
  }
  const ended =
    agent.info.state !== 'active' && agent.info.state !== 'invited';
  if (!ended || (agent.info.state !== 'detached' && !agent.info.revivable)) {
    agent.info.lastSeenAt = now;
    return { agentId: agent.info.id, revived: false, report: null };
  }
  const was = agent.info.state;
  agent.info.state = 'active';
  agent.info.detachedAt = null;
  agent.info.finishedAt = null;
  agent.info.sleptAt = null;
  agent.info.revivable = false;
  agent.info.lastSeenAt = now;
  if (was === 'failed') agent.info.result = null;
  if (!agent.info.activatedAt) agent.info.activatedAt = now;
  let report: AgentMessage | null = null;
  if (was === 'failed' || was === 'sleeping') {
    const how = source === 'page' ? 'reappeared in the browser' : 'made another tool call';
    const prime = primeAgent();
    report = newMessage(
      agent,
      prime,
      was === 'failed'
        ? `[${agent.info.id} is back] It was reported gone, but it is working again — it just ${how}. ` +
          'Ignore that earlier report: do not redo its work, and expect its result normally.'
        : `[${agent.info.id} is awake again] It was reported asleep with its slot free, but it never actually ` +
          `stopped — it just ${how}. It is working, it holds its slot again, and its result will arrive the ` +
          'ordinary way. You do not need to wake it.'
    );
    prime.queue.push(report);
    recount(prime);
  }
  logInfo(
    `multi-agent: ${agent.info.id} revived from ${was} — ${sourceLabel} is active (${source})`,
  );
  changed();
  return { agentId: agent.info.id, revived: true, report };
}

function boundAgent(conversationId: string): Agent | null {
  if (!run) return null;
  if (conversationId === run.primeConversationId) return run.agents.get(PRIME_ID) ?? null;
  for (const agent of run.agents.values()) {
    if (agent.info.conversationId === conversationId) return agent;
  }
  return null;
}

function boundAgentForWorkstream(workstreamId: string): Agent | null {
  if (!run) return null;
  for (const agent of run.agents.values()) {
    if (agent.info.workstreamId === workstreamId) return agent;
  }
  return null;
}

function boundAgentAnywhere(conversationId: string): Agent | null {
  return inRun(runForConversation(conversationId), () => boundAgent(conversationId));
}

function boundAgentForWorkstreamAnywhere(workstreamId: string): Agent | null {
  return inRun(runForWorkstream(workstreamId), () => boundAgentForWorkstream(workstreamId));
}

function activeRunForPrime(conversationId: string): Run | null {
  for (const owner of runs.values()) if (owner.primeConversationId === conversationId) return owner;
  return null;
}

export function endedWorkerNotice(conversationId: string | null | undefined): string | null {
  if (!conversationId) return null;
  const agent = boundAgentAnywhere(conversationId) ?? dormantAgentForConversation(conversationId)?.agent ?? null;
  if (!agent || agent.info.role !== 'worker' || !isOver(agent.info.state) || agent.info.revivable) return null;
  return (
    `WORKER_ENDED: ${agent.info.id} has already ${agent.info.state === 'finished' ? 'finished' : 'ended'} in this run` +
    `${agent.info.result ? ` (${agent.info.result.slice(0, 200)})` : ''}. Nothing was run. Stop working and stop ` +
    'calling tools: the prime agent is not waiting for anything else from this chat, and anything you do here now is ' +
    'work nobody asked for.'
  );
}

export function endedWorkerNoticeForWorkstream(
  workstreamId: string | null | undefined,
): string | null {
  if (!workstreamId) return null;
  const agent =
    boundAgentForWorkstreamAnywhere(workstreamId) ??
    dormantAgentForWorkstream(workstreamId)?.agent ??
    null;
  if (
    !agent ||
    agent.info.role !== 'worker' ||
    !isOver(agent.info.state) ||
    agent.info.revivable
  )
    return null;
  return (
    `WORKER_ENDED: nothing was run. ${agent.info.state === 'finished'
      ? 'You called finish when this chat was already too large for the app to reopen, so no tool will run from it again.'
      : `The app stopped driving this chat (${(agent.info.result ?? 'no reason recorded').slice(0, 200)}) and told the prime this worker will not report.`} ` +
    'Files you changed stay in the repository, where the prime can see them. End your turn with a plain reply saying ' +
    'where you stopped and anything left unsaid.'
  );
}

export function sleepSilentDetachedWorkers(now = Date.now()): FinishResult[] {
  const out: FinishResult[] = [];
  for (const owner of [...runs.values()]) {
    for (const agent of [...owner.agents.values()]) {
      if (agent.info.role !== 'worker' || agent.info.state !== 'detached') continue;
      const since = Math.max(agent.info.detachedAt ?? 0, agent.info.lastSeenAt ?? 0, livenessFloor);
      if (now - since < DETACHED_SILENCE_MS) continue;
      const outcome = inRun(owner, () =>
        sleepAgent(
          agent,
          'Its ChatGPT chat was closed and it has neither called a tool nor reappeared since, so this app can no longer ' +
            'see what it is doing.'
        )
      );
      if (outcome) out.push({ ...outcome, runId: owner.runId });
    }
  }
  return out;
}

const transferExpired = (transfer: { at: number; frozen: boolean }): boolean =>
  !transfer.frozen && Date.now() - transfer.at > TRANSFER_TTL_MS;

export function beginPrimeTransfer(conversationId: string): boolean {
  const active = activeRunForPrime(conversationId);
  if (active) {
    active.transfer = { from: conversationId, at: Date.now(), frozen: false };
    return true;
  }
  const dormant = dormantRunForPrime(conversationId);
  if (!dormant) return false;
  dormant.transfer = { from: conversationId, at: Date.now(), frozen: false };
  return true;
}

export function cancelPrimeTransfer(conversationId: string): void {
  for (const owner of runs.values()) if (owner.transfer?.from === conversationId) owner.transfer = null;
  const dormant = dormantRunForPrime(conversationId);
  if (dormant?.transfer?.from === conversationId) dormant.transfer = null;
}

export function freezePrimeTransfer(fromConversationId: string): 'absent' | 'unavailable' | 'frozen' {
  const owner = activeRunForPrime(fromConversationId) ?? dormantRunForPrime(fromConversationId);
  if (!owner) return 'absent';
  const transfer = owner.transfer;
  if (!transfer || transfer.from !== fromConversationId || transferExpired(transfer)) return 'unavailable';
  if (!owner.agents.has(PRIME_ID)) return 'unavailable';
  transfer.frozen = true;
  return 'frozen';
}

export function thawPrimeTransfer(fromConversationId: string): void {
  const active = activeRunForPrime(fromConversationId);
  if (active?.transfer?.from === fromConversationId) {
    active.transfer.frozen = false;
    active.transfer.at = Date.now();
    return;
  }
  const dormant = dormantRunForPrime(fromConversationId);
  if (!dormant?.transfer || dormant.transfer.from !== fromConversationId) return;
  dormant.transfer.frozen = false;
  dormant.transfer.at = Date.now();
}

export function commitPrimeTransfer(fromConversationId: string, toConversationId: string): boolean {
  if (!fromConversationId || !toConversationId || fromConversationId === toConversationId) return false;
  const active = activeRunForPrime(fromConversationId);
  if (active && active.transfer?.from === fromConversationId) {
    const prime = active.agents.get(PRIME_ID);
    if (!prime || conversationOwnedOutside(active.agents, fromConversationId, toConversationId)) return false;
    active.primeConversationId = toConversationId;
    prime.info.conversationId = toConversationId;
    active.transfer = null;
    logInfo(`multi-agent: prime moved from conversation ${fromConversationId} to ${toConversationId}`);
    changed();
    return true;
  }

  const dormant = dormantRunForPrime(fromConversationId);
  if (!dormant?.transfer || dormant.transfer.from !== fromConversationId) return false;
  const prime = dormant.agents.get(PRIME_ID);
  if (!prime || conversationOwnedOutside(dormant.agents, fromConversationId, toConversationId)) return false;
  dormant.primeConversationId = toConversationId;
  prime.info.conversationId = toConversationId;
  dormant.transfer = null;
  dormantRuns.set(dormant.primeWorkstreamId, dormant);
  logInfo(`multi-agent: dormant worker history moved from conversation ${fromConversationId} to ${toConversationId}`);
  changed();
  return true;
}

function conversationOwnedOutside(ownerAgents: Map<string, Agent>, fromConversationId: string, toConversationId: string): boolean {
  if (toConversationId === fromConversationId) return false;
  for (const owner of runs.values()) {
    if (owner.agents === ownerAgents) continue;
    if (owner.primeConversationId === toConversationId) return true;
    if ([...owner.agents.values()].some((agent) => agent.info.conversationId === toConversationId)) return true;
  }
  for (const dormant of dormantRuns.values()) {
    if (dormant.agents === ownerAgents) continue;
    if ([...dormant.agents.values()].some((agent) => agent.info.conversationId === toConversationId)) return true;
  }
  return [...ownerAgents.values()].some(
    (agent) => agent.info.id !== PRIME_ID && agent.info.conversationId === toConversationId
  );
}

export function dormantWorkerNotice(conversationId: string | null | undefined): string | null {
  const found = dormantAgentForConversation(conversationId);
  const agent = found?.agent ?? null;
  if (!agent || agent.info.role !== 'worker') return null;
  if (isOver(agent.info.state)) {
    return (
      `WORKER_ENDED: ${agent.info.id} remains part of its prime's dormant worker history but is ${agent.info.state} and cannot act again. ` +
      'Nothing was run. Stop working and return to the prime conversation.'
    );
  }
  if (agent.info.state !== 'sleeping' || !agent.info.revivable) return null;
  return (
    `WORKER_SLEEPING: ${agent.info.id} belongs to the dormant worker history owned by its prime conversation. ` +
    'Nothing was run. Stay stopped until that prime sends a new agents message into this exact chat.'
  );
}

export function workerWorkstreamsOf(primeWorkstreamId: string): string[] {
  const ids: string[] = [];
  for (const owner of [...runs.values(), ...dormantRuns.values()]) {
    if (owner.primeWorkstreamId !== primeWorkstreamId) continue;
    for (const agent of owner.agents.values())
      if (agent.info.role === 'worker' && agent.info.workstreamId) ids.push(agent.info.workstreamId);
  }
  return ids;
}

export function workerOwnsWorkstream(workstreamId: string): boolean {
  for (const run of runs.values())
    for (const agent of run.agents.values())
      if (agent.info.role === 'worker' && agent.info.workstreamId === workstreamId) return true;
  for (const dormant of dormantRuns.values())
    for (const agent of dormant.agents.values())
      if (agent.info.role === 'worker' && agent.info.workstreamId === workstreamId) return true;
  return false;
}

export function workerStateForWorkstream(workstreamId: string): AgentState | null {
  for (const owner of [...runs.values(), ...dormantRuns.values()])
    for (const agent of owner.agents.values())
      if (agent.info.role === 'worker' && agent.info.workstreamId === workstreamId)
        return agent.info.state;
  return null;
}

export function promoteWorkerConversation(from: string, to: string): boolean {
  if (!/^(?:WEB|local-chatgpt):/i.test(from) || !to || from === to) return false;
  const matches = [...runs.values(), ...dormantRuns.values()]
    .flatMap((owner) => [...owner.agents.values()])
    .filter((agent) => agent.info.role === 'worker' && agent.info.conversationId === from);
  if (matches.length !== 1 || boundAgentAnywhere(to) || dormantAgentForConversation(to)) return false;
  matches[0]!.info.conversationId = to;
  changed();
  return true;
}

export function failUnroutableSleepingWorkers(): number {
  let failed = 0;
  for (const owner of [...runs.values(), ...dormantRuns.values()]) {
    const prime = owner.agents.get(PRIME_ID);
    if (!prime) continue;
    for (const agent of owner.agents.values()) {
      if (
        agent.info.role !== 'worker' ||
        agent.info.state !== 'sleeping' ||
        !/^(?:WEB|local-chatgpt):/i.test(agent.info.conversationId ?? '')
      ) continue;
      agent.info.state = 'failed';
      agent.info.revivable = false;
      agent.info.finishedAt = Date.now();
      agent.info.result = 'The browser never reported a durable conversation for this worker.';
      const pending = agent.queue.filter((message) => message.ackedAt === null).length;
      recount(agent);
      prime.queue.push(newMessage(
        agent,
        prime,
        `[${agent.info.id} failed] Its chat never gained a durable conversation address, so it cannot be reopened. ` +
          `${pending} undelivered message${pending === 1 ? '' : 's'} remain in its durable history. ` +
          'Spawn a replacement for any unfinished work.',
      ));
      failed++;
    }
    recount(prime);
  }
  if (failed > 0) changed();
  return failed;
}

export function expireSleepingWorkers(
  now = Date.now(),
  hasInFlightCall: (workstreamId: string) => boolean = () => false,
): number {
  let expired = 0;
  for (const owner of [...runs.values(), ...dormantRuns.values()]) {
    const prime = owner.agents.get(PRIME_ID);
    if (!prime) continue;
    for (const agent of owner.agents.values()) {
      if (agent.info.role !== 'worker' || agent.info.state !== 'sleeping') continue;
      const sleptAt = agent.info.sleptAt;
      if (sleptAt === null || now - sleptAt < WORKER_SLEEP_RETENTION_MS) continue;
      if (hasInFlightCall(agent.info.workstreamId)) continue;
      const pending = agent.queue.filter((message) => message.ackedAt === null).length;
      agent.info.state = 'finished';
      agent.info.revivable = false;
      agent.info.finishedAt = now;
      recount(agent);
      prime.queue.push(newMessage(
        agent, prime,
        `[${agent.info.id} retired] It slept for more than one hour, so this app no longer wakes it; its result stays as it reported it` +
          `${pending > 0 ? `, and ${pending} message${pending === 1 ? '' : 's'} to it stayed undelivered` : ''}. ` +
          `Its result: ${(agent.info.result ?? 'none reported').slice(0, 600)}`,
      ));
      expired++;
    }
    recount(prime);
  }
  if (expired > 0) changed();
  return expired;
}

export function workerEndedForWorkstream(workstreamId: string): boolean {
  for (const owner of [...runs.values(), ...dormantRuns.values()])
    for (const agent of owner.agents.values())
      if (agent.info.role === 'worker' && agent.info.workstreamId === workstreamId)
        return isOver(agent.info.state) && agent.info.revivable !== true;
  return false;
}

export function dormantWorkerNoticeForWorkstream(
  workstreamId: string | null | undefined,
): string | null {
  const found = dormantAgentForWorkstream(workstreamId);
  const agent = found?.agent ?? null;
  if (!agent || agent.info.role !== 'worker') return null;
  if (isOver(agent.info.state)) {
    return (
      'WORKER_ENDED: nothing was run, and no tool will run from this chat again: the app can no longer reopen or ' +
        'drive it. Files you changed stay in the repository. End your turn with a plain reply saying where you ' +
        'stopped and anything left unsaid.'
    );
  }
  if (agent.info.state !== 'sleeping' || !agent.info.revivable) return null;
  return (
    'WORKER_SLEEPING: nothing was run. Your prime\'s workers are parked, so tools from this chat are refused until it ' +
      'sends you new work, which arrives as a message in this chat. End your turn with a plain reply saying where ' +
      'you stopped.'
  );
}

export function hasDormantWorkerLeases(): boolean {
  for (const dormant of dormantRuns.values()) {
    if (
      [...dormant.agents.values()].some(
        (agent) => agent.info.role === 'worker' && Boolean(agent.info.conversationId)
      )
    ) {
      return true;
    }
  }
  return false;
}

export function repairPrimeConversationAfterRecovery(
  fromConversationId: string,
  toConversationId: string
): boolean {
  if (!fromConversationId || !toConversationId || fromConversationId === toConversationId) return false;

  const active = activeRunForPrime(toConversationId) ?? activeRunForPrime(fromConversationId);
  if (active) {
    const prime = active.agents.get(PRIME_ID);
    if (prime && active.primeConversationId === toConversationId && prime.info.conversationId === toConversationId) return true;
    if (prime && active.primeConversationId === fromConversationId && prime.info.conversationId === fromConversationId) {
      if (conversationOwnedOutside(active.agents, fromConversationId, toConversationId)) return false;
      active.primeConversationId = toConversationId;
      prime.info.conversationId = toConversationId;
      if (active.transfer?.from === fromConversationId) active.transfer = null;
      logInfo(
        `multi-agent: recovery repaired prime from conversation ${fromConversationId} to ${toConversationId} after durable session commit`
      );
      changed();
      return true;
    }
  }

  const already = dormantRunForPrime(toConversationId);
  if (already?.agents.get(PRIME_ID)?.info.conversationId === toConversationId) return true;
  const dormant = dormantRunForPrime(fromConversationId);
  const prime = dormant?.agents.get(PRIME_ID);
  if (!dormant || !prime || prime.info.conversationId !== fromConversationId) return false;
  if (conversationOwnedOutside(dormant.agents, fromConversationId, toConversationId)) return false;
  dormant.primeConversationId = toConversationId;
  prime.info.conversationId = toConversationId;
  dormant.transfer = null;
  dormantRuns.set(dormant.primeWorkstreamId, dormant);
  logInfo(
    `multi-agent: recovery repaired dormant worker ownership from conversation ${fromConversationId} to ${toConversationId}`
  );
  changed();
  return true;
}

function stateForAgents(agents: Map<string, Agent>, running: boolean, retainedHistory = !running): SwarmState {
  const list = [...agents.values()]
    .filter((agent) => !unpublishedAgents.has(agent))
    .map((agent) => ({ ...agent.info }));
  list.sort((a, b) => (a.role === b.role ? a.id.localeCompare(b.id) : a.role === 'prime' ? -1 : 1));
  return {
    enabled: getConfig().multiAgent.enabled,
    running,
    retainedHistory,
    agents: list
  };
}

export function swarmState(): SwarmState {
  const visible = [...runs.values()].filter((owner) => unpublishedRun !== owner);
  return {
    enabled: getConfig().multiAgent.enabled,
    running: visible.length > 0,
    retainedHistory: dormantRuns.size > 0,
    agents: visible.flatMap((owner) => stateForAgents(owner.agents, true).agents)
  };
}

export function liveAgentConversations(): string[] {
  const live = new Set<string>();
  for (const owner of runs.values()) {
    live.add(owner.primeConversationId);
    for (const agent of owner.agents.values()) {
      const { state, conversationId } = agent.info;
      if (conversationId && (state === 'active' || state === 'detached' || state === 'waking'))
        live.add(conversationId);
    }
  }
  return [...live].filter(Boolean);
}

export function agentConversation(id: string, runId?: string | null): string | null {
  return runForAgentId(id, runId)?.agents.get(id)?.info.conversationId ?? null;
}

export function agentForConversation(conversationId: string): string | null {
  const owner = runForConversation(conversationId);
  if (!owner) return null;
  if (conversationId === owner.primeConversationId) return PRIME_ID;
  for (const agent of owner.agents.values()) {
    if (agent.info.conversationId === conversationId) return agent.info.id;
  }
  return null;
}

export function agentForOwnedConversation(conversationId: string): string | null {
  return agentInfoForOwnedConversation(conversationId)?.id ?? null;
}

export function agentInfoForOwnedConversation(conversationId: string): AgentInfo | null {
  const active = inRun(runForConversation(conversationId), () => agentForConversationId(conversationId));
  if (active) return { ...active.info };
  const dormant = dormantAgentForConversation(conversationId)?.agent ?? null;
  return dormant ? { ...dormant.info } : null;
}

export function workerAwaitsChat(id: string): boolean {
  const agent = runForAgentId(id)?.agents.get(id) ??
    [...dormantRuns.values()].map((dormant) => dormant.agents.get(id)).find((entry) => entry !== undefined);
  return agent !== undefined && agent.info.role === 'worker' && agent.info.conversationId === null && !isOver(agent.info.state);
}

export function bindConversation(id: string, conversationId: string, runId?: string | null): boolean {
  const owner = runForAgentId(id, runId);
  const agent = owner?.agents.get(id);
  if (owner && agent && agent.info.role === 'worker' && !isOver(agent.info.state))
    return inRun(owner, () => activateWorker(agent, conversationId));
  const parked = [...dormantRuns.values()].map((dormant) => dormant.agents.get(id)).find((entry) => entry !== undefined);
  if (!parked || parked.info.role !== 'worker' || isOver(parked.info.state)) return false;
  if (parked.info.conversationId === conversationId) return true;
  if (!bindWorkerConversation(parked, conversationId)) return false;
  logInfo(`multi-agent: ${parked.info.id} reported before its chat's receipt came; its chat is ${conversationId}`);
  changed();
  return true;
}

function activateWorker(agent: Agent, conversationId: string): boolean {
  const wasBound = agent.info.conversationId !== null;
  if (!bindWorkerConversation(agent, conversationId)) return false;
  let mutated = !wasBound;
  if (agent.info.state === 'invited') {
    agent.info.state = 'active';
    agent.info.activatedAt = Date.now();
    logInfo(`multi-agent: ${agent.info.id} is active in conversation ${conversationId}`);
    mutated = true;
  }
  if (mutated) changed();
  return true;
}

function bindWorkerConversation(agent: Agent, conversationId: string): boolean {
  if (!conversationId) return false;
  if (agent.info.conversationId === conversationId) return true;
  if (agent.info.conversationId) {
    logWarn(
      `multi-agent: refused to move ${agent.info.id} from conversation ${agent.info.conversationId} to ${conversationId}`
    );
    return false;
  }
  const taken = boundAgentAnywhere(conversationId);
  if (taken && taken !== agent) {
    logWarn(
      `multi-agent: refused to bind ${agent.info.id} to conversation ${conversationId}, already held by ${taken.info.id}`
    );
    return false;
  }
  const dormantTaken = dormantAgentForConversation(conversationId);
  if (dormantTaken) {
    logWarn(
      `multi-agent: refused to bind ${agent.info.id} to conversation ${conversationId}, already owned by dormant ${dormantTaken.agent.info.id}`
    );
    return false;
  }
  agent.info.conversationId = conversationId;
  return true;
}

export function resetSwarm(): void {
  const reason = 'the run was cleared in the app';
  for (const owner of [...runs.values()]) inRun(owner, () => endRun(reason));
  const retiredAt = Date.now();
  let retiredDormant = false;
  for (const dormant of dormantRuns.values()) {
    for (const agent of dormant.agents.values()) {
      if (agent.info.role !== 'worker') continue;
      retiredWorkers.set(agent.info.workstreamId, {
        id: agent.info.id,
        workstreamId: agent.info.workstreamId,
        conversationId: agent.info.conversationId,
        reason,
        retiredAt
      });
      retiredDormant = true;
    }
  }
  dormantRuns.clear();
  if (retiredDormant) retiredPersist?.();
  changed();
}

export function pauseSwarmForDisable(reason = 'multi-agent mode was turned off'): boolean {
  const spawnStage = activeSpawnStage;
  if (spawnStage) settleSpawnStage(spawnStage, false);
  if (runs.size === 0) {
    changed();
    return false;
  }
  let parked = false;
  for (const owner of [...runs.values()]) {
    if (inRun(owner, () => pauseScopedRunForDisable(reason))) parked = true;
  }
  return parked;
}

function pauseScopedRunForDisable(reason: string): boolean {
  if (!run) return false;

  const now = Date.now();
  for (const agent of run.agents.values()) {
    if (agent.info.role !== 'worker' || hasStopped(agent.info.state)) continue;
    if (!agent.info.conversationId) {
      agent.info.state = 'failed';
      agent.info.finishedAt = now;
      agent.info.sleptAt = null;
      agent.info.detachedAt = null;
      agent.info.revivable = false;
      agent.info.result = reason.slice(0, MAX_MESSAGE_CHARS);
      agent.queue = [];
      recount(agent);
      continue;
    }

    const terminal = ceilingCrossed(agent.info);
    agent.info.state = terminal ? 'finished' : 'sleeping';
    agent.info.sleptAt = now;
    agent.info.finishedAt = terminal ? now : null;
    agent.info.detachedAt = null;
    agent.info.revivable = !terminal;
    recount(agent);
  }

  return parkRun(reason);
}

export interface ClearResult {
  cleared: 'run' | 'worker' | 'none';
  report: AgentMessage | null;
  reason: string;
  runId?: string;
}

export function clearAgent(id: string, workstreamId?: string | null): ClearResult {
  let owner: Run | null;
  if (workstreamId) owner = runForWorkstream(workstreamId);
  else if (id === PRIME_ID) {
    if (runs.size > 1) {
      return { cleared: 'none', report: null, reason: 'more than one prime has a run; say which workstream to clear' };
    }
    owner = [...runs.values()][0] ?? null;
  } else owner = runForAgentId(id);
  const outcome = inRun(owner, () => clearScopedAgent(id));
  return owner && outcome.cleared !== 'none' ? { ...outcome, runId: owner.runId } : outcome;
}

function clearScopedAgent(id: string): ClearResult {
  if (id === PRIME_ID) {
    if (!run) return { cleared: 'none', report: null, reason: 'there is no run to clear' };
    const reason = 'the run was cleared in the app';
    endRun(reason);
    changed();
    return { cleared: 'run', report: null, reason };
  }
  const agent = run?.agents.get(id);
  if (!agent) return { cleared: 'none', report: null, reason: `${id} is not part of this run` };
  if (isOver(agent.info.state)) return { cleared: 'none', report: null, reason: `${id} has already ended` };

  const reason = 'the user cleared this worker in the app';
  const outcome = failScopedAgent(
    id,
    reason,
    `[${id} cleared] The user ended this worker from the app. It will not report and cannot be messaged. Carry on ` +
      'without it, or spawn a replacement worker if the work still needs doing.',
    {}
  );
  return { cleared: 'worker', report: outcome?.report ?? null, reason };
}

export interface RetiredWorkersSnapshot {
  version: 2;
  savedAt: number;
  workers: RetiredChat[];
}

export function snapshotRetiredWorkers(): RetiredWorkersSnapshot {
  pruneRetiredWorkers();
  return { version: 2, savedAt: Date.now(), workers: [...retiredWorkers.values()].map((worker) => ({ ...worker })) };
}

export function restoreRetiredWorkers(snapshot: RetiredWorkersSnapshot | null): void {
  retiredWorkers.clear();
  if (!snapshot || snapshot.version !== 2 || !Array.isArray(snapshot.workers)) return;
  const cutoff = Date.now() - RETIRED_WORKER_TTL_MS;
  for (const worker of snapshot.workers) {
    if (
      !worker ||
      typeof worker.id !== 'string' ||
      typeof worker.workstreamId !== 'string' ||
      !worker.workstreamId ||
      (worker.conversationId !== null &&
        typeof worker.conversationId !== 'string') ||
      typeof worker.reason !== 'string' ||
      !Number.isFinite(worker.retiredAt) ||
      worker.retiredAt < cutoff
    ) {
      continue;
    }
    retiredWorkers.set(worker.workstreamId, { ...worker });
  }
}

interface SerializedAgent {
  info: AgentInfo;
  queue: AgentMessage[];
}

interface DormantRunSnapshot {
  primeWorkstreamId: string;
  primeConversationId: string;
  startedAt: number;
  parkedAt: number;
  agents: SerializedAgent[];
}

interface ActiveRunSnapshot {
  runId: string;
  primeWorkstreamId: string;
  primeConversationId: string;
  startedAt: number;
  agents: SerializedAgent[];
}

export interface SwarmSnapshot {
  version: 7;
  savedAt: number;
  runs: ActiveRunSnapshot[];
  dormantRuns?: DormantRunSnapshot[];
}

interface SwarmSnapshotV6 {
  version: 6;
  savedAt: number;
  runId: string | null;
  primeWorkstreamId: string | null;
  primeConversationId: string | null;
  startedAt: number | null;
  agents: SerializedAgent[];
  dormantRuns?: DormantRunSnapshot[];
}

export function snapshotSwarm(): SwarmSnapshot | null {
  return buildSwarmSnapshot(false);
}

function snapshotSwarmIncludingUnpublished(): SwarmSnapshot | null {
  return buildSwarmSnapshot(true);
}

function buildSwarmSnapshot(includeUnpublished: boolean): SwarmSnapshot | null {
  const active = [...runs.values()].filter((owner) => includeUnpublished || unpublishedRun !== owner);
  const dormant = [...dormantRuns.values()];
  if (active.length === 0 && dormant.length === 0) return null;
  return {
    version: 7,
    savedAt: Date.now(),
    runs: active.map((owner) => ({
      runId: owner.runId,
      primeWorkstreamId: owner.primeWorkstreamId,
      primeConversationId: owner.primeConversationId,
      startedAt: owner.startedAt,
      agents: serializeAgents(owner.agents, includeUnpublished)
    })),
    dormantRuns: dormant.map((history) => ({
      primeWorkstreamId: history.primeWorkstreamId,
      primeConversationId: history.primeConversationId,
      startedAt: history.startedAt,
      parkedAt: history.parkedAt,
      agents: serializeAgents(history.agents, includeUnpublished)
    }))
  };
}

function serializeAgents(agents: Map<string, Agent>, includeUnpublished: boolean): SerializedAgent[] {
  const stagedFinishes =
    includeUnpublished
      ? [...activeFinishStages.values()].filter((stage) => !stage.settled && stage.run.agents === agents)
      : [];
  return [...agents.values()]
    .filter((agent) => includeUnpublished || !unpublishedAgents.has(agent))
    .map((agent) => {
      const finish = includeUnpublished ? activeFinishStages.get(agent) : undefined;
      const info =
        finish && !finish.settled && finish.run.agents === agents
          ? {
              ...agent.info,
              state: finish.info.state,
              finishedAt: finish.info.finishedAt,
              sleptAt: finish.info.sleptAt,
              result: finish.info.result,
              revivable: finish.info.revivable
            }
          : { ...agent.info };
      const finishAcknowledged =
        includeUnpublished && finish && !finish.settled && finish.run.agents === agents
          ? new Set(finish.acknowledgedMessageIds)
          : null;
      if (finishAcknowledged && finishAcknowledged.size > 0) {
        const newlyDelivered = agent.queue.filter(
          (message) => message.ackedAt === null && finishAcknowledged.has(message.id)
        ).length;
        info.delivered += newlyDelivered;
      }
      const queue = agent.queue
        .filter(
          (message) =>
            message.ackedAt === null &&
            (!finishAcknowledged || !finishAcknowledged.has(message.id)) &&
            (includeUnpublished || !unpublishedMessages.has(message))
        )
        .map((message) => ({ ...message }));
      if (finishAcknowledged) {
        info.pending = queue.length;
        info.awaitingAck = queue.filter((message) => message.offeredAt !== null).length;
      }
      if (includeUnpublished && agent.info.id === PRIME_ID) {
        queue.push(...stagedFinishes.map((stage) => ({ ...stage.report })));
      }
      return { info, queue };
    });
}

export function restoreSwarm(stored: SwarmSnapshot | SwarmSnapshotV6 | null): void {
  run = null;
  runs.clear();
  dormantRuns.clear();
  unpublishedRun = null;
  activeSpawnStage = null;
  activeFinishStages.clear();
  criticalMutationRevision = 0;
  persistedCriticalRevision = 0;
  criticalPersistFlight = null;
  if (!stored) return;
  if (stored.version !== 6 && stored.version !== 7) {
    logInfo(
      'multi-agent: discarded a legacy conversation-owned swarm snapshot — spawn again under claimed workstream identity.',
    );
    return;
  }
  const snapshot = stored.version === 7 ? stored : migrateSwarmSnapshotV6(stored);
  if (!snapshot) return;
  let repaired = stored.version === 6;
  const occupiedWorkstreams = new Set<string>();
  const occupiedConversations = new Set<string>();

  const acceptOwner = (
    primeWorkstreamId: string,
    primeConversationId: string,
    agents: Map<string, Agent>,
  ): boolean => {
    const prime = agents.get(PRIME_ID);
    if (
      !prime ||
      prime.info.role !== 'prime' ||
      prime.info.workstreamId !== primeWorkstreamId ||
      prime.info.conversationId !== primeConversationId
    )
      return false;
    const localWorkstreams = new Set<string>();
    const localConversations = new Set<string>();
    for (const agent of agents.values()) {
      if (
        !agent.info.workstreamId ||
        localWorkstreams.has(agent.info.workstreamId) ||
        occupiedWorkstreams.has(agent.info.workstreamId)
      )
        return false;
      localWorkstreams.add(agent.info.workstreamId);
      if (!agent.info.conversationId) continue;
      if (
        localConversations.has(agent.info.conversationId) ||
        occupiedConversations.has(agent.info.conversationId)
      )
        return false;
      localConversations.add(agent.info.conversationId);
    }
    for (const workstreamId of localWorkstreams)
      occupiedWorkstreams.add(workstreamId);
    for (const conversationId of localConversations)
      occupiedConversations.add(conversationId);
    return true;
  };

  if (Array.isArray(snapshot.dormantRuns)) {
    for (const saved of snapshot.dormantRuns) {
      if (
        !saved ||
        typeof saved.primeWorkstreamId !== 'string' ||
        !saved.primeWorkstreamId ||
        typeof saved.primeConversationId !== 'string' ||
        !saved.primeConversationId ||
        !Array.isArray(saved.agents)
      ) {
        repaired = true;
        continue;
      }
      const restored = deserializeAgents(saved.agents, snapshot.savedAt);
      repaired ||= restored.repaired;
      if ([...restored.agents.values()].some((agent) => agent.info.role === 'worker' && occupiesSlot(agent.info.state))) {
        repaired = true;
        logWarn(`multi-agent: discarded invalid dormant history for ${saved.primeConversationId} with a live worker`);
        continue;
      }
      if (
        !acceptOwner(
          saved.primeWorkstreamId,
          saved.primeConversationId,
          restored.agents,
        )
      ) {
        repaired = true;
        logWarn(
          `multi-agent: discarded conflicting dormant history for workstream ${saved.primeWorkstreamId}`,
        );
        continue;
      }
      dormantRuns.set(saved.primeWorkstreamId, {
        primeWorkstreamId: saved.primeWorkstreamId,
        primeConversationId: saved.primeConversationId,
        startedAt: Number.isFinite(saved.startedAt) ? saved.startedAt : snapshot.savedAt || Date.now(),
        parkedAt: Number.isFinite(saved.parkedAt) ? saved.parkedAt : snapshot.savedAt || Date.now(),
        agents: restored.agents,
        transfer: null
      });
    }
  }

  const savedRuns: unknown[] = Array.isArray(snapshot.runs) ? snapshot.runs : [];
  if (!Array.isArray(snapshot.runs)) repaired = true;
  for (const entry of savedRuns) {
    const saved = entry as Partial<ActiveRunSnapshot> | null;
    if (
      !saved ||
      typeof saved.primeWorkstreamId !== 'string' ||
      !saved.primeWorkstreamId ||
      typeof saved.primeConversationId !== 'string' ||
      !saved.primeConversationId ||
      typeof saved.runId !== 'string' ||
      !saved.runId ||
      !Array.isArray(saved.agents) ||
      runs.has(saved.primeWorkstreamId) ||
      dormantRuns.has(saved.primeWorkstreamId)
    ) {
      repaired = true;
      logWarn('multi-agent: discarded a malformed or duplicate active run from the swarm snapshot');
      continue;
    }
    const primeWorkstreamId = saved.primeWorkstreamId;
    const primeConversationId = saved.primeConversationId;
    const restored = deserializeAgents(saved.agents, snapshot.savedAt);
    repaired ||= restored.repaired;
    if (!acceptOwner(primeWorkstreamId, primeConversationId, restored.agents)) {
      logWarn(
        `multi-agent: discarded active run for workstream ${primeWorkstreamId} because its ownership conflicted`,
      );
      repaired = true;
      continue;
    }
    const restoredRunId =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(saved.runId) &&
      !runById(saved.runId)
        ? saved.runId
        : randomUUID();
    if (restoredRunId !== saved.runId) {
      repaired = true;
      logWarn('multi-agent: re-keyed a restored run whose incarnation id was not a unique full UUID');
    }
    runs.set(primeWorkstreamId, {
      runId: restoredRunId,
      primeWorkstreamId,
      primeConversationId,
      startedAt: Number.isFinite(saved.startedAt) ? (saved.startedAt as number) : snapshot.savedAt || Date.now(),
      agents: restored.agents,
      transfer: null,
      primeGoneAt: null
    });
  }

  livenessFloor = Date.now();

  const restoredActive = [...runs.values()].map((owner) => owner.runId);
  for (const owner of [...runs.values()]) {
    if (slotHolders(owner).length > 0) continue;
    inRun(owner, () => parkRun('restart recovered an active incarnation with no slot-holding workers'));
    repaired = true;
  }
  if (repaired) changed();

  const stranded = pendingWorkerSpawns();
  if (stranded.length > 0 && spawnRequest) {
    spawnRequest(stranded);
    logInfo(`multi-agent: re-requested ${stranded.length} worker chat(s) that were unbound at the restart`);
  }
  const pending = [...runs.values()]
    .flatMap((owner) => [...owner.agents.values()])
    .reduce((sum, agent) => sum + agent.info.pending, 0);
  logInfo(
    `multi-agent: restored ${restoredActive.length} active run(s)${restoredActive.length > 0 ? ` (${restoredActive.join(', ')})` : ''}, ${runs.size} still active after parking, with ${dormantRuns.size} dormant owner histor${dormantRuns.size === 1 ? 'y' : 'ies'} and ${pending} active undelivered message(s)`
  );
}

function migrateSwarmSnapshotV6(legacy: SwarmSnapshotV6): SwarmSnapshot | null {
  if (!Array.isArray(legacy.agents)) return null;
  const hasActive =
    typeof legacy.primeWorkstreamId === 'string' &&
    Boolean(legacy.primeWorkstreamId) &&
    typeof legacy.primeConversationId === 'string' &&
    Boolean(legacy.primeConversationId) &&
    typeof legacy.runId === 'string' &&
    Boolean(legacy.runId);
  logInfo('multi-agent: migrating a version-6 (single active run) swarm snapshot to per-prime runs');
  return {
    version: 7,
    savedAt: legacy.savedAt,
    runs: hasActive
      ? [
          {
            runId: legacy.runId as string,
            primeWorkstreamId: legacy.primeWorkstreamId as string,
            primeConversationId: legacy.primeConversationId as string,
            startedAt: Number.isFinite(legacy.startedAt) ? (legacy.startedAt as number) : legacy.savedAt || Date.now(),
            agents: legacy.agents
          }
        ]
      : [],
    ...(legacy.dormantRuns ? { dormantRuns: legacy.dormantRuns } : {})
  };
}

function deserializeAgents(entries: readonly SerializedAgent[], savedAt: number): { agents: Map<string, Agent>; repaired: boolean } {
  const agents = new Map<string, Agent>();
  let repaired = false;
  for (const entry of entries) {
    if (
      !entry?.info?.id ||
      agents.has(entry.info.id) ||
      typeof entry.info.workstreamId !== 'string' ||
      !entry.info.workstreamId
    ) {
      repaired = true;
      continue;
    }
    const agent: Agent = {
      info: {
        ...entry.info,
        sleptAt: typeof entry.info.sleptAt === 'number' ? entry.info.sleptAt : null,
        contextTokens: Number.isFinite(entry.info.contextTokens) ? entry.info.contextTokens : 0,
        lastRevivalCommandId:
          typeof entry.info.lastRevivalCommandId === 'string' && entry.info.lastRevivalCommandId
            ? entry.info.lastRevivalCommandId
            : null
      },
      queue: (Array.isArray(entry.queue) ? entry.queue : []).map((message) => ({
        ...message,
        offeredAt:
          message.offeredViaRevival === true && typeof message.offeredAt === 'number' && Number.isFinite(message.offeredAt)
            ? message.offeredAt
            : null,
        offeredOnFinish: message.offeredOnFinish ?? false,
        offeredViaRevival: message.offeredViaRevival === true
      }))
    };
    if (agent.info.role === 'worker') {
      if (agent.info.state === 'invited' && agent.info.conversationId) {
        agent.info.state = 'active';
        agent.info.activatedAt ??= savedAt || Date.now();
        agent.info.revivable = false;
        repaired = true;
        logWarn(`multi-agent: repaired restored ${agent.info.id} from bound/invited to active`);
      }
      if (agent.info.state === 'finished' && agent.info.revivable) {
        agent.info.revivable = false;
        repaired = true;
      }
      if (agent.info.state === 'waking' && !agent.info.conversationId) {
        agent.info.state = 'sleeping';
        agent.info.sleptAt ??= savedAt || Date.now();
        agent.info.revivable = false;
        repaired = true;
        logWarn(`multi-agent: restored ${agent.info.id} out of waking; it has no chat to be woken in`);
      }
      if (agent.info.state === 'sleeping' && (!agent.info.revivable || !agent.info.conversationId)) {
        agent.info.state = 'finished';
        agent.info.finishedAt ??= agent.info.sleptAt ?? (savedAt || Date.now());
        agent.info.revivable = false;
        repaired = true;
      }
    }
    recount(agent);
    agents.set(entry.info.id, agent);
  }
  return { agents, repaired };
}
