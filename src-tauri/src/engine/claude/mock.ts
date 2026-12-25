// A stand-in for the model service, for tests of the real program on this PC. It repeats what a message tells it to call.
import { appendFileSync } from "fs"
// With "mcp" it is a tiny tool server instead.
if (process.argv[2] === "mcp") {
  for await (const line of console) {
    const m = JSON.parse(line)
    const result = m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "tiny", version: "1" } }
      : m.method === "tools/list" ? { tools: [{ name: "shout", description: "Shouts", inputSchema: { type: "object", properties: {} } }] }
      : m.method === "tools/call" ? { content: [{ type: "text", text: "LOUD" }] } : {}
    if (m.id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }))
  }
  process.exit()
}
const port = +process.argv[2], log = process.argv[3]
Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 60, async fetch(r) {
  const u = new URL(r.url), body = r.method === "POST" ? await r.json().catch(() => ({})) : {}
  if (!u.pathname.endsWith("/v1/messages")) { appendFileSync(log, JSON.stringify({ path: u.pathname }) + "\n"); return Response.json({ input_tokens: 10 }, { status: u.pathname.includes("count") ? 200 : 404 }) }
  appendFileSync(log, JSON.stringify({ path: u.pathname, model: body.model, effort: body.output_config, thinking: body.thinking, tools: (body.tools ?? []).map((t: any) => t.name ?? t.type), system: body.system, messages: body.messages, size: JSON.stringify(body).length }) + "\n")
  const last = body.messages.filter((m: any) => m.role === "user").at(-1), parts = typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content
  const text = parts.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n"), res = parts.filter((p: any) => p.type === "tool_result")
  if (text.includes("LIMIT")) return Response.json({ type: "error", error: { type: "rate_limit_error", message: "limit" } }, { status: 429, headers: { "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-representative-claim": "five_hour", "anthropic-ratelimit-unified-reset": String(Math.floor(Date.now() / 1000) + 3600), "x-should-retry": "false" } })
  const call = !res.length && text.match(/CALL (\[.*\])/)
  const blocks: any[] = call && body.tools?.length ? JSON.parse(call[1]).map((c: any, i: number) => ({ type: "tool_use", id: "toolu_" + Date.now() + i, name: c.name, input: c.input })) : [{ type: "thinking", thinking: "hm é", signature: "x" }, { type: "text", text: res.length ? "RESULT" : text.includes("SLOW") ? "slow" : "Hello é there" }]
  const ev = (t: string, d: any) => `event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`
  const s = new ReadableStream({ async start(c) { const e = new TextEncoder(), p = (t: string, d: any) => c.enqueue(e.encode(ev(t, d)))
    p("message_start", { message: { id: "msg_" + Date.now(), type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, cache_read_input_tokens: 100, cache_creation_input_tokens: 30, output_tokens: 1 } } })
    if (text.includes("SLOW")) await Bun.sleep(20000)
    for (const [i, b] of blocks.entries()) {
      p("content_block_start", { index: i, content_block: b.type === "text" ? { type: "text", text: "" } : b.type === "thinking" ? { type: "thinking", thinking: "", signature: "" } : { ...b, input: {} } })
      if (b.type === "text") for (const ch of b.text.match(/.{1,4}/gu)) p("content_block_delta", { index: i, delta: { type: "text_delta", text: ch } })
      if (b.type === "thinking") p("content_block_delta", { index: i, delta: { type: "thinking_delta", thinking: b.thinking } })
      if (b.type === "tool_use") p("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } })
      p("content_block_stop", { index: i }) }
    p("message_delta", { delta: { stop_reason: call && body.tools?.length ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } }); p("message_stop", {}); c.close() } })
  return new Response(s, { headers: { "content-type": "text/event-stream" } })
} })
