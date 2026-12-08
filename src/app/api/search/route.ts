import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/lib/rateLimit";
import { readJsonRecord } from "@/lib/api";
import { normalizeChatToolSettings } from "@/lib/toolSettings";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";

const EXA_SEARCH_TIMEOUT_MS = 15_000;

export async function POST(req: NextRequest) {
  const limited = await rateLimit(req, false);
  if (limited) return limited;
  const tEntry = Date.now();
  const parsed = await readJsonRecord(req);
  if (parsed.errorResponse) return parsed.errorResponse;

  const query = typeof parsed.body.query === "string" ? parsed.body.query.trim() : "";
  const rawToolSettings = parsed.body.toolSettings;
  const tParsed = Date.now();
  const toolSettings = normalizeChatToolSettings(rawToolSettings);

  if (!query) {
    return NextResponse.json({ error: "Query is required" }, { status: 400 });
  }

  if (!toolSettings.search) {
    return NextResponse.json(
      {
        error:
          "Search tool is disabled. Enable Search in Tools settings to search the web.",
      },
      { status: 403 }
    );
  }

  const apiKey = process.env.EXA_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      {
        results: [],
        searchError: "Search is not configured.",
      },
      { status: 500 }
    );
  }

  try {
    const tFetchStart = Date.now();
    const response = await fetchWithTimeout(
      "https://api.exa.ai/search",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          query,
          type: "instant",
          numResults: 8,
          moderation: true,
          contents: {
            text: { maxCharacters: 1500 },
            highlights: {
              maxCharacters: 3000,
              query,
            },
            maxAgeHours: 24,
          },
        }),
      },
      EXA_SEARCH_TIMEOUT_MS,
      "Exa search"
    );
    const tFetchHeaders = Date.now();

    if (!response.ok) {
      const errorText = await response.text();
      console.error("Exa API error:", errorText);
      return NextResponse.json({
        results: [],
        searchError: "Search failed before returning usable sources.",
      });
    }

    const data = await response.json();
    const tFetchBody = Date.now();

    const serverTiming = [
      `req_parse;dur=${tParsed - tEntry}`,
      `pre_fetch;dur=${tFetchStart - tParsed}`,
      `exa_ttfb;dur=${tFetchHeaders - tFetchStart}`,
      `exa_body;dur=${tFetchBody - tFetchHeaders}`,
      `total;dur=${tFetchBody - tEntry}`,
    ].join(", ");

    return new NextResponse(JSON.stringify(data), {
      headers: {
        "Content-Type": "application/json",
        "Server-Timing": serverTiming,
        "x-debug-timing": serverTiming,
        "Access-Control-Expose-Headers": "Server-Timing, x-debug-timing",
      },
    });
  } catch (error) {
    console.error("Search error:", error);
    return NextResponse.json({
      results: [],
      searchError: "Search failed before returning usable sources.",
    });
  }
}
