
require("dotenv").config({
  path: require("path").resolve(__dirname, "../.env"),
});
async function testTinyFish() {
  const key = process.env.TINYFISH_API_KEY?.trim();

  if (!key) {
    console.log("FAIL: TINYFISH_API_KEY was not loaded.");
    process.exitCode = 1;
    return;
  }

  console.log("API key loaded:", true);
  console.log("Key length:", key.length);

  try {
    const url = new URL("https://api.search.tinyfish.ai/");
    url.searchParams.set(
      "query",
      "India government tenders official procurement"
    );
    url.searchParams.set("location", "IN");
    url.searchParams.set("language", "en");

    const response = await fetch(url, {
      headers: { "X-API-Key": key },
      signal: AbortSignal.timeout(20000),
    });

    console.log("HTTP status:", response.status);

    const body = await response.text();

    if (!response.ok) {
      console.log("Response:", body.slice(0, 1000));
      process.exitCode = 1;
      return;
    }

    const data = JSON.parse(body);
    console.log("Results found:", data.results?.length ?? 0);
    console.log(
      "First result:",
      data.results?.[0]?.title ?? "No results"
    );
  } catch (error) {
    console.log("Request failed:", error.message);
    process.exitCode = 1;
  }
}

testTinyFish();
