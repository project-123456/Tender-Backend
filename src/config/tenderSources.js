const DEFAULT_SOURCES = [
  {
    name: "Government eProcurement",
    baseUrl: "https://eprocure.gov.in",
    sitemapUrls: [],
    seedUrls: ["https://eprocure.gov.in/eprocure/app"],
    enabled: false,
  },
  {
    name: "Central Public Procurement Portal",
    baseUrl: "https://etenders.gov.in",
    sitemapUrls: [],
    seedUrls: ["https://etenders.gov.in/eprocure/app"],
    enabled: false,
  },
  {
    name: "GeM",
    baseUrl: "https://gem.gov.in",
    sitemapUrls: [],
    seedUrls: ["https://gem.gov.in"],
    enabled: false,
  },
  {
    name: "TendersInfo",
    baseUrl: "https://www.tendersinfo.com",
    sitemapUrls: [],
    seedUrls: ["https://www.tendersinfo.com"],
    enabled: false,
  },
];

function getTenderSources() {
  // Explicit opt-in: enable only sources you've checked for permission,
  // robots.txt rules, and accessible public pages.
  const configured = process.env.TENDER_DISCOVERY_SOURCES;

  if (!configured) return DEFAULT_SOURCES;

  const sources = JSON.parse(configured);

  if (!Array.isArray(sources)) {
    throw new Error("TENDER_DISCOVERY_SOURCES must be a JSON array.");
  }

  return sources;
}

module.exports = { getTenderSources };