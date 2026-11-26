
const express = require("express");
const User = require("../models/User");
const requireAuth = require("../middleware/auth");

const router = express.Router();

// Protect every route in this file.
router.use(requireAuth);

// Return only the user fields needed by the frontend.
function publicUser(user) {
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    business: user.business,
  };
}

// GET /api/profile
// Fetch the currently logged-in user's profile.
router.get("/", async (req, res, next) => {
  try {
    const user = await User.findById(req.userId);

    if (!user) {
      return res.status(404).json({
        message: "User not found.",
      });
    }

    return res.json({
      user: publicUser(user),
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/profile
// Update the logged-in user's personal or business details.
router.patch("/", async (req, res, next) => {
  try {
    const { name, business } = req.body;
    const updates = {};

    // Update personal account name if provided.
    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim()) {
        return res.status(400).json({
          message: "Name must be a non-empty string.",
        });
      }

      updates.name = name.trim();
    }

    // Update business details if provided.
    if (business !== undefined) {
      if (
        business === null ||
        typeof business !== "object" ||
        Array.isArray(business)
      ) {
        return res.status(400).json({
          message: "Business must be a valid object.",
        });
      }

      const allowedBusinessFields = [
        "companyName",
        "gstin",
        "udyamNumber",
        "businessType",
        "categories",
        "state",
        "annualTurnover",
        "yearsOfExperience",
        "documents",
      ];

      const unsupportedFields = Object.keys(business).filter(
        (field) => !allowedBusinessFields.includes(field)
      );

      if (unsupportedFields.length > 0) {
        return res.status(400).json({
          message: `Unsupported business fields: ${unsupportedFields.join(", ")}`,
        });
      }

      // Validate business field values.
      if (
        business.companyName !== undefined &&
        typeof business.companyName !== "string"
      ) {
        return res.status(400).json({
          message: "Company name must be a string.",
        });
      }

      if (
        business.state !== undefined &&
        typeof business.state !== "string"
      ) {
        return res.status(400).json({
          message: "State must be a string.",
        });
      }

      if (
        business.documents !== undefined &&
        typeof business.documents !== "string"
      ) {
        return res.status(400).json({
          message: "Documents must be a string.",
        });
      }

      if (
        business.categories !== undefined &&
        (
          !Array.isArray(business.categories) ||
          !business.categories.every(
            (category) => typeof category === "string"
          )
        )
      ) {
        return res.status(400).json({
          message: "Categories must be an array of strings.",
        });
      }

      for (const field of [
        "annualTurnover",
        "yearsOfExperience",
      ]) {
        const value = business[field];

        if (
          value !== undefined &&
          value !== null &&
          (
            typeof value !== "number" ||
            !Number.isFinite(value) ||
            value < 0
          )
        ) {
          return res.status(400).json({
            message: `${field} must be a non-negative number or null.`,
          });
        }
      }

      // Use dot notation to update individual fields without
      // overwriting the user's entire business object.
      for (const [field, value] of Object.entries(business)) {
        updates[`business.${field}`] =
          typeof value === "string" ? value.trim() : value;
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        message: "No valid profile fields provided.",
      });
    }

    const user = await User.findByIdAndUpdate(
      req.userId,
      { $set: updates },
      {
        new: true,
        runValidators: true,
      }
    );

    if (!user) {
      return res.status(404).json({
        message: "User not found.",
      });
    }

    return res.json({
      message: "Profile updated successfully.",
      user: publicUser(user),
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
