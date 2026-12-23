export interface ShutdownStep {
  name: string;
  run: () => Promise<void>;
}

export interface ShutdownReport {
  completed: string[];
  failed: { name: string; message: string }[];
}

export async function runShutdown(steps: readonly ShutdownStep[]): Promise<ShutdownReport> {
  const report: ShutdownReport = { completed: [], failed: [] };
  for (const step of steps) {
    try {
      await step.run();
      report.completed.push(step.name);
    } catch (error) {
      report.failed.push({
        name: step.name,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return report;
}
