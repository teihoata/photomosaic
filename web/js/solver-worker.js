import { solveMatch } from "./match.js";

self.onmessage = (event) => {
  const payload = event.data;
  try {
    const result = solveMatch(payload, (step, total) => {
      self.postMessage({ type: "progress", step, total });
    });
    self.postMessage(
      {
        type: "result",
        assigned: result.assigned,
        usageCount: result.usageCount,
        groupUsage: result.groupUsage,
        targetPerGroup: result.targetPerGroup,
        effectiveReuse: result.effectiveReuse,
        uniqueUsed: result.uniqueUsed,
        maxReuse: result.maxReuse,
      },
      [
        result.assigned.buffer,
        result.usageCount.buffer,
        result.groupUsage.buffer,
        result.targetPerGroup.buffer,
      ]
    );
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err && err.message ? err.message : String(err),
    });
  }
};
