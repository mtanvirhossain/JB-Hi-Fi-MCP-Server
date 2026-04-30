import { normalizeText, pluralize, scoreLabel, toMermaidId, toSentenceList } from '../core/formatting.js';
import type { NormalizedWorkItem, ReleasePlanOptions, ReleaseScoreWeights, ReleaseSummary, WorkItemSource } from '../core/types.js';

const DEFAULT_DONE = ['done', 'closed', 'resolved', 'ready for release', 'released', 'qa done', 'uat done'];
const DEFAULT_BLOCKED = ['blocked', 'on hold', 'dependency', 'failed'];
const DEFAULT_TESTING = ['qa done', 'uat done', 'test complete', 'ready for release'];
const DEFAULT_CRITICAL = ['payment', 'checkout', 'order', 'inventory', 'pricing', 'promotion', 'refund', 'fulfilment'];
const DEFAULT_WEIGHTS: ReleaseScoreWeights = {
  doneWeight: 45,
  testingWeight: 20,
  blockedPenalty: 12,
  criticalPenalty: 8,
  untestedPenalty: 10,
  overduePenalty: 8,
  buildFailurePenalty: 10,
  deploymentFailurePenalty: 12,
};

function includesAny(value: string, candidates: string[]) {
  const normalized = normalizeText(value);
  return candidates.some((candidate) => normalized.includes(normalizeText(candidate)));
}

function classifyStatus(status: string, options: ReleasePlanOptions) {
  const doneStatuses = options.doneStatuses ?? DEFAULT_DONE;
  const blockedStatuses = options.blockedStatuses ?? DEFAULT_BLOCKED;

  if (includesAny(status, blockedStatuses)) {
    return 'blocked';
  }

  if (includesAny(status, doneStatuses)) {
    return 'done';
  }

  if (includesAny(status, ['progress', 'review', 'testing', 'uat', 'qa', 'implement', 'build'])) {
    return 'in-progress';
  }

  return 'pending';
}

function isTestingReady(item: NormalizedWorkItem, options: ReleasePlanOptions) {
  const testingSignals = options.testingSignals ?? DEFAULT_TESTING;
  const evidence = item.testingEvidence;
  if (evidence && (evidence.passCount > 0 || evidence.readyCount > 0)) {
    return true;
  }

  return item.testStatus === 'ready' || item.testStatus === 'complete'
    || includesAny(item.status, testingSignals)
    || item.labels.some((label) => includesAny(label, testingSignals));
}

function isCritical(item: NormalizedWorkItem, options: ReleasePlanOptions) {
  const criticalKeywords = options.criticalKeywords ?? DEFAULT_CRITICAL;
  const haystack = [item.title, item.type, ...item.components, ...item.labels].join(' ');
  return item.riskLevel === 'critical' || includesAny(haystack, criticalKeywords);
}

function isUntested(item: NormalizedWorkItem, options: ReleasePlanOptions) {
  const evidence = item.testingEvidence;
  if (evidence && (evidence.passCount > 0 || evidence.readyCount > 0 || evidence.inProgressCount > 0 || evidence.failCount > 0)) {
    return false;
  }

  return !isTestingReady(item, options) && item.testStatus !== 'complete';
}

function isPendingTesting(item: NormalizedWorkItem): boolean {
  const status = (item.testStatus ?? '').toLowerCase();
  const evidence = item.testingEvidence;

  if (status === 'not-started') return true;
  if (!evidence || (evidence.passCount === 0 && evidence.failCount === 0 && evidence.readyCount === 0 && evidence.inProgressCount === 0)) {
    if (status !== 'complete' && status !== 'ready') {
      return true;
    }
  }

  return false;
}

function isInTesting(item: NormalizedWorkItem): boolean {
  const status = (item.testStatus ?? '').toLowerCase();
  const evidence = item.testingEvidence;

  if (status === 'in-progress') return true;
  if (evidence && (evidence.inProgressCount > 0 || evidence.failCount > 0)) {
    return true;
  }
  if (evidence && evidence.readyCount > 0 && evidence.passCount === 0) {
    return true;
  }

  return false;
}

