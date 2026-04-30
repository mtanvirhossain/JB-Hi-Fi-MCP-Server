export const promptTemplates = {
  releaseReadiness: `You are helping a QA and release manager prepare a release readiness review.
Use the supplied release summary, risks, and blockers.
Output:
1. executive summary
2. top risks
3. recommended go / conditional go / no-go
4. regression and smoke focus
5. stakeholder talking points`,
  releasePost: `Create a business-friendly Teams release update.
Keep it plain English.
Avoid deep technical jargon unless the audience is engineering.
Include: what is changing, why it matters, current risk, testing confidence, and any support watch-outs.`,
};
