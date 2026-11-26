const cron = require("node-cron");
const { runDiscovery } = require("../services/discoveryAgent");

let scheduledJob = null;
let isRunning = false;

function startDiscoveryScheduler() {
  if (scheduledJob) return;

  const schedule = process.env.TENDER_DISCOVERY_CRON || "0 */6 * * *";
  const defaultQuery =
    process.env.TENDER_DISCOVERY_KEYWORDS ||
    "tender, procurement, request for proposal";

  if (!cron.validate(schedule)) {
    throw new Error("Invalid TENDER_DISCOVERY_CRON expression.");
  }

  scheduledJob = cron.schedule(schedule, async () => {
    if (isRunning) {
      console.log("[Discovery Scheduler] Previous run is still active.");
      return;
    }

    isRunning = true;

    try {
      console.log("[Discovery Scheduler] Starting scheduled discovery.");

      const result = await runDiscovery({
        query: defaultQuery,
        maxPagesPerSource: Number(
          process.env.TENDER_SCHEDULED_MAX_PAGES || 10
        ),
      });

      console.log("[Discovery Scheduler] Finished:", {
        sourcesChecked: result.sourcesChecked,
        pagesVisited: result.pagesVisited,
        candidatesFound: result.candidatesFound,
        errors: result.sourceErrors.length,
      });
    } catch (error) {
      console.error("[Discovery Scheduler] Failed:", error);
    } finally {
      isRunning = false;
    }
  });

  console.log(`[Discovery Scheduler] Scheduled with: ${schedule}`);
}

module.exports = { startDiscoveryScheduler };