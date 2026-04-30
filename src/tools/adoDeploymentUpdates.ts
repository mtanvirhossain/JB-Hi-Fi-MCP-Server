type AdoDeploymentEnvironment = {
  name: string;
  status: string;
  deploymentAttempts: number;
  completed: boolean;
  successful: boolean;
};

type AdoDeploymentReleaseUpdate = {
  id: number;
  name: string;
  status: string;
  definition?: string;
  createdOn?: string;
  modifiedOn?: string;
  environments: AdoDeploymentEnvironment[];
  completedCount: number;
  successfulCount: number;
  allCompleted: boolean;
  allSuccessful: boolean;
};

type AdoDeploymentUpdates = {
  targetEnvironments: string[];
  releases: AdoDeploymentReleaseUpdate[];
  totals: {
    releases: number;
    allCompleted: number;
    allSuccessful: number;
  };
};

// Builds plain-text deployment summary showing releases checked, completion state,
// and per-environment status. Used for outputting raw diagnostic data or piping
// to logs without Teams formatting.
export function buildAdoDeploymentSummaryText(updates: AdoDeploymentUpdates) {
  const lines: string[] = [
    '# Azure DevOps Deployment Updates',
    `Environments: ${updates.targetEnvironments.join(', ')}`,
    `Releases checked: ${updates.totals.releases}`,
    `Fully completed: ${updates.totals.allCompleted}`,
    `Fully successful: ${updates.totals.allSuccessful}`,
    '',
  ];

  // Add per-release detail lines: status, completion count, environment rollup
  for (const release of updates.releases) {
    lines.push(`## ${release.name} (${release.status})`);
    lines.push(`Definition: ${release.definition ?? 'unknown'}`);
    lines.push(`Completion: ${release.completedCount}/${release.environments.length} environments`);
    lines.push(`Success: ${release.successfulCount}/${release.environments.length} environments`);
    lines.push(
      `Status: ${release.allSuccessful ? 'Completed successfully' : release.allCompleted ? 'Completed with issues' : 'In progress / not completed'}`,
    );
    lines.push(
      `Environments: ${release.environments.map((env) => `${env.name} [${env.status}]`).join(', ')}`,
    );
    lines.push('');
  }

  return lines.join('\n').trim();
}

// Builds a Teams-ready deployment status post (not environment-specific).
// Audience-aware messaging: business users see business impact, support sees
// operational impact, engineers see technical details. Emoji indicators show
// overall deployment health at a glance.
export function buildAdoDeploymentTeamsPost(input: {
  updates: AdoDeploymentUpdates;
  title?: string;
  audience: 'business' | 'support' | 'engineering';
}) {
  const title = input.title ?? 'Azure DevOps Deployment Update';
  const { updates } = input;
  // Determine overall health: all successful > all completed > still in progress
  const overall = updates.totals.allSuccessful === updates.totals.releases
    ? '✅ All checked releases are completed successfully'
    : updates.totals.allCompleted === updates.totals.releases
      ? '⚠️ All checked releases completed, but some environments have issues'
      : '🚧 Some releases are still in progress or not completed';

  const header = [
    `## ${title}`,
    '',
    `**Overall**: ${overall}`,
    `**Environments monitored**: ${updates.targetEnvironments.join(', ')}`,
    `**Releases checked**: ${updates.totals.releases}`,
    `**Completed**: ${updates.totals.allCompleted}`,
    `**Successful**: ${updates.totals.allSuccessful}`,
    '',
  ];

  const details = updates.releases.map((release) => {
    const statusLine = release.allSuccessful
      ? '✅ Completed successfully'
      : release.allCompleted
        ? '⚠️ Completed with issues'
        : '🚧 Not completed';

    const envLine = release.environments
      .map((env) => `${env.name}: ${env.status}`)
      .join(' | ');

    const audienceNote = input.audience === 'business'
      ? `Business view: ${release.allSuccessful ? 'No release blockers' : 'Potential release risk - review before customer communication'}`
      : input.audience === 'support'
        ? `Support view: ${release.allSuccessful ? 'No active deployment follow-up needed' : 'Monitor incidents and rollback paths for non-successful environments'}`
        : `Engineering view: verify failed/partial environment logs and re-run deployment jobs where needed.`;

    return [
      `### ${release.name}`,
      `- ${statusLine}`,
      `- Definition: ${release.definition ?? 'unknown'}`,
      `- ${envLine}`,
      `- ${audienceNote}`,
    ].join('\n');
  });

  return [...header, ...details].join('\n\n').trim();
}

// Builds environment-specific Teams post for per-channel posting (DEV/UAT/PROD).
// Looks up each release's status in the target environment and provides
// audience-specific next steps: business risk assessment, support monitoring,
// or engineering troubleshooting guidance. Called once per environment to send
// targeted messages rather than generic updates.
export function buildAdoEnvironmentTeamsPost(input: {
  updates: AdoDeploymentUpdates;
  environment: string;
  audience: 'business' | 'support' | 'engineering';
  title?: string;
}) {
  const environment = input.environment.toUpperCase();
  const title = input.title ?? `${environment} Deployment Update`;

  const releaseLines = input.updates.releases.map((release) => {
    // Find this release's status in the target environment
    const env = release.environments.find((item) => item.name.toUpperCase() === environment);
    const status = env?.status ?? 'not-deployed';
    const completion = env?.completed ? 'completed' : 'not completed';
    const success = env?.successful ? 'successful' : 'not successful';

    const respectfulAction = env?.successful
      ? 'No immediate action required. Thank you for monitoring this release.'
      : input.audience === 'business'
        ? 'Please review business impact before communicating release readiness externally.'
        : input.audience === 'support'
          ? 'Please monitor incidents closely and keep rollback contacts on standby.'
          : 'Please review pipeline logs and deployment task failures before re-running.';

    return [
      `### ${release.name}`,
      `- Environment: ${environment}`,
      `- Status: ${status}`,
      `- Completion: ${completion}`,
      `- Outcome: ${success}`,
      `- Recommended action: ${respectfulAction}`,
    ].join('\n');
  });

  return [
    `## ${title}`,
    '',
    `This update is specific to the **${environment}** deployment channel.`,
    'Please review the status respectfully and coordinate with release stakeholders as needed.',
    '',
    ...releaseLines,
  ].join('\n\n').trim();
}