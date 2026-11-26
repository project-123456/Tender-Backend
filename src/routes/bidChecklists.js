
const express = require("express");
const mongoose = require("mongoose");

const BidChecklist = require("../models/BidChecklist");
const Tender = require("../models/Tender");
const requireAuth = require("../middleware/auth");

const router = express.Router();
router.use(requireAuth);

const TASK_IDS = [
  "eligibility",
  "turnover",
  "experience",
  "documents",
  "deadline",
];

function normalizeTasks(tasks = []) {
  const map = new Map(
    tasks.map((task) => [task.taskId, Boolean(task.completed)])
  );

  return TASK_IDS.map((taskId) => ({
    taskId,
    completed: map.get(taskId) || false,
  }));
}

// Read a user's checklist for a specific tender.
router.get("/:tenderId", async (req, res, next) => {
  try {
    const { tenderId } = req.params;

    if (!mongoose.isValidObjectId(tenderId)) {
      return res.status(400).json({ message: "Invalid tender ID." });
    }

    const tender = await Tender.findById(tenderId).lean();
    if (!tender) {
      return res.status(404).json({ message: "Tender not found." });
    }

    let checklist = await BidChecklist.findOne({
      user: req.userId,
      tender: tenderId,
    }).lean();

    if (!checklist) {
      checklist = {
        user: req.userId,
        tender: tenderId,
        tasks: normalizeTasks(),
        status: "Not Started",
      };
    } else {
      checklist.tasks = normalizeTasks(checklist.tasks);
    }

    res.json({ checklist, tender });
  } catch (error) {
    next(error);
  }
});

// Save task progress and workflow status.
router.put("/:tenderId", async (req, res, next) => {
  try {
    const { tenderId } = req.params;

    if (!mongoose.isValidObjectId(tenderId)) {
      return res.status(400).json({ message: "Invalid tender ID." });
    }

    const tenderExists = await Tender.exists({ _id: tenderId });
    if (!tenderExists) {
      return res.status(404).json({ message: "Tender not found." });
    }

    const incomingTasks = Array.isArray(req.body.tasks)
      ? req.body.tasks
      : [];

    const allowed = new Set(TASK_IDS);
    const tasks = normalizeTasks(
      incomingTasks.filter(
        (task) =>
          task &&
          allowed.has(task.taskId) &&
          typeof task.completed === "boolean"
      )
    );

    const validStatuses = [
      "Not Started",
      "In Progress",
      "Ready to Submit",
      "Submitted",
    ];

    const requestedStatus = validStatuses.includes(req.body.status)
      ? req.body.status
      : null;

    const completedCount = tasks.filter((task) => task.completed).length;

    // Keep workflow status consistent with checklist completion.
    const status =
      requestedStatus ||
      (completedCount === 0
        ? "Not Started"
        : completedCount === TASK_IDS.length
          ? "Ready to Submit"
          : "In Progress");

    const checklist = await BidChecklist.findOneAndUpdate(
      { user: req.userId, tender: tenderId },
      {
        $set: {
          tasks,
          status,
        },
      },
      {
        upsert: true,
        new: true,
        runValidators: true,
        setDefaultsOnInsert: true,
      }
    ).lean();

    res.json({ checklist });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
