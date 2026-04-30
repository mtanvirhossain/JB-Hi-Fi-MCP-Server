export type WorkItemSource = 'jira' | 'azure-devops';

export type NormalizedWorkItem = {
  key: string;
  title: string;
  status: string;
  type: string;
  assignee?: string;
  priority?: string;
  url?: string;
  labels: string[];
  components: string[];
  fixVersions: string[];
  storyPoints?: number;
  sprint?: string;
  dueDate?: string;
  riskLevel?: 'low' | 'medium' | 'high' | 'critical';
  testStatus?: 'not-started' | 'in-progress' | 'ready' | 'complete';
  linkedIssues?: Array<{ key: string; type: string }>;
  domainHints?: string[];
  testingEvidence?: {
    passCount: number;
    failCount: number;
    readyCount: number;
    inProgressCount: number;
    latestCommentAt?: string;
    testMetrics?: {
      passRate?: number;
      totalTests?: number;
      passedTests?: number;
      failedTests?: number;
      skippedTests?: number;
      coverage?: number;
    };
  };
  customFields?: Record<string, unknown>;
  testStatusConflict?: {
    detected: boolean;
    statusSays: string;
    evidenceSays: string;
  };
  dependencyImpact?: {
    blocksCount: number;
    blockedByCount: number;
    affectedComponents: string[];
  };
};

export type ReleaseScoreWeights = {
  doneWeight: number;
  testingWeight: number;
  blockedPenalty: number;
  criticalPenalty: number;
  untestedPenalty: number;
  overduePenalty: number;
  buildFailurePenalty: number;
  deploymentFailurePenalty: number;
};

export type ReleaseHealthSignal = {
  referenceDate?: string;
  buildStatuses?: Array<{ status: string; result?: string }>;
  deploymentStatuses?: Array<{
    status: string;
    environments?: Array<{ status?: string }>;
  }>;
};

export type ReleasePlanOptions = {
  doneStatuses?: string[];
  blockedStatuses?: string[];
  testingSignals?: string[];
  criticalKeywords?: string[];
  scoreWeights?: Partial<ReleaseScoreWeights>;
  healthSignal?: ReleaseHealthSignal;
};

export type ReleaseSummary = {
  title: string;
  source: WorkItemSource;
  total: number;
  done: number;
  inProgress: number;
  blocked: number;
  pending: number;
  testingReady: number;
  readinessScore: number;
  goNoGo: 'go' | 'conditional' | 'no-go';
  overdueItems: NormalizedWorkItem[];
  untestedItems: NormalizedWorkItem[];
  criticalItems: NormalizedWorkItem[];
  blockedItems: NormalizedWorkItem[];
  supportWatchItems: NormalizedWorkItem[];
  pendingTestingItems: NormalizedWorkItem[];
  inTestingItems: NormalizedWorkItem[];
  criticalPendingTesting: NormalizedWorkItem[];
  criticalInTesting: NormalizedWorkItem[];
  riskSummary: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  scoreBreakdown: {
    delivery: number;
    quality: number;
    risk: number;
    operations: number;
    penaltyDetails?: {
      blockedPenalty: number;
      criticalPenalty: number;
      untestedPenalty: number;
      overduePenalty: number;
      criticalTestingPenalty: number;
      buildFailurePenalty: number;
      deploymentFailurePenalty: number;
    };
  };
  buildFailures: number;
  deploymentFailures: number;
  nextActions: string[];
  mermaid: string;
  conflictedItems: NormalizedWorkItem[];
  highImpactItems: NormalizedWorkItem[];
  scoreExplanation: string;
  trendIndicator?: 'improving' | 'stable' | 'declining';
  estimatedReadyDate?: string;
};

export type JiraFieldDefinition = {
  id: string;
  name: string;
  custom: boolean;
  searchable: boolean;
  clauseNames: string[];
  schemaType?: string;
};

export type GitHubTouchedFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
};
