# Tinify MCP server

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant compress, convert
and resize images with the [Tinify API](https://tinypng.com/developers) (TinyPNG). It runs on
your computer and reads and writes your files by path.

It supports `.png`, `.jpg`, `.jpeg`, `.webp`, `.avif` and `.jxl`, and can convert to WebP,
AVIF, JPEG XL or JPEG. You need Node 20.12 or later (on Node 21, 21.7 or later).

## Get an API key

Create a free account at [tinypng.com/developers](https://tinypng.com/developers) and copy
your API key. The free plan includes 500 compressions a month.

The server looks for the key in the `TINIFY_API_KEY` environment variable, then in the file
the [Tinify CLI](https://github.com/tinify/tinify-tools) saves with `tinify config --key=...`.
If you already use the CLI, you are set up. The server starts without a key, and a dry run
needs none; any other call tells you how to set one.

## Install

The examples use `npx -y @tinify/mcp`, which downloads the server the first time. Replace
`YOUR_API_KEY` with your key.

### Claude Code

The easiest way is the plugin, which asks for your key when you enable it. Leave the key
empty if you have saved one with the Tinify CLI. In Claude Code, run:

```text
/plugin install tinify --marketplace tinify/tinify-tools
```

On Claude Code older than 2.1.275, run `/plugin marketplace add tinify/tinify-tools` and then
`/plugin install tinify@tinify`.

Or add the server yourself:

```bash
claude mcp add tinify --env TINIFY_API_KEY=YOUR_API_KEY --transport stdio -- npx -y @tinify/mcp
```

On native Windows, `npx` needs `cmd /c` in front of it, which `claude mcp add` can mangle.
Add the server to `.mcp.json` in your project's folder instead, the file Claude Code reads
for that project:

```json
{
  "mcpServers": {
    "tinify": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "@tinify/mcp"],
      "env": { "TINIFY_API_KEY": "YOUR_API_KEY" }
    }
  }
}
```

If the file is shared with the project, leave out `env` and save your key with the Tinify CLI
instead (see above).

### Claude desktop

The easiest way is the extension, which has everything inside it and asks for your key:

1. Download [tinify-mcp.mcpb](https://github.com/tinify/tinify-tools/releases/download/mcp-latest/tinify-mcp.mcpb).
2. In Claude desktop, open **Settings > Extensions > Advanced settings** and click
   **Install Extension...** (in newer versions, **Settings > Desktop app > Extensions >
   Manage**), then choose the file.
3. Enter your API key, or leave it empty if you have saved one with the Tinify CLI.

Or edit the config file (**Settings > Developer > Edit Config**:
`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS,
`%APPDATA%\Claude\claude_desktop_config.json` on Windows), then restart Claude desktop:

```json
{
  "mcpServers": {
    "tinify": {
      "command": "npx",
      "args": ["-y", "@tinify/mcp"],
      "env": { "TINIFY_API_KEY": "YOUR_API_KEY" }
    }
  }
}
```

On Windows, if the server fails to start, run `npx` through `cmd`:

```json
"command": "cmd",
"args": ["/c", "npx", "-y", "@tinify/mcp"]
```

### Cursor

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=tinify&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB0aW5pZnkvbWNwIl0sImVudiI6eyJUSU5JRllfQVBJX0tFWSI6IllPVVJfQVBJX0tFWSJ9fQ%3D%3D)

The button opens Cursor with the server filled in: replace `YOUR_API_KEY` there before you
install it.

Or add this to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project), using
the same `cmd /c` form on Windows:

```json
{
  "mcpServers": {
    "tinify": {
      "command": "npx",
      "args": ["-y", "@tinify/mcp"],
      "env": { "TINIFY_API_KEY": "YOUR_API_KEY" }
    }
  }
}
```

### Codex

```bash
codex mcp add tinify --env TINIFY_API_KEY=YOUR_API_KEY -- npx -y @tinify/mcp
```

Or add it to `~/.codex/config.toml`:

```toml
[mcp_servers.tinify]
command = "npx"
args = ["-y", "@tinify/mcp"]

[mcp_servers.tinify.env]
TINIFY_API_KEY = "YOUR_API_KEY"
```

### VS Code

[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tinify%2522%252C%2522inputs%2522%253A%255B%257B%2522type%2522%253A%2522promptString%2522%252C%2522id%2522%253A%2522tinify-api-key%2522%252C%2522description%2522%253A%2522Tinify%2520API%2520key%2522%252C%2522password%2522%253Atrue%257D%255D%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522%2540tinify%252Fmcp%2522%255D%252C%2522env%2522%253A%257B%2522TINIFY_API_KEY%2522%253A%2522%2524%257Binput%253Atinify-api-key%257D%2522%257D%257D)

Or run **MCP: Open User Configuration** (or use `.vscode/mcp.json` in a workspace) and add the
server. Either way, VS Code asks for the key when the server first starts and stores it
securely:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "tinify-api-key",
      "description": "Tinify API key",
      "password": true
    }
  ],
  "servers": {
    "tinify": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@tinify/mcp"],
      "env": { "TINIFY_API_KEY": "${input:tinify-api-key}" }
    }
  }
}
```

On Windows use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "@tinify/mcp"]` if it fails
to start.

### Windsurf

Windsurf's current docs say **Open MCP config file** in Cascade opens
`~/.config/devin/mcp_config.json` (`%AppData%\devin\mcp_config.json` on Windows). Older
versions use `~/.codeium/windsurf/mcp_config.json`. Add:

```json
{
  "mcpServers": {
    "tinify": {
      "command": "npx",
      "args": ["-y", "@tinify/mcp"],
      "env": { "TINIFY_API_KEY": "YOUR_API_KEY" }
    }
  }
}
```

On Windows use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "@tinify/mcp"]` if it fails
to start.

## Tools

All paths must be full paths; a leading `~/` is the home folder.

| Tool                       | What it does                                                                                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tinify_compress`          | Compresses images and folders into new files, in `output_dir` or, when converting, next to the originals. Can convert (`convert`) and resize (`resize`). Never changes an existing file. |
| `tinify_compress_in_place` | Replaces each original with its compressed, and optionally resized, version.                                                                                                             |
| `tinify_status`            | Reports on a job that outlasted its call, and waits for news.                                                                                                                            |
| `tinify_stop`              | Stops a job, or without a job_id every job still going, after the images in flight.                                                                                                      |
| `tinify_account`           | Checks the key without using a credit, and reports compressions used this month.                                                                                                         |

Both compress tools take `dry_run` to list what would happen, with no upload, no credit and
no key. Each image uses one of your plan's monthly compressions, or two when it's resized or
converted (both at once still use two).

## Long runs

A call waits about 40 seconds. If the job isn't done by then, the call returns a `job_id`
and the job keeps running in the background: ask for its result with `tinify_status`. A job
stops only when it finishes or you call `tinify_stop`.

Set `TINIFY_MCP_WAIT_SECONDS` in the server's environment to change the wait (the default is
40). Lower it for an app that gives up on a tool sooner than a minute. Raise it in an app that
waits longer, such as Claude Code, to have a call wait until its job is done: add
`--env TINIFY_MCP_WAIT_SECONDS=3600` to the `claude mcp add` command above, for an hour. If the
app gives up first, the job carries on and `tinify_status` reports it.

A job compresses 4 images at once. Set `TINIFY_MCP_CONCURRENCY` to change that, from 1 to 60.

## License

MIT