function isOverdue(item: NormalizedWorkItem, referenceDate: Date) {
  if (!item.dueDate) {
    return false;
  }

  const due = new Date(item.dueDate);
  return Number.isFinite(due.getTime()) && due.getTime() < referenceDate.getTime() && item.status.toLowerCase() !== 'done';
}

function summarizeOperationalFailures(options: ReleasePlanOptions) {
  const buildFailures = (options.healthSignal?.buildStatuses ?? []).filter((build) => {
    const status = normalizeText(build.status);
    const result = normalizeText(build.result ?? '');
    return status.includes('failed') || result.includes('failed') || result.includes('canceled');
  }).length;

  const deploymentFailures = (options.healthSignal?.deploymentStatuses ?? []).filter((deployment) => {
    const deploymentFailed = normalizeText(deployment.status).includes('failed');
    const environmentFailed = (deployment.environments ?? []).some((environment) => normalizeText(environment.status ?? '').includes('failed'));
    return deploymentFailed || environmentFailed;
  }).length;

  return { buildFailures, deploymentFailures };
}

function buildMermaid(title: string, summary: Pick<ReleaseSummary, 'done' | 'inProgress' | 'blocked' | 'pending'>) {
  return [
    'pie title ' + JSON.stringify(`${title} status mix`),
    `  "Done" : ${summary.done}`,
    `  "In Progress" : ${summary.inProgress}`,
    `  "Blocked" : ${summary.blocked}`,
    `  "Pending" : ${summary.pending}`,
  ].join('\n');
}

