const express = require("express");
const requireAuth = require("../middleware/auth");
const { runDiscovery } = require("../services/discoveryAgent");

const router = express.Router();

router.use(requireAuth);

// POST /api/discovery/search
router.post("/search", async (req, res, next) => {
  try {
    const query = String(req.body.query || "").trim();

    if (query.length > 300) {
      return res.status(400).json({
        message: "Search query must be 300 characters or fewer.",
      });
    }

    const maxPagesPerSource = Math.min(
      Math.max(Number(req.body.maxPagesPerSource) || 10, 1),
      30
    );

    const result = await runDiscovery({
      query,
      maxPagesPerSource,
    });

    return res.json(result);
  } catch (error) {
    next(error);
  }
});

module.exports = router;