
const express = require("express");
const mongoose = require("mongoose");
const crypto = require("crypto");
const { URL } = require("url");

const Tender = require("../models/Tender");
const SearchHistory = require("../models/SearchHistory");
const requireAuth = require("../middleware/auth");

const router = express.Router();

router.use(requireAuth);

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function validHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function makeExternalId(url) {
  return crypto.createHash("sha256").update(url).digest("hex");
}

// Live web discovery via TinyFish Search.
// Results are saved to MongoDB and deduplicated by source + externalId.
router.get("/discover", async (req, res, next) => {
  try {
    const apiKey = process.env.TINYFISH_API_KEY;

    if (!apiKey) {
      return res.status(503).json({
        message: "TinyFish API key is not configured on the backend.",
      });
    }

    const q = String(req.query.q || "").trim().slice(0, 120);
    const state = String(req.query.state || "").trim().slice(0, 80);
    const category = String(req.query.category || "").trim().slice(0, 80);

    const searchTerms = [
      q || "open government tenders",
      "India",
      state && state.toLowerCase() !== "all" ? state : "",
      category && category.toLowerCase() !== "all" ? category : "",
      "official tender notice procurement",
    ].filter(Boolean);

    const searchUrl = new URL("https://api.search.tinyfish.ai/");
    searchUrl.searchParams.set("query", searchTerms.join(" "));
    searchUrl.searchParams.set("location", "IN");
    searchUrl.searchParams.set("language", "en");

    const response = await fetch(searchUrl, {
      method: "GET",
      headers: { "X-API-Key": apiKey },
      signal: AbortSignal.timeout(20000),
    });

    if (!response.ok) {
      const status = response.status;
      return res.status(status === 429 ? 429 : 502).json({
        message:
          status === 429
            ? "TinyFish rate limit reached. Please try again shortly."
            : `TinyFish Search failed with status ${status}.`,
      });
    }

    const payload = await response.json();
    const results = Array.isArray(payload.results)
      ? payload.results
      : [];

    const now = new Date();
    const discovered = [];

    for (const result of results.slice(0, 20)) {
      const title = String(result.title || "").trim().slice(0, 300);
      const snippet = String(result.snippet || "").trim().slice(0, 5000);

      let officialUrl = String(result.url || "").trim();

      if (officialUrl && !/^https?:\/\//i.test(officialUrl)) {
        officialUrl = `https://${officialUrl}`;
      }

      if (!title || !validHttpUrl(officialUrl)) continue;

      let parsedUrl;
      try {
        parsedUrl = new URL(officialUrl);
      } catch {
        continue;
      }

      const host = parsedUrl.hostname.toLowerCase();
      const source = String(result.site_name || host).slice(0, 200);
      const externalId = makeExternalId(officialUrl);

      const document = await Tender.findOneAndUpdate(
        { source, externalId },
        {
          $set: {
            title,
            description: snippet,
            officialUrl,
            source,
            lastCheckedAt: now,
            discoveryMode: "tinyfish_search",
          },
          $setOnInsert: {
            externalId,
            department: "",
            category: "",
            state: "",
            estimatedValue: null,
            deadline: null,
          },
        },
        {
          upsert: true,
          new: true,
          setDefaultsOnInsert: true,
        }
      );

      discovered.push(document);
    }

    await SearchHistory.create({
      user: req.userId,
      query: q || "open government tenders",
      filters: { state, category, sourceMode: "tinyfish_search" },
      resultTenderIds: discovered.map((item) => item._id),
      resultCount: discovered.length,
    });

    res.json({
      items: discovered,
      pagination: {
        page: 1,
        limit: discovered.length,
        total: discovered.length,
        pages: discovered.length ? 1 : 0,
      },
      sourceMode: "tinyfish_live_search",
      message:
        "Discovered using TinyFish Search. Verify tender status, deadline and eligibility on the linked official portal.",
    });
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return res.status(504).json({
        message: "Tender discovery timed out. Please try again.",
      });
    }

    next(error);
  }
});

// Search records already stored in MongoDB.
router.get("/search", async (req, res, next) => {
  try {
    const query = String(req.query.q || "").trim().slice(0, 150);
    const state = String(req.query.state || "").trim().slice(0, 80);
    const category = String(req.query.category || "").trim().slice(0, 100);
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));

    const filter = {};

    if (query) filter.$text = { $search: query };

    if (state && state.toLowerCase() !== "all") {
      filter.state = new RegExp(`^${escapeRegex(state)}$`, "i");
    }

    if (category && category.toLowerCase() !== "all") {
      filter.category = new RegExp(`^${escapeRegex(category)}$`, "i");
    }

    const [items, total] = await Promise.all([
      Tender.find(filter)
        .sort({ lastCheckedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Tender.countDocuments(filter),
    ]);

    await SearchHistory.create({
      user: req.userId,
      query,
      filters: { state, category, page, limit },
      resultTenderIds: items.map((item) => item._id),
      resultCount: total,
    });

    res.json({
      items,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      sourceMode: "database",
      message: "Showing stored records. Verify current details on the official source.",
    });
  } catch (error) {
    next(error);
  }
});

router.get("/history", async (req, res, next) => {
  try {
    const history = await SearchHistory.find({ user: req.userId })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    res.json({ history });
  } catch (error) {
    next(error);
  }
});

router.get("/saved", async (req, res, next) => {
  try {
    const user = await mongoose.model("User")
      .findById(req.userId)
      .select("savedTenderIds");

    if (!user) {
      return res.status(404).json({ message: "User not found." });
    }

    const items = await Tender.find({
      _id: { $in: user.savedTenderIds || [] },
    }).lean();

    res.json({ items });
  } catch (error) {
    next(error);
  }
});

router.put("/:id/save", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid tender ID." });
    }

    const tender = await Tender.findById(req.params.id);
    if (!tender) {
      return res.status(404).json({ message: "Tender not found." });
    }

    await mongoose.model("User").updateOne(
      { _id: req.userId },
      { $addToSet: { savedTenderIds: tender._id } }
    );

    res.json({ message: "Tender saved." });
  } catch (error) {
    next(error);
  }
});

router.delete("/:id/save", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid tender ID." });
    }

    await mongoose.model("User").updateOne(
      { _id: req.userId },
      { $pull: { savedTenderIds: req.params.id } }
    );

    res.json({ message: "Tender removed from saved items." });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
