import "server-only"

export type SearchItem = { title: string | null; url: string | null; author: string | null; publishedAt: Date | null; text: string }

/**
 * Public web search through Exa's free hosted endpoint: no key, no login. It's the same service
 * Agent Reach uses for public search, called directly so the server doesn't need Python.
 */
export async function webSearch(query: string, limit: number, signal?: AbortSignal): Promise<SearchItem[]> {
  const timeout = AbortSignal.timeout(60_000)
  const response = await fetch("https://mcp.exa.ai/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "web_search_exa", arguments: { query, numResults: limit } } }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!response.ok) throw new Error(response.status === 429 ? "the free search limit was reached, try again later" : `search answered with error ${response.status}`)
  const raw = await response.text()
  const data = raw.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5)).at(-1) ?? raw
  const { result, error } = JSON.parse(data) as { result?: { isError?: boolean; content?: { text?: string }[] }; error?: { message?: string } }
  const text = (result?.content ?? []).map((c) => c.text ?? "").join("\n")
  if (error || result?.isError) throw new Error((error?.message ?? text).slice(0, 300))
  return parseResults(text).slice(0, limit)
}

/** Results come as "Title: / URL: / Published: / Author:" blocks followed by text. */
function parseResults(text: string): SearchItem[] {
  return `\n${text.trim()}`.split(/\n(?=Title: )/).filter((b) => b.trim().startsWith("Title:")).map((block) => {
    const lines = block.trim().split("\n")
    const fields: Record<string, string | null> = {}
    let i = 0
    for (let m; i < lines.length && (m = /^(Title|URL|Published|Author):\s*(.*)$/.exec(lines[i])); i++) fields[m[1]] = m[2].trim() && m[2].trim() !== "N/A" ? m[2].trim() : null
    const published = fields.Published ? new Date(fields.Published) : null
    return {
      title: fields.Title ?? null,
      url: fields.URL ?? null,
      author: fields.Author ?? null,
      publishedAt: published && !Number.isNaN(published.getTime()) ? published : null,
      text: lines.slice(i).filter((l) => !["Highlights:", "Text:"].includes(l.trim())).join("\n").trim(),
    }
  })
}
