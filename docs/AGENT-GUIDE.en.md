Follows AGENT-GUIDE.md as of version 0.12

# AI Edit Studio — agent and vibe-editing interface (English)

> This English guide is written one section per PR and is not complete yet.
> The sections still missing here are in the Dutch [AGENT-GUIDE.md](../AGENT-GUIDE.md).
> Planned sections: 1. Connect and times (this page) · 2. Tools and `studio_edit` operations ·
> 3. Review and the full terminal workflow · 4. Frames, captions and sound ·
> 5. A prompt for your agent, trust rules and limits.

## Connect

Requires: Node 20+, a working FFmpeg/ffprobe installation, and a writable data folder.
Default data folder: the folder you chose in the installer; otherwise `Documents\AI Edit Studio`
on Windows, and on macOS/Linux `~/.ai-edit-studio` (npm install, or the plugin launcher below)
or `.studio-data` next to the app (`node cli.mjs` from a source checkout). To choose another
folder, set `AI_EDIT_STUDIO_DATA_ROOT` for the plugin launcher, or `GAME_TRAILER_STUDIO_DATA_ROOT`
for `node cli.mjs`, `node mcp.mjs` and `node server.mjs`. No cloud keys or subscriptions are
needed. Network use happens only when you ask for it ([PRIVACY.md](../PRIVACY.md)): the optional
speech setup downloads whisper.cpp and a model once, and `studio_music {action:"elevenlabs"}`
generates music online with your own key, sending only the text prompt and the length to
ElevenLabs. `node cli.mjs doctor` checks the runtime.

A common MCP configuration (change the absolute path):

```json
{
  "mcpServers": {
    "ai-edit-studio": {
      "command": "node",
      "args": ["C:\\path\\to\\ai-edit-studio\\plugin\\mcp-launch.mjs"],
      "env": { "AI_EDIT_STUDIO_DATA_ROOT": "D:\\AI-Edit-Studio" }
    }
  }
}
```

The wrapper format differs per host; use that host's MCP settings. No shell wrapper is
needed. MCP transport is newline-delimited JSON-RPC over stdin/stdout, with only protocol
messages on stdout. Supported protocol versions: `2025-06-18`, `2025-03-26`, `2024-11-05`.
Reference: [MCP stdio](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports).

The CLI and MCP start the same hidden loopback daemon when needed (default port `32146`).
Do **not** import `studio.mjs` directly in separate agent processes: they would not share
the in-memory render lock. Multiple agents connect to one server port. One analysis or
export runs at a time per daemon; on `ENGINE_BUSY`, wait and read again — do not bypass
that check with a second daemon on the same data. `queue:true` on `studio_render` and
`studio_auto_edit` waits in line instead of failing with `ENGINE_BUSY`.

The engine is model-independent. Any agent with a terminal can use the JSON CLI; an MCP
stdio client can discover the tools. This is not an automatic install into every agent,
and not a claim that all vendors are tested end to end. The stdio handshake and tools
are verified locally with a test client.

## Times: source versus edit

- A clip's `start`/`end`, `sourceTime` and `slip.by` are **source times** (seconds in the original file).
- `at`, `from`, `to`, `time` (markers) and beats are **edit times** (seconds in the edit).
- Every clip has a stable `id`. Refer to that: indexes shift after split/move/delete, ids do not.
