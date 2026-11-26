const crypto = require("crypto");
const { URL } = require("url");
const cheerio = require("cheerio");
const { XMLParser } = require("fast-xml-parser");
const robotsParser = require("robots-parser");

const Tender = require("../models/Tender");
const { getTenderSources } = require("../config/tenderSources");

const USER_AGENT =
  "TenderBridgeBot/1.0 (+configure-a-contact-email-for-your-crawler)";

const MAX_PAGES_PER_SOURCE = Number(
  process.env.TENDER_MAX_PAGES_PER_SOURCE || 20
);

const REQUEST_DELAY_MS = Number(
  process.env.TENDER_REQUEST_DELAY_MS || 1200
);

const REQUEST_TIMEOUT_MS = 12000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeText(value = "") {
  return String(value).replace(/\s+/g, " ").trim();
}

function normalizeUrl(rawUrl) {
  const url = new URL(rawUrl);
  url.hash = "";
  url.hostname = url.hostname.toLowerCase();

  // Remove common tracking parameters; keep functional query parameters.
  for (const key of [...url.searchParams.keys()]) {
    if (
      key.toLowerCase().startsWith("utm_") ||
      ["gclid", "fbclid"].includes(key.toLowerCase())
    ) {
      url.searchParams.delete(key);
    }
  }

  if (url.pathname.length > 1) {
    url.pathname = url.pathname.replace(/\/+$/, "");
  }

  return url.toString();
}

function hashUrl(url) {
  return crypto.createHash("sha256").update(url).digest("hex");
}

function getKeywords(query) {
  return [...new Set(
    String(query || "")
      .toLowerCase()
      .split(/[,;\n]+/)
      .map(normalizeText)
      .filter((word) => word.length >= 2)
  )];
}

function matchesKeywords(text, keywords) {
  if (!keywords.length) return true;

  const normalized = normalizeText(text).toLowerCase();
  return keywords.some((keyword) => normalized.includes(keyword));
}