export function createReleaseSummary(
  source: WorkItemSource,
  title: string,
  items: NormalizedWorkItem[],
  options: ReleasePlanOptions = {},
): ReleaseSummary {
  const weights = { ...DEFAULT_WEIGHTS, ...(options.scoreWeights ?? {}) };
  const referenceDate = new Date(options.healthSignal?.referenceDate ?? Date.now());
  let done = 0;
  let inProgress = 0;
  let blocked = 0;
  let pending = 0;
  let testingReady = 0;

  const blockedItems: NormalizedWorkItem[] = [];
  const criticalItems: NormalizedWorkItem[] = [];
  const overdueItems: NormalizedWorkItem[] = [];
  const untestedItems: NormalizedWorkItem[] = [];
  const supportWatchItems: NormalizedWorkItem[] = [];
  const pendingTestingItems: NormalizedWorkItem[] = [];
  const inTestingItems: NormalizedWorkItem[] = [];
  const criticalPendingTesting: NormalizedWorkItem[] = [];
  const criticalInTesting: NormalizedWorkItem[] = [];
  const conflictedItems: NormalizedWorkItem[] = [];
  const highImpactItems: NormalizedWorkItem[] = [];
  const riskSummary = { critical: 0, high: 0, medium: 0, low: 0 };

  for (const item of items) {
    const state = classifyStatus(item.status, options);
    if (state === 'done') done += 1;
    if (state === 'in-progress') inProgress += 1;
    if (state === 'blocked') {
      blocked += 1;
      blockedItems.push(item);
    }
    if (state === 'pending') pending += 1;
    if (isTestingReady(item, options)) testingReady += 1;
    if (isCritical(item, options)) criticalItems.push(item);
    if (isUntested(item, options)) untestedItems.push(item);
    if (isOverdue(item, referenceDate)) overdueItems.push(item);

    if (isPendingTesting(item)) {
      pendingTestingItems.push(item);
      if (isCritical(item, options)) {
        criticalPendingTesting.push(item);
      }
    }

    if (isInTesting(item)) {
      inTestingItems.push(item);
      if (isCritical(item, options)) {
        criticalInTesting.push(item);
      }
    }

    if (item.testStatusConflict?.detected) {
      conflictedItems.push(item);
    }

    if (item.dependencyImpact && (item.dependencyImpact.blocksCount > 1 || item.dependencyImpact.blockedByCount > 0) && isCritical(item, options)) {
      highImpactItems.push(item);
    }

    if (item.riskLevel) {
      riskSummary[item.riskLevel] += 1;
    }
    if (isCritical(item, options) || state === 'blocked' || isUntested(item, options)) {
      supportWatchItems.push(item);
    }
  }

  const total = items.length;
  const { buildFailures, deploymentFailures } = summarizeOperationalFailures(options);

  const deliveryScore = total === 0 ? 0 : Math.round((done / total) * weights.doneWeight);
  const qualityScore = total === 0 ? 0 : Math.round((testingReady / total) * weights.testingWeight);
  
  const blockedPenalty = blocked * weights.blockedPenalty;
  const criticalPenalty = criticalItems.length * weights.criticalPenalty;
  const untestedPenalty = untestedItems.length * weights.untestedPenalty;
  const overduePenalty = overdueItems.length * weights.overduePenalty;
  const criticalTestingPenalty = (criticalPendingTesting.length * 6) + (criticalInTesting.length * 3);
  const buildFailurePenalty = buildFailures * weights.buildFailurePenalty;
  const deploymentFailurePenalty = deploymentFailures * weights.deploymentFailurePenalty;
  
  const riskPenalty = blockedPenalty + criticalPenalty + untestedPenalty + overduePenalty;
  const operationsPenalty = buildFailurePenalty + deploymentFailurePenalty;
  const readinessScore = Math.max(0, Math.min(100, deliveryScore + qualityScore - riskPenalty - criticalTestingPenalty - operationsPenalty + 35));
  
  const scoreExplanation = [
    `Delivery: +${deliveryScore} (${done}/${total} done)`,
    `Quality: +${qualityScore} (${testingReady}/${total} testing-ready)`,
    `Risk penalties: -${Math.round(riskPenalty)} (blocked: -${blockedPenalty}, critical: -${criticalPenalty}, untested: -${untestedPenalty}, overdue: -${overduePenalty})`,
    `Testing penalties: -${Math.round(criticalTestingPenalty)} (critical pending: -${criticalPendingTesting.length * 6}, critical in-testing: -${criticalInTesting.length * 3})`,
    `Operations penalties: -${Math.round(operationsPenalty)} (build failures: -${buildFailurePenalty}, deployment failures: -${deploymentFailurePenalty})`,
    `Base: +35`,
    `= ${readinessScore}%`,
  ].join(' | ');

  const estimatedDaysToReady = pendingTestingItems.length > 0 ? Math.ceil(pendingTestingItems.length / Math.max(1, inTestingItems.length || 1)) : 0;
  const estimatedReadyDate = estimatedDaysToReady > 0 ? new Date(Date.now() + estimatedDaysToReady * 24 * 60 * 60 * 1000).toDateString() : undefined;
  
  const nextActions: string[] = [];

  if (blocked > 0) {
    nextActions.push(`Resolve ${blocked} blocked ${pluralize(blocked, 'item')} before locking release scope.`);
  }

  if (conflictedItems.length > 0) {
    nextActions.push(`⚠️ **Conflict Alert**: ${conflictedItems.length} ${pluralize(conflictedItems.length, 'item')} have conflicting status vs. test evidence. Review and align immediately.`);
  }

  if (criticalPendingTesting.length > 0) {
    nextActions.push(`**URGENT**: ${criticalPendingTesting.length} critical ${pluralize(criticalPendingTesting.length, 'item')} awaiting testing. Prioritize immediately.`);
  } else if (criticalInTesting.length > 0) {
    nextActions.push(`Monitor ${criticalInTesting.length} critical ${pluralize(criticalInTesting.length, 'item')} currently in testing.`);
  }

  if (highImpactItems.length > 0) {
    nextActions.push(`🔗 **High-Impact Items**: ${highImpactItems.length} critical ${pluralize(highImpactItems.length, 'item')} block other features. Ensure extra validation.`);
  }

  if (pendingTestingItems.length > untestedItems.length / 2 && total > 5) {
    nextActions.push(`Large testing backlog: ${pendingTestingItems.length} tickets awaiting QA/UAT. Consider extending readiness window.`);
  }

  if (untestedItems.length > 0) {
    nextActions.push(`Close testing evidence on ${untestedItems.length} ${pluralize(untestedItems.length, 'item')} before sending final release comms.`);
  }
  if (overdueItems.length > 0) {
    nextActions.push(`Review ${overdueItems.length} overdue ${pluralize(overdueItems.length, 'item')} and confirm whether they stay in scope.`);
  }
  if (buildFailures > 0 || deploymentFailures > 0) {
    nextActions.push('Stabilize failing build or deployment signals before approving go-live.');
  }

  if (testingReady < Math.ceil(total * 0.6) && total > 0) {
    nextActions.push('Increase QA/UAT evidence before release comms are finalized.');
  }
  if (criticalItems.length > 0) {
    nextActions.push('Run focused smoke and regression on critical business flows first.');
  }
  if (nextActions.length === 0) {
    nextActions.push('Scope looks stable. Confirm rollback, smoke checks, and support coverage.');
  }

  const goNoGo = readinessScore >= 85 && blocked === 0 && buildFailures === 0 && deploymentFailures === 0 && criticalPendingTesting.length === 0 && conflictedItems.length === 0
    ? 'go'
    : readinessScore >= 65
      ? 'conditional'
      : 'no-go';

  return {
    title,
    source,
    total,
    done,
    inProgress,
    blocked,
    pending,
    testingReady,
    readinessScore,
    goNoGo,
    overdueItems,
    untestedItems,
    criticalItems,
    blockedItems,
    supportWatchItems,
    pendingTestingItems,
    inTestingItems,
    criticalPendingTesting,
    criticalInTesting,
    conflictedItems,
    highImpactItems,
    riskSummary,
    scoreBreakdown: {
      delivery: deliveryScore,
      quality: qualityScore,
      risk: Math.min(100, riskPenalty + criticalTestingPenalty),
      operations: Math.min(100, operationsPenalty),
      penaltyDetails: {
        blockedPenalty: Math.round(blockedPenalty),
        criticalPenalty: Math.round(criticalPenalty),
        untestedPenalty: Math.round(untestedPenalty),
        overduePenalty: Math.round(overduePenalty),
        criticalTestingPenalty: Math.round(criticalTestingPenalty),
        buildFailurePenalty: Math.round(buildFailurePenalty),
        deploymentFailurePenalty: Math.round(deploymentFailurePenalty),
      },
    },
    buildFailures,
    deploymentFailures,
    nextActions,
    mermaid: buildMermaid(title, { done, inProgress, blocked, pending }),
    scoreExplanation,
    estimatedReadyDate,
    trendIndicator: 'stable',
  };
}