function isAllowedHost(rawUrl, baseUrl) {
  try {
    const url = new URL(rawUrl);
    const base = new URL(baseUrl);

    return (
      ["http:", "https:"].includes(url.protocol) &&
      url.hostname === base.hostname &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function looksLikeTenderUrl(rawUrl) {
  try {
    const path = new URL(rawUrl).pathname.toLowerCase();

    return /tender|procurement|bid|quotation|nit|rfp|eoi|contract|notice|auction/.test(
      path
    );
  } catch {
    return false;
  }
}

async function readResponseLimited(response) {
  const declaredSize = Number(response.headers.get("content-length") || 0);

  if (declaredSize > MAX_RESPONSE_BYTES) {
    throw new Error("Response exceeded the configured size limit.");
  }

  const buffer = Buffer.from(await response.arrayBuffer());

  if (buffer.length > MAX_RESPONSE_BYTES) {
    throw new Error("Response exceeded the configured size limit.");
  }

  return buffer.toString("utf8");
}

async function fetchPublicPage(rawUrl, baseUrl) {
  if (!isAllowedHost(rawUrl, baseUrl)) {
    throw new Error("URL is outside the configured source host.");
  }

  const response = await fetch(rawUrl, {
    method: "GET",
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/xml,text/xml",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  // Do not follow redirects automatically: this prevents redirects to
  // unexpected hosts and makes every destination explicit.
  if (response.status >= 300 && response.status < 400) {
    return {
      skipped: true,
      reason: "Redirect requires a separate host and permission check.",
    };
  }

  if (!response.ok) {
    throw new Error(`Source returned HTTP ${response.status}.`);
  }

  const contentType = response.headers.get("content-type") || "";

  if (
    !contentType.includes("text/html") &&
    !contentType.includes("application/xhtml+xml") &&
    !contentType.includes("xml")
  ) {
    return {
      skipped: true,
      reason: `Unsupported content type: ${contentType || "unknown"}`,
    };
  }

  return {
    html: await readResponseLimited(response),
    contentType,
  };
}

async function loadRobots(baseUrl) {
  const robotsUrl = new URL("/robots.txt", baseUrl).toString();

  try {
    const response = await fetch(robotsUrl, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status >= 300 && response.status < 400) {
      // Fail closed if robots policy cannot be checked safely.
      return null;
    }

    if (response.status === 404) {
      return robotsParser(robotsUrl, "");
    }

    if (!response.ok) return null;

    const text = await readResponseLimited(response);
    return robotsParser(robotsUrl, text);
  } catch {
    return null;
  }
}

function robotsAllows(robots, url) {
  if (!robots) return false;
  return robots.isAllowed(url, USER_AGENT) !== false;
}

function extractPage(html, pageUrl) {
  const $ = cheerio.load(html);

  $("script, style, noscript, svg, nav, footer, header").remove();

  const title = normalizeText($("title").first().text());
  const description = normalizeText(
    $('meta[name="description"]').attr("content") ||
      $('[property="og:description"]').attr("content") ||
      $("main").text() ||
      $("body").text()
  ).slice(0, 12000);

  const links = [];

  $("a[href]").each((_, element) => {
    const href = $(element).attr("href");
    if (!href) return;

    try {
      const absoluteUrl = normalizeUrl(new URL(href, pageUrl).toString());
      const linkTitle = normalizeText(
        $(element).text() || $(element).attr("title") || ""
      );

      links.push({
        url: absoluteUrl,
        title: linkTitle,
      });
    } catch {
      // Ignore malformed links.
    }
  });

  return { title, description, links };
}

function extractSitemapUrls(xml) {
  const parsed = xmlParser.parse(xml);
  const urlSet = new Set();

  function walk(node) {
    if (!node || typeof node !== "object") return;

    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }

    if (node.loc) {
      const values = Array.isArray(node.loc) ? node.loc : [node.loc];

      for (const value of values) {
        if (typeof value === "string") urlSet.add(value.trim());
      }
    }

    Object.values(node).forEach(walk);
  }

  walk(parsed);
  return [...urlSet];
}

async function discoverFromSitemap(source, sitemapUrl, robots) {
  if (!isAllowedHost(sitemapUrl, source.baseUrl)) return [];

  if (!robotsAllows(robots, sitemapUrl)) return [];

  const result = await fetchPublicPage(sitemapUrl, source.baseUrl);

  if (!result.html) return [];

  return extractSitemapUrls(result.html)
    .filter((url) => isAllowedHost(url, source.baseUrl))
    .slice(0, MAX_PAGES_PER_SOURCE * 3);
}

async function saveCandidate({ source, url, title, description, query }) {
  const officialUrl = normalizeUrl(url);
  const externalId = hashUrl(officialUrl);
  const sourceName = new URL(source.baseUrl).hostname;

  const record = await Tender.findOneAndUpdate(
    { source: sourceName, externalId },
    {
      $set: {
        title: title || "Tender listing — details need verification",
        description: description || "",
        officialUrl,
        lastCheckedAt: new Date(),
        discoveryMode: "own_agent",
      },
      $setOnInsert: {
        externalId,
        source: sourceName,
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
      runValidators: true,
      setDefaultsOnInsert: true,
    }
  );

  return {
    id: record._id,
    title: record.title,
    description: record.description,
    officialUrl: record.officialUrl,
    source: record.source,
    discoveryMode: record.discoveryMode,
    matchedQuery: query,
  };
}

async function runDiscovery({ query, maxPagesPerSource } = {}) {
  const keywords = getKeywords(query);
  const sources = getTenderSources().filter((source) => source.enabled);

  if (!sources.length) {
    return {
      query: query || "",
      message:
        "No sources are enabled. Review their permissions and configure at least one source.",
      sourcesChecked: 0,
      pagesVisited: 0,
      candidatesFound: 0,
      items: [],
      sourceErrors: [],
    };
  }

  const pageLimit = Math.max(
    1,
    Math.min(Number(maxPagesPerSource) || MAX_PAGES_PER_SOURCE, 100)
  );

  const itemsByUrl = new Map();
  const sourceErrors = [];
  let pagesVisited = 0;

  for (const source of sources) {
    if (!source.baseUrl || !Array.isArray(source.seedUrls)) {
      sourceErrors.push({
        source: source.name || "Unnamed source",
        error: "Invalid source configuration.",
      });
      continue;
    }

    try {
      const base = new URL(source.baseUrl);

      if (!["http:", "https:"].includes(base.protocol)) {
        throw new Error("Only HTTP and HTTPS sources are supported.");
      }

      const robots = await loadRobots(source.baseUrl);

      if (!robots) {
        sourceErrors.push({
          source: source.name,
          error: "Could not safely read robots.txt; source skipped.",
        });
        continue;
      }

      const queue = [
        ...source.seedUrls,
        ...(source.sitemapUrls || []),
      ];

      for (const seed of source.seedUrls) {
        try {
          const sitemapHints = robots.getSitemaps?.() || [];
          queue.push(...sitemapHints);
        } catch {
          // Sitemaps can also be supplied explicitly in the source config.
        }
      }

      const seen = new Set();

      while (queue.length && pagesVisited < Number.MAX_SAFE_INTEGER) {
        if (pagesVisited >= pageLimit * sources.length) break;

        let currentUrl;

        try {
          currentUrl = normalizeUrl(queue.shift());
        } catch {
          continue;
        }

        if (seen.has(currentUrl)) continue;
        seen.add(currentUrl);

        if (!isAllowedHost(currentUrl, source.baseUrl)) continue;
        if (!robotsAllows(robots, currentUrl)) continue;

        if (pagesVisited >= pageLimit * sources.length) break;

        try {
          await sleep(REQUEST_DELAY_MS);

          const fetched = await fetchPublicPage(currentUrl, source.baseUrl);

          if (!fetched.html) continue;

          pagesVisited += 1;

          const page = extractPage(fetched.html, currentUrl);
          const searchableText = `${page.title} ${page.description} ${currentUrl}`;

          const matched = matchesKeywords(searchableText, keywords);

          // A page is a candidate if its content matches the query and its
          // URL/title looks tender-related. Seed pages may expose relevant links.
          if (
            matched &&
            (looksLikeTenderUrl(currentUrl) ||
              /tender|procurement|bid|quotation|rfp|eoi|notice/i.test(
                page.title
              ))
          ) {
            const saved = await saveCandidate({
              source,
              url: currentUrl,
              title: page.title,
              description: page.description,
              query,
            });

            itemsByUrl.set(saved.officialUrl, saved);
          }

          // Queue same-host tender-looking links only. This is intentionally
          // conservative for the first version.
          for (const link of page.links) {
            if (
              isAllowedHost(link.url, source.baseUrl) &&
              looksLikeTenderUrl(link.url) &&
              !seen.has(link.url) &&
              seen.size + queue.length < pageLimit * 4
            ) {
              queue.push(link.url);
            }
          }
        } catch (error) {
          sourceErrors.push({
            source: source.name,
            url: currentUrl,
            error: error.message,
          });
        }
      }
    } catch (error) {
      sourceErrors.push({
        source: source.name || source.baseUrl,
        error: error.message,
      });
    }
  }

  return {
    query: query || "",
    sourcesChecked: sources.length,
    pagesVisited,
    candidatesFound: itemsByUrl.size,
    items: [...itemsByUrl.values()],
    sourceErrors,
    message:
      "Discovery completed. Candidate pages may require further extraction and verification.",
  };
}

module.exports = { runDiscovery };