export function releaseSummaryToText(summary: ReleaseSummary, items: NormalizedWorkItem[]) {
  const topBlocked = summary.blockedItems.slice(0, 5).map((item) => `${item.key} - ${item.title} (${item.status})`);
  const topCritical = summary.criticalItems.slice(0, 5).map((item) => `${item.key} - ${item.title}`);
  const topUntested = summary.untestedItems.slice(0, 5).map((item) => `${item.key} - ${item.title}`);
  const topOverdue = summary.overdueItems.slice(0, 5).map((item) => `${item.key} - ${item.title} (${item.dueDate})`);
  const topPendingTesting = summary.pendingTestingItems.slice(0, 8).map((item) => `${item.key} - ${item.title} [${item.status}]`);
  const topInTesting = summary.inTestingItems.slice(0, 8).map((item) => `${item.key} - ${item.title} [${item.status}]`);
  const topCriticalPending = summary.criticalPendingTesting.slice(0, 5).map((item) => `${item.key} - ${item.title}`);
  const topCriticalInTesting = summary.criticalInTesting.slice(0, 5).map((item) => `${item.key} - ${item.title}`);
  const topConflicted = summary.conflictedItems.slice(0, 3).map((item) => `${item.key} - ${item.title} (${item.testStatusConflict?.statusSays} vs evidence: ${item.testStatusConflict?.evidenceSays})`);
  const topHighImpact = summary.highImpactItems.slice(0, 5).map((item) => `${item.key} - ${item.title} (blocks: ${item.dependencyImpact?.blocksCount})`);

  return [
    `Release scope: ${summary.title}`,
    `Source: ${summary.source}`,
    `Items: ${summary.total}`,
    `Readiness score: ${summary.readinessScore}% (${scoreLabel(summary.readinessScore)})`,
    `Go/No-Go: ${summary.goNoGo}`,
    `Status split: done ${summary.done}, in progress ${summary.inProgress}, blocked ${summary.blocked}, pending ${summary.pending}`,
    `Testing-ready signals: ${summary.testingReady}`,
    `Operational failures: builds ${summary.buildFailures}, deployments ${summary.deploymentFailures}`,
    `Risk mix: critical ${summary.riskSummary.critical}, high ${summary.riskSummary.high}, medium ${summary.riskSummary.medium}, low ${summary.riskSummary.low}`,
    '',
    '### 📊 Score Breakdown',
    `${summary.scoreExplanation}`,
    '',
    summary.estimatedReadyDate ? `### 📅 Estimated Timeline\n- **Ready date estimate**: ${summary.estimatedReadyDate} (based on current testing velocity)` : '',
    '',
    '### Testing Status Breakdown',
    `- **Pending Testing**: ${summary.pendingTestingItems.length} tickets (awaiting QA/UAT)`,
    `- **In Testing**: ${summary.inTestingItems.length} tickets (actively being tested)`,
    `- **Testing Complete**: ${summary.testingReady} tickets (evidence collected)`,
    '',
    summary.conflictedItems.length > 0 ? `### ⚠️ Status Conflicts (${summary.conflictedItems.length}):\n${toSentenceList(topConflicted)}` : '',
    '',
    summary.highImpactItems.length > 0 ? `### 🔗 High-Impact Items (${summary.highImpactItems.length}):\n${toSentenceList(topHighImpact)}` : '',
    '',
    summary.criticalPendingTesting.length > 0 ? `### 🚨 CRITICAL - Pending Testing (${summary.criticalPendingTesting.length}):\n${toSentenceList(topCriticalPending)}` : '',
    '',
    summary.criticalInTesting.length > 0 ? `### ⏳ CRITICAL - In Testing (${summary.criticalInTesting.length}):\n${toSentenceList(topCriticalInTesting)}` : '',
    '',
    topPendingTesting.length > 0 ? `### Awaiting QA/UAT (${summary.pendingTestingItems.length} total):\n${toSentenceList(topPendingTesting)}` : 'Awaiting QA/UAT:\n- None',
    '',
    topInTesting.length > 0 ? `### Currently in Testing (${summary.inTestingItems.length} total):\n${toSentenceList(topInTesting)}` : 'Currently in Testing:\n- None',
    '',
    topBlocked.length > 0 ? 'Blocked items:\n' + toSentenceList(topBlocked) : 'Blocked items:\n- None',
    '',
    topCritical.length > 0 ? 'Critical business touch areas:\n' + toSentenceList(topCritical) : 'Critical business touch areas:\n- None identified',
    '',
    topUntested.length > 0 ? 'Untested or low-evidence items:\n' + toSentenceList(topUntested) : 'Untested or low-evidence items:\n- None identified',
    '',
    topOverdue.length > 0 ? 'Overdue items:\n' + toSentenceList(topOverdue) : 'Overdue items:\n- None identified',
    '',
    'Suggested next actions:\n' + toSentenceList(summary.nextActions),
    '',
    'Mermaid:\n' + summary.mermaid,
    '',
    'Scope snapshot:\n' + toSentenceList(items.slice(0, 20).map((item) => `${item.key} - ${item.title} [${item.status}]`)),
  ].filter(line => line !== '').join('\n');
}

export function buildEpicMermaid(epicKey: string, items: NormalizedWorkItem[]) {
  const lines = ['flowchart LR'];
  const epicId = toMermaidId(epicKey);
  lines.push(`  ${epicId}[${JSON.stringify(epicKey)}]`);

  const seenStatuses = new Set<string>();
  for (const item of items) {
    const statusId = toMermaidId(`status_${item.status}`);
    if (!seenStatuses.has(statusId)) {
      lines.push(`  ${statusId}[${JSON.stringify(item.status)}]`);
      lines.push(`  ${epicId} --> ${statusId}`);
      seenStatuses.add(statusId);
    }

    const itemId = toMermaidId(item.key);
    lines.push(`  ${itemId}[${JSON.stringify(`${item.key}: ${item.title}`)}]`);
    lines.push(`  ${statusId} --> ${itemId}`);

    for (const component of item.components.slice(0, 2)) {
      const componentId = toMermaidId(`component_${component}`);
      lines.push(`  ${componentId}[${JSON.stringify(component)}]`);
      lines.push(`  ${itemId} -.-> ${componentId}`);
    }
  }

  return lines.join('\n');
}
